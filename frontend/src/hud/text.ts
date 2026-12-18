/** Pure text helpers for the HUD voice loop: wake phrases and streamed replies. */

// Whisper rarely spells the name the same way twice.
const WAKE_NAME =
  /\b(jarvis|jarvus|jarvas|jarves|jervis|javis|jarviz|jarvi|charvis|jarbis|garvis|darvis|travis)\b/i;
const WAKE_UP = /\bwake\s*up\b/i;
export const SLEEP_PHRASE =
  /^(ok(ay)?[, ]+)?(go to sleep|stop listening|sleep( now)?|that'?s all|that will be all|stand ?by|goodbye|bye)([, ]+(jarvis|sir))?[.!]?$/i;
// What Whisper tends to invent out of background noise.
export const NOISE_PHRASE = /^(thank you|thanks( for watching)?|you|bye|okay|ok|so|uh+|um+|hmm+|\W*)[.!?]*$/i;

/** Returns null when no wake phrase is present; `command` is '' for a bare wake. */
export function parseWake(text: string, assistantName = 'Jarvis'): { command: string } | null {
  const t = text.trim();
  const custom = assistantName.trim().toLowerCase();
  // "Jarvis" gets the fuzzy list; any other name is matched as typed.
  const pattern =
    !custom || custom === 'jarvis'
      ? WAKE_NAME
      : new RegExp(`\\b${custom.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const name = pattern.exec(t);
  if (!name && !WAKE_UP.test(t)) return null;
  let rest = name ? t.slice(name.index + name[0].length) : t;
  rest = rest
    .replace(/\bwake\s*up\b/gi, '')
    .replace(/^[\s,.!?:;-]+/, '')
    .trim();
  const words = rest.split(/\s+/).filter(Boolean);
  return { command: words.length >= 2 ? rest : '' };
}

/** Text safe to show and speak while a reply is still streaming. */
export function visibleStreamText(acc: string): string {
  let t = acc.replace(/<think>[\s\S]*?<\/think>\s*/gi, '');
  const open = t.search(/<think>/i);
  if (open !== -1) t = t.slice(0, open);
  // Action tags are instructions for the PC, never shown or spoken.
  t = t.replace(ACTION_TAG, '');
  const tagOpen = t.lastIndexOf('[[');
  if (tagOpen !== -1) t = t.slice(0, tagOpen);
  else if (t.endsWith('[')) t = t.slice(0, -1);
  for (let i = 6; i >= 1; i--) {
    if (t.toLowerCase().endsWith('<think>'.slice(0, i))) {
      t = t.slice(0, -i);
      break;
    }
  }
  return t;
}

// ---- Actions ----------------------------------------------------------------

/** `[[type:value]]`, e.g. `[[open:youtube.com]]` or `[[media:next]]`. */
const ACTION_TAG = /\[\[\s*([a-z_]+)\s*:\s*([^\]]*?)\s*\]\]/gi;

export interface HudActionTag {
  type: string;
  value: string;
}

/** Every complete action tag in `text`, in order. */
export function extractActions(text: string): HudActionTag[] {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const actions: HudActionTag[] = [];
  for (const match of cleaned.matchAll(ACTION_TAG)) {
    actions.push({ type: match[1].toLowerCase(), value: match[2] });
  }
  return actions;
}

/** Final reply text with reasoning and action tags removed. */
export function cleanReply(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>\s*/gi, '')
    .replace(/^[\s\S]*?<\/think>\s*/i, '')
    .replace(ACTION_TAG, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
