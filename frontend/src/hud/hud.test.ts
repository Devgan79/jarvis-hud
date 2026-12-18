import { describe, expect, it, vi } from 'vitest';
import { parseWake, visibleStreamText } from './text';
import { VoiceEngine } from './voiceEngine';

describe('parseWake', () => {
  it('ignores speech without the wake word', () => {
    expect(parseWake('what is the weather like today')).toBeNull();
    expect(parseWake('')).toBeNull();
  });

  it('treats a bare wake phrase as a wake with no command', () => {
    expect(parseWake('Hey Jarvis.')).toEqual({ command: '' });
    expect(parseWake('Wake up, Jarvis!')).toEqual({ command: '' });
    expect(parseWake('Jarvis, wake up')).toEqual({ command: '' });
    expect(parseWake('wake up')).toEqual({ command: '' });
  });

  it('extracts a command spoken in the same breath', () => {
    expect(parseWake("Hey Jarvis, what's the time?")).toEqual({ command: "what's the time?" });
    expect(parseWake('Jarvis open my calendar')).toEqual({ command: 'open my calendar' });
  });

  it('listens for a custom assistant name instead', () => {
    expect(parseWake('Hey Friday, what is next?', 'Friday')).toEqual({ command: 'what is next?' });
    expect(parseWake('Hey Jarvis', 'Friday')).toBeNull();
  });

  it('accepts common mis-transcriptions of the name', () => {
    expect(parseWake('hey jervis')).toEqual({ command: '' });
    expect(parseWake('Hey Travis, tell me a joke')).toEqual({ command: 'tell me a joke' });
  });
});

describe('visibleStreamText', () => {
  it('hides reasoning, including a block that is still streaming', () => {
    expect(visibleStreamText('<think>plan</think>Hello sir.')).toBe('Hello sir.');
    expect(visibleStreamText('Hello. <think>still thinking')).toBe('Hello. ');
    expect(visibleStreamText('Hello <thi')).toBe('Hello ');
    expect(visibleStreamText('2 < 3 is true')).toBe('2 < 3 is true');
  });
});

/** Feed synthetic 16 ms frames straight into the detector. */
function harness() {
  const onDoubleClap = vi.fn();
  const onUtterance = vi.fn();
  const onSpeechStart = vi.fn();
  const engine = new VoiceEngine({ onDoubleClap, onUtterance, onSpeechStart });
  const feed = (amplitude: number, frames: number) => {
    for (let f = 0; f < frames; f++) {
      const pcm = new Float32Array(256);
      for (let i = 0; i < pcm.length; i++) pcm[i] = (Math.random() * 2 - 1) * amplitude;
      (engine as unknown as { onFrame: (p: Float32Array) => void }).onFrame(pcm);
    }
  };
  const ms = (duration: number) => Math.round(duration / 16);
  return { engine, feed, ms, onDoubleClap, onUtterance, onSpeechStart };
}

describe('VoiceEngine detection', () => {
  it('fires on two sharp claps', () => {
    const h = harness();
    h.feed(0.002, h.ms(600));
    h.feed(0.8, 2);
    h.feed(0.002, h.ms(400));
    h.feed(0.8, 2);
    h.feed(0.002, h.ms(400));
    expect(h.onDoubleClap).toHaveBeenCalledTimes(1);
    expect(h.onUtterance).not.toHaveBeenCalled();
  });

  it('does not fire on a single clap or on claps too far apart', () => {
    const h = harness();
    h.feed(0.002, h.ms(600));
    h.feed(0.8, 2);
    h.feed(0.002, h.ms(1500));
    h.feed(0.8, 2);
    h.feed(0.002, h.ms(400));
    expect(h.onDoubleClap).not.toHaveBeenCalled();
  });

  it('does not mistake sustained speech for claps, and emits it as one utterance', () => {
    const h = harness();
    h.feed(0.002, h.ms(600));
    h.feed(0.5, h.ms(1200));
    h.feed(0.002, h.ms(1200));
    expect(h.onDoubleClap).not.toHaveBeenCalled();
    expect(h.onSpeechStart).toHaveBeenCalledTimes(1);
    expect(h.onUtterance).toHaveBeenCalledTimes(1);
    const [wav, durationMs] = h.onUtterance.mock.calls[0];
    expect(wav.type).toBe('audio/wav');
    expect(durationMs).toBeGreaterThan(1200);
  });

  it('respects the clap toggle and ignores everything while paused', () => {
    const h = harness();
    h.engine.tuning = { ...h.engine.tuning, clapEnabled: false };
    h.feed(0.002, h.ms(600));
    h.feed(0.8, 2);
    h.feed(0.002, h.ms(400));
    h.feed(0.8, 2);
    h.feed(0.002, h.ms(400));
    expect(h.onDoubleClap).not.toHaveBeenCalled();

    h.engine.setPaused(true);
    h.feed(0.5, h.ms(1200));
    h.feed(0.002, h.ms(1200));
    expect(h.onUtterance).not.toHaveBeenCalled();
  });
});

describe('action tags', () => {
  it('extracts tags and hides them from the spoken text', async () => {
    const { extractActions, cleanReply } = await import('./text');
    const reply = 'Sure, putting that on now. [[spotify:lofi beats]] [[media:volume_up]]';
    expect(extractActions(reply)).toEqual([
      { type: 'spotify', value: 'lofi beats' },
      { type: 'media', value: 'volume_up' },
    ]);
    expect(cleanReply(reply)).toBe('Sure, putting that on now.');
  });

  it('hides a tag that is still streaming', () => {
    expect(visibleStreamText('Opening it now. [[open:you')).toBe('Opening it now. ');
    expect(visibleStreamText('Opening it now. [')).toBe('Opening it now. ');
    expect(visibleStreamText('Done. [[open:youtube.com]] Anything else?')).toBe('Done.  Anything else?');
  });
});
