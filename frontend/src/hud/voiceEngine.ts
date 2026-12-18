/**
 * Always-on microphone engine for the HUD.
 *
 * One mic stream feeds three things, all computed in the browser:
 *   - a level history for the waveform and the orb,
 *   - a voice-activity detector that cuts speech into utterances (WAV blobs),
 *   - a double-clap detector.
 *
 * Audio only leaves the page as a finished utterance, posted to the local
 * OpenJarvis server for transcription.
 */

export type MicStatus = 'off' | 'starting' | 'on' | 'blocked' | 'denied' | 'unsupported' | 'error';

export interface VoiceEngineHandlers {
  onStatus?: (status: MicStatus, detail?: string) => void;
  onSpeechStart?: () => void;
  onSpeechDiscarded?: () => void;
  onUtterance?: (wav: Blob, durationMs: number) => void;
  onDoubleClap?: () => void;
}

export interface VoiceTuning {
  /** Peak amplitude (0..1) a clap must reach. Lower = more sensitive. */
  clapPeak: number;
  /** Multiplier on the speech threshold. Lower = more sensitive. */
  speechGate: number;
  clapEnabled: boolean;
}

export const DEFAULT_TUNING: VoiceTuning = {
  clapPeak: 0.3,
  speechGate: 1,
  clapEnabled: true,
};

const FRAME_SECONDS = 0.016;
const PRE_ROLL_FRAMES = 25; // ~400 ms kept from before speech was detected
const START_FRAMES = 4; // ~64 ms above threshold starts an utterance
const END_SILENCE_MS = 620;
const MAX_UTTERANCE_MS = 15000;
const MIN_VOICED_MS = 250;
const CLAP_GAP_MIN_MS = 140;
const CLAP_GAP_MAX_MS = 900;
const CLAP_DECAY_FRAMES = 6;
export const LEVEL_HISTORY = 96;

// The capture worklet is a real file (public/jarvis-capture-worklet.js), not a
// blob: URL. The server's Content-Security-Policy only allows same-origin
// scripts, and a blocked worklet looks exactly like a missing microphone.
const WORKLET_URL = `${import.meta.env.BASE_URL}jarvis-capture-worklet.js`;

function encodeWav(frames: Float32Array[], sampleRate: number): Blob {
  const length = frames.reduce((n, f) => n + f.length, 0);
  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < tag.length; i++) view.setUint8(offset + i, tag.charCodeAt(i));
  };
  writeTag(0, 'RIFF');
  view.setUint32(4, 36 + length * 2, true);
  writeTag(8, 'WAVE');
  writeTag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, 'data');
  view.setUint32(40, length * 2, true);
  let offset = 44;
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i++) {
      const s = Math.max(-1, Math.min(1, frame[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export class VoiceEngine {
  /** Rolling RMS history, newest last. Read directly by the visualizers. */
  readonly levels = new Float32Array(LEVEL_HISTORY);
  /** Smoothed current level, 0..1. */
  level = 0;
  status: MicStatus = 'off';
  tuning: VoiceTuning = { ...DEFAULT_TUNING };

  private handlers: VoiceEngineHandlers;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private paused = false;
  private resumeAt = 0;
  // Time is counted in audio actually received, not wall-clock time, so a busy
  // main thread delivering frames late cannot distort clap or silence timing.
  private audioMs = 0;

  // Voice activity state
  private noiseFloor = 0.004;
  private preRoll: Float32Array[] = [];
  private inSpeech = false;
  private speechFrames: Float32Array[] = [];
  private aboveCount = 0;
  private silenceMs = 0;
  private voicedMs = 0;
  private speechMs = 0;

  // Clap state
  private frameIndex = 0;
  private recentRms = 0;
  private pendingClap: { frame: number; rms: number; at: number } | null = null;
  private lastClapAt = -Infinity;
  private lastOnsetAt = -Infinity;

  constructor(handlers: VoiceEngineHandlers) {
    this.handlers = handlers;
  }

  private setStatus(status: MicStatus, detail?: string) {
    this.status = status;
    this.handlers.onStatus?.(status, detail);
  }

  async start(): Promise<void> {
    if (this.status === 'on' || this.status === 'starting') return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') {
      this.setStatus('unsupported', 'This browser cannot capture audio. Use Edge or Chrome.');
      return;
    }
    this.setStatus('starting');
    try {
      // Noise suppression and auto gain are off on purpose: both flatten the
      // sharp transient that makes a clap recognisable.
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      const denied = name === 'NotAllowedError' || name === 'SecurityError';
      const reason =
        name === 'NotFoundError'
          ? 'No microphone was found on this computer.'
          : name === 'NotReadableError'
            ? 'The microphone is in use by another app.'
            : err instanceof Error
              ? err.message
              : 'The microphone could not be opened.';
      this.setStatus(denied ? 'denied' : 'error', reason);
      return;
    }

    try {
      let ctx: AudioContext;
      try {
        ctx = new AudioContext({ sampleRate: 16000 });
      } catch {
        ctx = new AudioContext();
      }
      this.ctx = ctx;
      await ctx.audioWorklet.addModule(WORKLET_URL);
      const frameSize = Math.round(ctx.sampleRate * FRAME_SECONDS);
      const source = ctx.createMediaStreamSource(this.stream);
      const node = new AudioWorkletNode(ctx, 'jarvis-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        processorOptions: { frameSize },
      });
      node.port.onmessage = (e: MessageEvent<Float32Array>) => this.onFrame(e.data);
      source.connect(node);
      this.node = node;
      ctx.onstatechange = () => {
        if (!this.ctx) return;
        this.setStatus(this.ctx.state === 'running' ? 'on' : 'blocked');
      };
      if (ctx.state !== 'running') {
        // Autoplay policy: a page opened without a user gesture starts
        // suspended. The HUD shows a "click to enable" prompt in that case.
        void ctx.resume().catch(() => {});
      }
      this.setStatus(ctx.state === 'running' ? 'on' : 'blocked');
    } catch (err) {
      this.stop();
      const reason = err instanceof Error ? err.message : String(err);
      this.setStatus('error', `Audio capture could not start: ${reason}`);
    }
  }

  /** Call from a click/keypress handler when status is 'blocked'. */
  async unlock(): Promise<void> {
    if (this.ctx && this.ctx.state !== 'running') {
      await this.ctx.resume().catch(() => {});
    }
  }

  stop(): void {
    this.node?.port.close();
    this.node?.disconnect();
    this.node = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.ctx) {
      this.ctx.onstatechange = null;
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.resetSpeech();
    this.levels.fill(0);
    this.level = 0;
    this.setStatus('off');
  }

  /**
   * Ignore the microphone while Jarvis itself is talking, so it never
   * transcribes its own voice. `tailMs` keeps it deaf briefly after resuming.
   */
  setPaused(paused: boolean, tailMs = 350): void {
    if (paused) {
      this.paused = true;
      this.resetSpeech();
    } else if (this.paused) {
      this.paused = false;
      this.resumeAt = this.audioMs + tailMs;
    }
  }

  private resetSpeech() {
    if (this.inSpeech) this.handlers.onSpeechDiscarded?.();
    this.inSpeech = false;
    this.speechFrames = [];
    this.aboveCount = 0;
    this.silenceMs = 0;
    this.voicedMs = 0;
    this.speechMs = 0;
    this.pendingClap = null;
  }

  private onFrame(pcm: Float32Array) {
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const v = pcm[i];
      sum += v * v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sum / pcm.length);
    const frameMs = (pcm.length / (this.ctx?.sampleRate || 16000)) * 1000;

    this.levels.copyWithin(0, 1);
    this.levels[LEVEL_HISTORY - 1] = rms;
    const target = Math.min(1, rms * 9);
    this.level += (target - this.level) * (target > this.level ? 0.5 : 0.12);
    this.frameIndex += 1;
    this.audioMs += frameMs;

    const now = this.audioMs;
    if (this.paused || now < this.resumeAt) {
      this.recentRms = rms;
      return;
    }

    if (this.tuning.clapEnabled) this.detectClap(rms, peak, now);
    this.detectSpeech(pcm, rms, frameMs);
    this.recentRms = this.recentRms * 0.7 + rms * 0.3;
  }

  private detectClap(rms: number, peak: number, now: number) {
    // 1. Onset: a loud frame arriving out of relative quiet.
    if (
      !this.pendingClap &&
      peak >= this.tuning.clapPeak &&
      this.recentRms < rms * 0.25 &&
      now - this.lastOnsetAt > CLAP_GAP_MIN_MS
    ) {
      this.pendingClap = { frame: this.frameIndex, rms, at: now };
      this.lastOnsetAt = now;
      return;
    }
    // 2. Decay: a clap is over within ~100 ms. Speech and music are not.
    const pending = this.pendingClap;
    if (pending && this.frameIndex - pending.frame >= CLAP_DECAY_FRAMES) {
      this.pendingClap = null;
      if (rms < Math.max(0.02, pending.rms * 0.3)) {
        const gap = pending.at - this.lastClapAt;
        if (gap >= CLAP_GAP_MIN_MS && gap <= CLAP_GAP_MAX_MS) {
          this.lastClapAt = -Infinity;
          this.resetSpeech();
          this.handlers.onDoubleClap?.();
        } else {
          this.lastClapAt = pending.at;
        }
      }
    }
  }

  private detectSpeech(pcm: Float32Array, rms: number, frameMs: number) {
    const threshold = Math.max(0.012, this.noiseFloor * 3.5) * this.tuning.speechGate;

    if (!this.inSpeech) {
      this.preRoll.push(pcm);
      if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();

      if (rms > threshold) {
        this.aboveCount += 1;
      } else {
        this.aboveCount = Math.max(0, this.aboveCount - 1);
        this.noiseFloor = this.noiseFloor * 0.97 + rms * 0.03;
      }
      if (this.aboveCount >= START_FRAMES) {
        this.inSpeech = true;
        this.speechFrames = this.preRoll;
        this.preRoll = [];
        this.silenceMs = 0;
        this.voicedMs = this.aboveCount * frameMs;
        this.speechMs = this.speechFrames.length * frameMs;
        this.aboveCount = 0;
        this.handlers.onSpeechStart?.();
      }
      return;
    }

    this.speechFrames.push(pcm);
    this.speechMs += frameMs;
    if (rms > threshold * 0.6) {
      this.silenceMs = 0;
      this.voicedMs += frameMs;
    } else {
      this.silenceMs += frameMs;
    }

    if (this.silenceMs >= END_SILENCE_MS || this.speechMs >= MAX_UTTERANCE_MS) {
      const frames = this.speechFrames;
      const voiced = this.voicedMs;
      const duration = this.speechMs;
      this.inSpeech = false;
      this.speechFrames = [];
      this.silenceMs = 0;
      this.voicedMs = 0;
      this.speechMs = 0;
      if (voiced >= MIN_VOICED_MS) {
        this.handlers.onUtterance?.(encodeWav(frames, this.ctx?.sampleRate || 16000), duration);
      } else {
        this.handlers.onSpeechDiscarded?.();
      }
    }
  }
}
