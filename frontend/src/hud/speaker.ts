/**
 * Voice output for the HUD: a queue of sentences spoken one after another.
 *
 * Sentences are synthesized by the OpenJarvis server (`/v1/speech/synthesize`)
 * when a voice backend is available, and by the browser's built-in
 * speechSynthesis otherwise. Server audio plays through Web Audio so the orb
 * can pulse with the real output level.
 */
import { apiFetch, fetchTtsHealth } from '../lib/api';
import { toSpeakableText } from '../lib/message-text';

export type VoiceBackend = 'server' | 'browser' | 'none';

export interface SpeakerInfo {
  backend: VoiceBackend;
  /** Human-readable voice name, e.g. "en-GB-RyanNeural". */
  voice: string;
}

/** How Jarvis should sound. Pitch is a shift in Hz; 0 is the voice's own. */
export interface VoiceStyle {
  voiceId: string;
  speed: number;
  pitch: number;
}

async function synthesize(text: string, style: VoiceStyle, signal: AbortSignal): Promise<ArrayBuffer> {
  const res = await apiFetch('/v1/speech/synthesize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      voice_id: style.voiceId || undefined,
      speed: style.speed,
      pitch: style.pitch || undefined,
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Speech synthesis failed: ${res.status}`);
  return res.arrayBuffer();
}

interface QueueItem {
  text: string;
  audio?: Promise<ArrayBuffer | null>;
}

function pickBrowserVoice(): SpeechSynthesisVoice | null {
  if (typeof speechSynthesis === 'undefined') return null;
  const voices = speechSynthesis.getVoices();
  if (!voices.length) return null;
  const preferences = [
    /Ryan.*(Natural|Online)/i,
    /Thomas.*(Natural|Online)/i,
    /Google UK English Male/i,
    /George|Daniel/i,
    /en-GB/i,
    /en-/i,
  ];
  for (const pattern of preferences) {
    const match = voices.find((v) => pattern.test(v.name) || pattern.test(v.lang));
    if (match) return match;
  }
  return voices[0];
}

export class Speaker {
  info: SpeakerInfo = { backend: 'none', voice: '' };
  /** Current output level, 0..1, for the orb. */
  level = 0;
  speaking = false;
  enabled = true;
  style: VoiceStyle = { voiceId: '', speed: 1, pitch: 0 };

  private queue: QueueItem[] = [];
  private running = false;
  private generation = 0;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private controller: AbortController | null = null;
  private levelTimer: number | null = null;
  private idleResolvers: Array<() => void> = [];
  private onSpeakingChange: (speaking: boolean) => void;

  constructor(onSpeakingChange: (speaking: boolean) => void) {
    this.onSpeakingChange = onSpeakingChange;
  }

  /** Detect which voice backend is usable. Safe to call repeatedly. */
  async init(): Promise<SpeakerInfo> {
    try {
      const health = await fetchTtsHealth();
      if (health.available) {
        this.info = { backend: 'server', voice: health.voice_id || health.backend || 'server' };
        return this.info;
      }
    } catch {
      // fall through to the browser voice
    }
    if (typeof speechSynthesis !== 'undefined') {
      // Voices load asynchronously in Chromium; wait briefly for them.
      if (!speechSynthesis.getVoices().length) {
        await new Promise<void>((resolve) => {
          const done = () => resolve();
          speechSynthesis.addEventListener('voiceschanged', done, { once: true });
          window.setTimeout(done, 1200);
        });
      }
      const voice = pickBrowserVoice();
      this.info = { backend: 'browser', voice: voice?.name || 'Browser voice' };
    } else {
      this.info = { backend: 'none', voice: '' };
    }
    return this.info;
  }

  /** Resume the output context from a user gesture (autoplay policy). */
  async unlock(): Promise<void> {
    if (this.ctx && this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
  }

  enqueue(raw: string): void {
    if (!this.enabled || this.info.backend === 'none') return;
    const text = toSpeakableText(raw);
    if (!text) return;
    const item: QueueItem = { text };
    if (this.info.backend === 'server') {
      // Start synthesis now so the next sentence is ready when this one ends.
      if (!this.controller) this.controller = new AbortController();
      const signal = this.controller.signal;
      item.audio = synthesize(text, this.style, signal).catch(() => null);
    }
    this.queue.push(item);
    if (!this.running) void this.run();
  }

  /**
   * A short tone: instant feedback that Jarvis woke up or heard you, played
   * while the real answer is still being worked out.
   */
  chime(kind: 'wake' | 'heard'): void {
    try {
      if (!this.ctx) {
        this.ctx = new AudioContext();
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 512;
        this.analyser.connect(this.ctx.destination);
      }
      const ctx = this.ctx;
      if (ctx.state !== 'running') void ctx.resume().catch(() => {});
      const notes = kind === 'wake' ? [660, 990] : [880];
      notes.forEach((frequency, index) => {
        const start = ctx.currentTime + index * 0.09;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.07, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.18);
      });
    } catch {
      // tones are a nicety; never let them break the conversation
    }
  }

  /** Resolves once everything queued has been spoken (or stopped). */
  whenIdle(): Promise<void> {
    if (!this.running && !this.queue.length) return Promise.resolve();
    return new Promise((resolve) => this.idleResolvers.push(resolve));
  }

  stop(): void {
    this.generation += 1;
    this.queue = [];
    this.controller?.abort();
    this.controller = null;
    try {
      this.source?.stop();
    } catch {
      // already stopped
    }
    this.source = null;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    this.finish();
  }

  private finish() {
    this.running = false;
    this.level = 0;
    if (this.levelTimer !== null) {
      window.clearInterval(this.levelTimer);
      this.levelTimer = null;
    }
    if (this.speaking) {
      this.speaking = false;
      this.onSpeakingChange(false);
    }
    const resolvers = this.idleResolvers;
    this.idleResolvers = [];
    resolvers.forEach((resolve) => resolve());
  }

  private async run() {
    this.running = true;
    const mine = this.generation;
    while (this.queue.length && mine === this.generation) {
      const item = this.queue.shift()!;
      if (!this.speaking) {
        this.speaking = true;
        this.onSpeakingChange(true);
      }
      try {
        if (item.audio) {
          const data = await item.audio;
          if (mine !== this.generation) return;
          if (data) await this.playBuffer(data, mine);
          else await this.speakWithBrowser(item.text, mine);
        } else {
          await this.speakWithBrowser(item.text, mine);
        }
      } catch {
        // One failed sentence should not silence the rest of the reply.
      }
    }
    if (mine === this.generation) {
      this.controller = null;
      this.finish();
    }
  }

  private async playBuffer(data: ArrayBuffer, mine: number): Promise<void> {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.connect(this.ctx.destination);
    }
    const ctx = this.ctx;
    if (ctx.state !== 'running') await ctx.resume().catch(() => {});
    const buffer = await ctx.decodeAudioData(data);
    if (mine !== this.generation) return;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser!);
    this.source = source;

    if (this.levelTimer === null) {
      const samples = new Uint8Array(this.analyser!.fftSize);
      this.levelTimer = window.setInterval(() => {
        this.analyser!.getByteTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) {
          const v = (samples[i] - 128) / 128;
          sum += v * v;
        }
        const target = Math.min(1, Math.sqrt(sum / samples.length) * 5);
        this.level += (target - this.level) * 0.5;
      }, 33);
    }

    await new Promise<void>((resolve) => {
      source.onended = () => resolve();
      source.start();
    });
    if (this.source === source) this.source = null;
  }

  private speakWithBrowser(text: string, mine: number): Promise<void> {
    if (typeof speechSynthesis === 'undefined') return Promise.resolve();
    return new Promise((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      const voice = pickBrowserVoice();
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      }
      utterance.rate = this.style.speed;
      utterance.pitch = Math.max(0.3, Math.min(1.8, 1 + this.style.pitch / 40));
      // No real output level is available for the browser voice; fake a pulse.
      const pulse = window.setInterval(() => {
        this.level = 0.35 + Math.random() * 0.4;
      }, 90);
      const done = () => {
        window.clearInterval(pulse);
        this.level = 0;
        resolve();
      };
      utterance.onend = done;
      utterance.onerror = done;
      if (mine !== this.generation) {
        done();
        return;
      }
      speechSynthesis.speak(utterance);
    });
  }
}
