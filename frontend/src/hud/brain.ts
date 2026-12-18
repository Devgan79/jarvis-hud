/**
 * The HUD's language model: either a model served by OpenJarvis (Ollama or a
 * cloud provider with a key) or Claude through the local `claude` CLI. Both
 * stream OpenAI-style SSE chunks, so the caller handles them the same way.
 */
import { apiFetch } from '../lib/api';
import { streamChat } from '../lib/sse';
import type { SSEEvent } from '../types';

export interface BrainOption {
  id: string;
  label: string;
  kind: 'local' | 'claude' | 'openrouter' | 'auto';
}

export interface VoiceOption {
  id: string;
  name: string;
  gender: string;
  locale: string;
  natural: boolean;
}

export const isClaudeBrain = (id: string) => id.startsWith('claude-');
/** Brains answered by the HUD's own endpoint (Claude and OpenRouter) rather than the model server. */
export const isHudBrain = (id: string) => id.startsWith('claude-') || id.startsWith('or:');
export const AUTO_BRAIN = 'auto';

/** One id per page load: the server keeps a warm Claude process for it. */
export const CONVERSATION_ID = `hud-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const SMART_ID = /sonnet|opus|claude-smart|gemini.*pro|gpt-5(?!.*(mini|nano))|deepseek-reasoner|o3|o4/i;
const FAST_ID = /haiku|claude-fast|flash|mini|nano|deepseek-chat|lite/i;
const HARD_QUESTION =
  /\b(explain|why|how (do|does|did|can|should|would)|compare|difference between|pros and cons|plan|strategy|write|draft|code|debug|analy[sz]e|summar|step by step|in detail|teach me|walk me through|calculate)\b/i;

/**
 * Auto mode: quick models for small talk and commands, the strongest one for
 * questions that need real thinking. Returns the brains to try, best first;
 * later entries are fallbacks if an earlier one fails.
 */
export function routeBrains(text: string, brains: BrainOption[], needsVision: boolean): string[] {
  const real = brains.filter((b) => b.kind !== 'auto');
  const cloud = real.filter((b) => b.kind === 'claude' || !/^(qwen|llama|gemma|phi|mistral|deepseek-r1|tinyllama)/i.test(b.id));
  const local = real.filter((b) => !cloud.includes(b));
  const smart = cloud.filter((b) => SMART_ID.test(b.id));
  const fast = cloud.filter((b) => FAST_ID.test(b.id) && !smart.includes(b));
  const rest = cloud.filter((b) => !smart.includes(b) && !fast.includes(b));
  const hard = text.length > 170 || HARD_QUESTION.test(text);
  let order = hard ? [...smart, ...fast, ...rest, ...local] : [...fast, ...smart, ...rest, ...local];
  // OpenRouter is the primary; everything else is a fallback.
  // Its auto-pick already tries every free model, so one entry is enough.
  const picker = real.find((b) => b.id === 'or:auto');
  order = [
    ...(picker ? [picker] : order.filter((b) => b.kind === 'openrouter')),
    ...order.filter((b) => b.kind !== 'openrouter'),
  ];
  // Only Claude gets the screenshot.
  if (needsVision) order = [...order.filter((b) => b.kind === 'claude'), ...order.filter((b) => b.kind !== 'claude')];
  return order.map((b) => b.id);
}

export function warmBrain(brain: string, system: string): void {
  if (!isClaudeBrain(brain)) return;
  void apiFetch('/v1/hud/warm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ brain, system, conversation: CONVERSATION_ID }),
  }).catch(() => {});
}

export async function fetchClaudeBrains(): Promise<BrainOption[]> {
  try {
    const res = await apiFetch('/v1/hud/brains');
    if (!res.ok) return [];
    const data = await res.json();
    return (data.brains || []) as BrainOption[];
  } catch {
    return [];
  }
}

export async function fetchVoices(): Promise<VoiceOption[]> {
  try {
    const res = await apiFetch('/v1/hud/voices');
    if (!res.ok) return [];
    const data = await res.json();
    return (data.voices || []) as VoiceOption[];
  } catch {
    return [];
  }
}

export interface MusicTrack {
  /** A YouTube video to embed... */
  videoId?: string;
  /** ...or a file from the user's own Jarvis music folder. */
  file?: string;
  title: string;
  /** What was asked for, used if the embed is refused and a browser must take over. */
  query: string;
}

/** Find a song the HUD can play in its own player; null when none can be embedded. */
export async function findMusic(query: string, prefer = ''): Promise<MusicTrack | null> {
  try {
    const res = await apiFetch(`/v1/hud/music?q=${encodeURIComponent(query)}&prefer=${encodeURIComponent(prefer)}`);
    if (!res.ok) return null;
    const data = await res.json();
    return data.ok ? { videoId: data.video_id, file: data.file, title: data.title, query } : null;
  } catch {
    return null;
  }
}

export interface Memory {
  facts: string[];
  recent: Array<{ time: string; user: string; assistant: string }>;
}

export async function fetchMemory(): Promise<Memory> {
  try {
    const res = await apiFetch('/v1/hud/memory');
    if (!res.ok) return { facts: [], recent: [] };
    const data = await res.json();
    return { facts: data.facts || [], recent: data.recent || [] };
  } catch {
    return { facts: [], recent: [] };
  }
}

const postJson = (path: string, body: object) =>
  apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);

/** Append one exchange to Jarvis's conversation log on disk. */
export function logTurn(user: string, assistant: string): void {
  void postJson('/v1/hud/memory/turn', { user, assistant });
}

/** Turn every other app's sound down (or back up) so Jarvis can hear you. */
export function setDuck(on: boolean): void {
  void postJson('/v1/hud/duck', { on });
}

/** Is another app (music, a video) making sound right now? */
export async function othersPlaying(): Promise<boolean> {
  try {
    const res = await apiFetch('/v1/hud/audio');
    return res.ok ? Boolean((await res.json()).playing) : false;
  } catch {
    return false;
  }
}

export interface ActionResult {
  ok: boolean;
  message: string;
}

export async function runAction(type: string, value: string): Promise<ActionResult> {
  try {
    const res = await apiFetch('/v1/hud/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, value }),
    });
    if (!res.ok) return { ok: false, message: `Action failed (${res.status})` };
    return (await res.json()) as ActionResult;
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Action failed' };
  }
}

type Turn = { role: 'user' | 'assistant'; content: string };

async function* streamClaude(brain: string, system: string, turns: Turn[], signal: AbortSignal, screen: boolean): AsyncGenerator<SSEEvent> {
  const response = await apiFetch('/v1/hud/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ brain, system, messages: turns, conversation: CONVERSATION_ID, screen }),
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`Claude request failed: ${response.status}`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent: string | undefined;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('event: ')) {
          currentEvent = line.slice(7).trim();
        } else if (line.startsWith('data: ')) {
          const data = line.slice(6);
          if (data === '[DONE]') return;
          yield { event: currentEvent, data };
          currentEvent = undefined;
        } else if (!line.trim()) {
          currentEvent = undefined;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function streamBrain(model: string, system: string, turns: Turn[], signal: AbortSignal, screen = false): AsyncGenerator<SSEEvent> {
  if (isHudBrain(model)) return streamClaude(model, system, turns, signal, screen);
  return streamChat(
    {
      model,
      messages: [{ role: 'system', content: system }, ...turns],
      stream: true,
      temperature: 0.75,
      max_tokens: 700,
    },
    signal,
  );
}
