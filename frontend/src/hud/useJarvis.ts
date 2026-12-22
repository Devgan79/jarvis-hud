/**
 * The HUD's brain: ties the microphone engine, transcription, the chat model
 * and voice output into one conversational loop.
 *
 *   sleeping --("jarvis" / double clap)--> listening --(utterance)--> thinking
 *      ^                                                                 |
 *      +-------------------(reply spoken, follow-up window)--------------+
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, fetchModels, fetchSpeechHealth } from '../lib/api';
import { useAppStore } from '../lib/store';
import { Speaker, type SpeakerInfo } from './speaker';
import {
  AUTO_BRAIN,
  fetchClaudeBrains,
  fetchMemory,
  fetchVoices,
  findMusic,
  isClaudeBrain,
  isHudBrain,
  logTurn,
  othersPlaying,
  setDuck,
  routeBrains,
  runAction,
  streamBrain,
  warmBrain,
  type BrainOption,
  type Memory,
  type MusicTrack,
  type VoiceOption,
} from './brain';
import type { CoreStyle } from './ParticleCore';
import { NOISE_PHRASE, SLEEP_PHRASE, cleanReply, extractActions, parseWake, visibleStreamText } from './text';
import { DEFAULT_THEME_ID } from './themes';
import { DEFAULT_TUNING, VoiceEngine, type MicStatus } from './voiceEngine';

export type HudMode = 'general' | 'realtime' | 'auto' | 'mute';

/**
 * standby     mic is not taking commands (General and Mute modes)
 * sleeping    waiting for the wake word or a double clap (Auto mode)
 * listening   awake; the next thing you say is a command
 */
export type Phase = 'standby' | 'sleeping' | 'listening' | 'transcribing' | 'thinking';
export type CoreState = Phase | 'speaking' | 'offline';

export interface HudMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  time: number;
  viaVoice?: boolean;
  pending?: boolean;
}

export type ActivityKind = 'wake' | 'voice' | 'reply' | 'tool' | 'system' | 'error';

export interface ActivityEntry {
  id: string;
  kind: ActivityKind;
  title: string;
  detail: string;
  time: number;
}

export interface HudSettings {
  mode: HudMode;
  model: string;
  voiceReplies: boolean;
  clapEnabled: boolean;
  clapPeak: number;
  speechGate: number;
  language: string;
  theme: string;
  voiceId: string;
  voiceSpeed: number;
  /** Pitch shift in Hz. Negative is deeper. */
  voicePitch: number;
  /** Bumped when defaults change enough that saved looks should be refreshed. */
  version: number;
  /** What the assistant is called. Also its wake word. */
  assistantName: string;
  /** What the assistant calls you. */
  userName: string;
  /** How it addresses you, e.g. "sir". Empty for none. */
  honorific: string;
  /** For weather in the morning briefing. */
  city: string;
  coreStyle: CoreStyle;
  /** Send a screenshot to Claude when you ask about your screen. */
  screenLook: boolean;
  morningEnabled: boolean;
  morningSong: string;
  /** 0-100. How often Jarvis is dry and deadpan, TARS style. */
  humor: number;
  /** Hide the side panels and show only the core. */
  focus: boolean;
}

const SETTINGS_KEY = 'jarvis-hud-settings';
const SETTINGS_VERSION = 6;

/** Saved voice presets. "Jarvis voice" is a calm British male voice, tuned a little deeper. */
export const VOICE_PRESETS = [
  { id: 'jarvis', name: 'Jarvis voice', voiceId: 'en-GB-RyanNeural', voiceSpeed: 0.98, voicePitch: 0 },
  { id: 'friendly', name: 'Friendly', voiceId: 'en-US-AndrewMultilingualNeural', voiceSpeed: 1.05, voicePitch: 0 },
  { id: 'fish', name: 'Fish Audio', voiceId: 'openrouter:fish:d33bd87d47a04c2eada3c5438047e32d', voiceSpeed: 1, voicePitch: 0 },
] as const;
const JARVIS_VOICE = VOICE_PRESETS[0];
const MORNING_KEY = 'jarvis-hud-morning-done';
/** Phrases that mean "look at what I am looking at". */
const SCREEN_REQUEST =
  /\b(my|the|this) screen\b|\bon (my )?screen\b|\blook at (this|that|my)\b|\bwhat am i (looking at|working on|doing)\b|\b(see|read|check) (this|that)\b|\bthis (error|code|page|email|doc|document|window|tab|message|chart|image)\b/i;
const DEFAULT_SETTINGS: HudSettings = {
  mode: 'auto',
  model: AUTO_BRAIN,
  voiceReplies: true,
  clapEnabled: DEFAULT_TUNING.clapEnabled,
  clapPeak: DEFAULT_TUNING.clapPeak,
  speechGate: DEFAULT_TUNING.speechGate,
  language: 'en',
  theme: DEFAULT_THEME_ID,
  voiceId: JARVIS_VOICE.voiceId,
  voiceSpeed: JARVIS_VOICE.voiceSpeed,
  voicePitch: JARVIS_VOICE.voicePitch,
  version: SETTINGS_VERSION,
  assistantName: 'Jarvis',
  userName: '',
  honorific: 'sir',
  city: '',
  coreStyle: 'blackhole',
  screenLook: true,
  morningEnabled: true,
  morningSong: '',
  humor: 75,
  focus: false,
};

const FOLLOW_UP_MS = 9000;
const HISTORY_TURNS = 12;

const GREETINGS = ['Yeah?', "I'm here.", "Hey, what's up?", 'Go ahead.', 'Mm-hm?'];
const FORMAL_GREETINGS = ['Yes, {sir}?', 'At your service, {sir}.', 'For you, {sir}, always.', 'Right here, {sir}.'];

function greeting(honorific: string): string {
  const sir = honorific.trim();
  const list = sir ? FORMAL_GREETINGS : GREETINGS;
  return list[Math.floor(Math.random() * list.length)].replace('{sir}', sir);
}
const VOICE_SAMPLE = "Hey, it's Jarvis. This is how I sound with these settings. Not bad, right?";

function loadSettings(): HudSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<HudSettings>;
      const merged = { ...DEFAULT_SETTINGS, ...saved };
      const version = saved.version ?? 1;
      if (version < 3) {
        // A redesign landed: show the new look and brain once, keep everything else.
        merged.theme = DEFAULT_SETTINGS.theme;
        merged.coreStyle = DEFAULT_SETTINGS.coreStyle;
        merged.model = AUTO_BRAIN;
      }
      if (version < 4) {
        // The Jarvis voice preset and "sir" arrived: switch to them once.
        merged.voiceId = JARVIS_VOICE.voiceId;
        merged.voiceSpeed = JARVIS_VOICE.voiceSpeed;
        merged.voicePitch = JARVIS_VOICE.voicePitch;
        merged.honorific = DEFAULT_SETTINGS.honorific;
      }
      if (version < 5) {
        // Black hole core, Void skin and the retuned Jarvis voice: switch once.
        merged.theme = DEFAULT_SETTINGS.theme;
        merged.coreStyle = DEFAULT_SETTINGS.coreStyle;
        merged.voiceId = JARVIS_VOICE.voiceId;
        merged.voiceSpeed = JARVIS_VOICE.voiceSpeed;
        merged.voicePitch = JARVIS_VOICE.voicePitch;
      }
      if (version < 6) {
        // OpenRouter became the main brain: Auto tries it first.
        merged.model = AUTO_BRAIN;
      }
      if (version < SETTINGS_VERSION) {
        merged.version = SETTINGS_VERSION;
        // Save straight away so the one-time switch is not repeated on every start.
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
      }
      return merged;
    }
  } catch {
    // corrupted settings fall back to defaults
  }
  return { ...DEFAULT_SETTINGS };
}

let idCounter = 0;
const nextId = () => `${Date.now().toString(36)}-${(idCounter++).toString(36)}`;

/** Index just past the last complete sentence in `text`, or 0 if none. */
function lastSentenceEnd(text: string): number {
  const pattern = /[.!?]["')\]]?\s|\n/g;
  let end = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) end = match.index + match[0].length;
  return end;
}

/** Loaded from disk when the HUD starts; grows as Jarvis is told to remember things. */
let memory: Memory = { facts: [], recent: [] };

function memoryNote(): string[] {
  const lines: string[] = [];
  if (memory.facts.length) {
    lines.push('What you remember about them (from your memory file):', ...memory.facts.map((fact) => `- ${fact}`), '');
  }
  if (memory.recent.length) {
    lines.push('The last things you two said before this session (for continuity; do not repeat them back):');
    for (const turn of memory.recent.slice(-6)) {
      lines.push(`[${turn.time}] They said: ${turn.user.slice(0, 160)}`, `You said: ${turn.assistant.slice(0, 200)}`);
    }
    lines.push('');
  }
  return lines;
}

export function systemPrompt(model: string, settings: HudSettings): string {
  const name = settings.assistantName.trim() || 'Jarvis';
  const user = settings.userName.trim();
  const sir = settings.honorific.trim();
  const lines = [
    `You are ${name}, the personal AI of ${user || 'the person you are talking to'}. You are talking with them out loud through their computer's speakers, so this is a live spoken conversation, not a chat window.`,
    user ? `Their name is ${user}.` : '',
    sir
      ? `Address them as "${sir}", the way a loyal, quick-witted British aide would: in most replies, placed naturally at the start or end of a sentence, never twice in one reply.${user ? ` Use the name ${user} only occasionally.` : ''}`
      : user
        ? 'Use their name now and then, the way a friend would, not in every reply.'
        : '',
    settings.city.trim() ? `They live in ${settings.city.trim()}.` : '',
    '',
    'How you talk:',
    sir
      ? '- Composed, capable and warm, with dry wit. Polite but never stiff or servile.'
      : '',
    '- Like a sharp, warm friend who happens to know a lot. Use contractions and everyday words. When it fits, react first ("Oh nice", "Hmm, good question", "Yeah, so") and then answer.',
    '- Keep it short: usually one or two sentences. Longer only when they ask for detail.',
    '- Plain speech only. No lists, headings, markdown, emoji or code. Say numbers and times the way people say them.',
    '- Never say "How can I assist you today?", "As an AI" or anything that sounds like a call centre. Do not repeat the question back, and do not end every reply by offering more help.',
    '- Match their energy: relaxed when they are relaxed, focused when they are working. A little dry humour is welcome.',
    '- Ask a quick follow-up only when it is natural or you truly need a detail.',
    '- If you do not know something or cannot do it, say so in a few words.',
    `- Humour setting: ${Math.round(settings.humor)} percent. Your humour is deadpan and dry, like the robot TARS in Interstellar: understated one-liners delivered completely straight, a little teasing, never silly or forced, and you are honest to a fault. At 0 percent you are entirely serious; at 100 almost every reply has a wry remark. If they ask about your humour setting, tell them the number; if they ask you to change it, do so with [[humor:NN]].`,
    '',
    ...memoryNote(),
    'Remembering:',
    'When they tell you something worth keeping (a preference, a name, a plan, a fact about them), save it with [[remember:the fact in one short sentence]]. When they ask you to forget something, use [[forget:a few words from it]].',
    '',
    'Their screen:',
    'When they ask you to look at their screen, a screenshot of the screen they are working on is attached to that message. Use it to do what they ask: summarise it, translate it, explain an error, read something out, or answer questions about it. If no screenshot is attached, say you cannot see the screen right now.',
    '',
    'Doing things on their PC:',
    'When they ask you to do one of the things below, say in a few words what you are doing and put the matching tag at the very end of your reply. Tags are carried out silently and never read aloud. Use a tag only when they actually asked for that action.',
    '[[spotify:song and artist]] starts that song playing in Spotify. Use this whenever they ask you to play a song or an artist.',
    '[[play:words]] plays something from YouTube or their own music folder instead. Use it only if they ask for YouTube or a video.',
    '[[open:example.com]] opens a website. [[search:words]] searches Google. [[youtube:words]] searches YouTube.',
    '[[spotify:]] with nothing after the colon just opens Spotify.',
    '[[media:play_pause]] [[media:next]] [[media:previous]] [[media:volume_up]] [[media:volume_down]] [[media:mute]] control whatever is already playing, in any app.',
    '[[app:name]] opens an app: notepad, calculator, files, settings, spotify, terminal, vs code, paint, camera, task manager.',
    '[[volume:up]] [[volume:down]] [[volume:mute]] [[volume:unmute]] or [[volume:40]] set the laptop volume (a number is a percentage).',
    '[[brightness:up]] [[brightness:down]] or [[brightness:70]] set the screen brightness.',
    '[[scroll:down]] [[scroll:up]] [[scroll:top]] [[scroll:bottom]] scroll the window they are working in.',
    'You cannot click buttons or type inside apps yet. If asked, say so plainly and offer what you can do instead.',
  ].filter((line, index, all) => line !== '' || all[index - 1] !== '');
  if (!isClaudeBrain(model)) {
    // Claude gets the time with every message from the server instead, which
    // keeps this prompt stable so its warm process can be reused.
    const now = new Date().toLocaleString(undefined, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    lines.push('', `It is ${now}.`);
  }
  // Qwen3 thinks out loud by default, which makes a small model slow to answer.
  if (/^qwen3/i.test(model)) lines.push('/no_think');
  return lines.join('\n');
}

function morningDue(settings: HudSettings): boolean {
  if (!settings.morningEnabled) return false;
  const now = new Date();
  if (now.getHours() < 4 || now.getHours() >= 12) return false;
  try {
    return localStorage.getItem(MORNING_KEY) !== now.toDateString();
  } catch {
    return true;
  }
}

interface CommandOptions {
  /** Shown in the chat instead of the full prompt. */
  display?: string;
  /** Called once when the first words of the reply arrive. */
  onFirstText?: () => void;
}

async function transcribe(wav: Blob, language: string): Promise<string> {
  const form = new FormData();
  form.append('file', wav, 'utterance.wav');
  if (language) form.append('language', language);
  const res = await apiFetch('/v1/speech/transcribe', { method: 'POST', body: form });
  if (!res.ok) throw new Error(`Transcription failed (${res.status})`);
  const data = await res.json();
  return String(data.text || '').trim();
}

export function useJarvis() {
  const [settings, setSettings] = useState<HudSettings>(loadSettings);
  const [phase, setPhaseState] = useState<Phase>(settings.mode === 'auto' ? 'sleeping' : settings.mode === 'realtime' ? 'listening' : 'standby');
  const [speaking, setSpeaking] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [micStatus, setMicStatus] = useState<MicStatus>('off');
  const [micDetail, setMicDetail] = useState('');
  const [messages, setMessages] = useState<HudMessage[]>([]);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [lastHeard, setLastHeard] = useState('');
  const [brains, setBrains] = useState<BrainOption[]>([]);
  const [music, setMusic] = useState<MusicTrack | null>(null);
  const musicRef = useRef<MusicTrack | null>(null);
  musicRef.current = music;
  const brainsRef = useRef<BrainOption[]>([]);
  brainsRef.current = brains;
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [sttBackend, setSttBackend] = useState<string | null>(null);
  const [voiceInfo, setVoiceInfo] = useState<SpeakerInfo>({ backend: 'none', voice: '' });
  const [online, setOnline] = useState<boolean | null>(null);

  const settingsRef = useRef(settings);
  const phaseRef = useRef(phase);
  const messagesRef = useRef(messages);
  const engineRef = useRef<VoiceEngine | null>(null);
  const speakerRef = useRef<Speaker | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const transcribingRef = useRef(false);
  const runIdRef = useRef(0);
  settingsRef.current = settings;
  messagesRef.current = messages;

  const setPhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const log = useCallback((kind: ActivityKind, title: string, detail = '') => {
    setActivity((prev) => [{ id: nextId(), kind, title, detail, time: Date.now() }, ...prev].slice(0, 40));
  }, []);

  const logRef = useRef(log);
  logRef.current = log;

  const updateSettingsRef = useRef<(patch: Partial<HudSettings>) => void>(() => {});
  const wakeAtRef = useRef(0);

  /** Play a song in the HUD's own player; fall back to the browser if none can be embedded. */
  const playMusic = useCallback(
    async (query: string, prefer = '') => {
      const track = await findMusic(query, prefer);
      if (track) {
        setMusic(track);
        log('tool', 'Now playing', track.file ? `${track.title} (from your music folder)` : track.title);
        return;
      }
      if (!query.trim()) return;
      const result = await runAction('play', query);
      log(result.ok ? 'tool' : 'error', result.ok ? 'Opened in your browser' : 'Could not play that', result.message);
    },
    [log],
  );

  const stopMusic = useCallback(() => setMusic(null), []);

  /** The label does not allow this video inside other apps: hand it to a browser window. */
  const musicBlocked = useCallback(() => {
    const track = musicRef.current;
    setMusic(null);
    if (!track?.query) return;
    void runAction('play', track.query).then((result) =>
      log(result.ok ? 'tool' : 'error', result.ok ? 'Opened in a browser window' : 'Could not play that', result.ok ? `${track.title} cannot be played inside Jarvis` : result.message),
    );
  }, [log]);

  /** Carry out one action tag from a reply. */
  const performAction = useCallback(
    (type: string, value: string) => {
      if (type === 'humor') {
        const level = Math.max(0, Math.min(100, Number.parseInt(value, 10)));
        if (Number.isFinite(level)) {
          updateSettingsRef.current({ humor: level });
          log('tool', 'Humour setting changed', `${level} percent`);
        }
        return;
      }
      if (type === 'remember' && value.trim()) memory = { ...memory, facts: [...memory.facts, value.trim()] };
      if (type === 'play' && value.trim()) {
        void playMusic(value);
        return;
      }
      // "Stop" and "pause" mean the HUD's own music when that is what is playing.
      if (type === 'media' && musicRef.current && /^(stop|pause|play_pause)$/i.test(value.trim().replace(/[ -]/g, '_'))) {
        setMusic(null);
        log('tool', 'Action done', 'Music stopped');
        return;
      }
      void runAction(type, value).then((result) =>
        log(result.ok ? 'tool' : 'error', result.ok ? 'Action done' : 'Action refused', result.message),
      );
    },
    [log, playMusic],
  );

  const restPhase = useCallback((mode: HudMode = settingsRef.current.mode): Phase => {
    if (mode === 'auto') return 'sleeping';
    if (mode === 'realtime') return 'listening';
    return 'standby';
  }, []);

  const updateSettings = useCallback((patch: Partial<HudSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {
        // storage unavailable; settings last for this session only
      }
      return next;
    });
  }, []);

  // ---- Chat ---------------------------------------------------------------

  updateSettingsRef.current = updateSettings;

  const runCommand = useCallback(
    async (text: string, viaVoice: boolean, options: CommandOptions = {}) => {
      const speaker = speakerRef.current;
      const current = settingsRef.current;
      abortRef.current?.abort();
      speaker?.stop();
      const runId = ++runIdRef.current;

      const wantsScreen = current.screenLook && SCREEN_REQUEST.test(text);
      const labelOf = (id: string) => brainsRef.current.find((b) => b.id === id)?.label ?? id;
      const candidates =
        current.model === AUTO_BRAIN ? routeBrains(text, brainsRef.current, wantsScreen) : current.model ? [current.model] : [];

      const shown = options.display ?? text;
      const userMessage: HudMessage = { id: nextId(), role: 'user', content: shown, time: Date.now(), viaVoice };
      const replyId = nextId();
      const history = messagesRef.current.filter((m) => !m.pending).slice(-HISTORY_TURNS);
      setMessages((prev) => [
        ...prev,
        userMessage,
        { id: replyId, role: 'assistant', content: '', time: Date.now(), pending: true },
      ]);
      log(viaVoice ? 'voice' : 'system', viaVoice ? 'Voice command' : 'Message sent', shown);
      if (wantsScreen) log('tool', 'Looking at your screen', 'Screenshot sent with this question');
      setPhase('thinking');

      const setReply = (content: string, pending: boolean) =>
        setMessages((prev) => prev.map((m) => (m.id === replyId ? { ...m, content, pending } : m)));

      if (!candidates.length) {
        const msg = "I don't have a language model to think with. Pick one in settings.";
        setReply(msg, false);
        log('error', 'No model available', 'No brain is configured');
        speaker?.enqueue(msg);
        await speaker?.whenIdle();
        if (runId === runIdRef.current) setPhase(restPhase());
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      let accumulated = '';
      let actionsDone = 0;
      let spokenUpTo = 0;
      let lastPaint = 0;
      let gotText = false;
      let usedBrain = candidates[0];
      const started = performance.now();

      const runNewActions = () => {
        const actions = extractActions(accumulated);
        for (const action of actions.slice(actionsDone)) performAction(action.type, action.value);
        actionsDone = actions.length;
      };

      const speakReady = (final: boolean) => {
        const visible = visibleStreamText(accumulated);
        const pending = visible.slice(spokenUpTo);
        const cut = final ? pending.length : lastSentenceEnd(pending);
        // Start talking as soon as the first short sentence is in.
        // Fish Audio's free tier allows few requests, so it gets longer chunks.
        const fish = settingsRef.current.voiceId.startsWith('openrouter:');
        const minimum = spokenUpTo === 0 ? (fish ? 60 : 6) : fish ? 180 : 20;
        if (cut > 0 && (final || cut >= minimum)) {
          speaker?.enqueue(pending.slice(0, cut));
          spokenUpTo += cut;
        }
      };

      const turns = [
        ...history.map((m) => ({ role: m.role, content: m.content })),
        { role: 'user' as const, content: text },
      ];

      for (const brain of candidates) {
        usedBrain = brain;
        try {
          const stream = streamBrain(brain, systemPrompt(brain, current), turns, controller.signal, wantsScreen && isHudBrain(brain));
          for await (const event of stream) {
            if (event.event === 'tool_call_start') {
              try {
                const data = JSON.parse(event.data);
                log('tool', `Using ${data.tool}`, typeof data.arguments === 'string' ? data.arguments : '');
              } catch {
                // malformed tool event
              }
              continue;
            }
            if (event.event === 'tool_call_end') continue;
            let data: any;
            try {
              data = JSON.parse(event.data);
            } catch {
              continue;
            }
            const delta = data.choices?.[0]?.delta?.content;
            if (delta) {
              if (!gotText) {
                gotText = true;
                options.onFirstText?.();
              }
              accumulated += delta;
              runNewActions();
              speakReady(false);
              const now = performance.now();
              if (now - lastPaint > 70) {
                setReply(visibleStreamText(accumulated), true);
                lastPaint = now;
              }
            }
            if (data.choices?.[0]?.finish_reason === 'stop') break;
          }
          if (cleanReply(accumulated) || extractActions(accumulated).length) break;
          log('error', `${labelOf(brain)} gave no answer`, candidates.length > 1 ? 'Trying another brain' : '');
        } catch (err) {
          if (controller.signal.aborted) {
            setReply(cleanReply(accumulated) || '(stopped)', false);
            return;
          }
          log('error', `${labelOf(brain)} failed`, err instanceof Error ? err.message : String(err));
          // Half an answer has already been spoken: do not start over.
          if (accumulated) break;
        }
      }

      if (runId !== runIdRef.current) return;
      runNewActions();
      let finalText = cleanReply(accumulated);
      if (!finalText) {
        finalText = actionsDone ? 'Done.' : "Sorry, I couldn't reach any of my brains just now.";
        accumulated = finalText;
        spokenUpTo = 0;
      }
      setReply(finalText, false);
      speakReady(true);
      logTurn(shown, finalText);
      log('reply', 'Response delivered', `${((performance.now() - started) / 1000).toFixed(1)}s · ${labelOf(usedBrain)}`);

      await speaker?.whenIdle();
      if (runId !== runIdRef.current) return;
      const mode = settingsRef.current.mode;
      // After a spoken exchange, stay awake briefly for a follow-up.
      setPhase(mode === 'realtime' || (mode === 'auto' && viaVoice) ? 'listening' : restPhase());
    },
    [log, performAction, restPhase, setPhase],
  );

  /** Wake-up song, then a spoken briefing: date, weather, headlines. */
  const runMorning = useCallback(() => {
    const current = settingsRef.current;
    try {
      localStorage.setItem(MORNING_KEY, new Date().toDateString());
    } catch {
      // without storage the routine may simply run again later today
    }
    const song = current.morningSong.trim();
    log('wake', 'Morning routine', song ? `Wake-up song: ${song}` : 'Briefing');
    // The player turns itself down while the briefing is spoken.
    // A file called wake-up in your music folder wins over the named song.
    void playMusic(song, 'wake-up');
    const weather = current.city.trim()
      ? `the weather today in ${current.city.trim()}`
      : 'the weather if you know where I am (otherwise skip it)';
    const prompt =
      `This is my morning wake-up. Open with a warm welcome and good morning using my name, then talk me through today: the day and date, ${weather}, ` +
      'then the three most important news headlines right now, then my unread emails from today (who they are from and what they are about, or say there are none), and finish with one upbeat line to start my day. ' +
      'Search the web for the weather and the news. Spoken style, well under a minute.';
    void runCommand(prompt, true, { display: 'Good morning' });
  }, [log, playMusic, runCommand]);

  const warmUp = useCallback(() => {
    const current = settingsRef.current;
    const brain = current.model === AUTO_BRAIN ? 'claude-fast' : current.model;
    if (brainsRef.current.some((b) => b.id === brain)) warmBrain(brain, systemPrompt(brain, current));
  }, []);

  const wake = useCallback(
    async (source: 'voice' | 'clap' | 'manual') => {
      if (settingsRef.current.mode === 'mute') return;
      const speaker = speakerRef.current;
      abortRef.current?.abort();
      speaker?.stop();
      warmUp();
      wakeAtRef.current = Date.now();
      if (source !== 'manual' && morningDue(settingsRef.current)) {
        runMorning();
        return;
      }
      const runId = ++runIdRef.current;
      log('wake', `${settingsRef.current.assistantName || 'Jarvis'} activated`, source === 'clap' ? 'Double clap detected' : source === 'voice' ? 'Wake word heard' : 'Activated manually');
      if (source !== 'manual') {
        speaker?.chime('wake');
        speaker?.enqueue(greeting(settingsRef.current.honorific));
        setPhase('thinking');
        await speaker?.whenIdle();
        if (runId !== runIdRef.current) return;
      }
      setPhase('listening');
    },
    [log, runMorning, setPhase, warmUp],
  );

  const handleUtterance = useCallback(
    async (wav: Blob) => {
      const phaseNow = phaseRef.current;
      if (transcribingRef.current) return;
      if (phaseNow !== 'sleeping' && phaseNow !== 'listening') return;

      transcribingRef.current = true;
      const wasListening = phaseNow === 'listening';
      if (wasListening) {
        // Instant acknowledgement while the words are still being transcribed.
        speakerRef.current?.chime('heard');
        setPhase('transcribing');
      }
      let text = '';
      try {
        text = await transcribe(wav, settingsRef.current.language);
      } catch (err) {
        log('error', 'Could not transcribe audio', err instanceof Error ? err.message : '');
      } finally {
        transcribingRef.current = false;
      }
      // The phase may have moved on (typed message, mode change) meanwhile.
      const current = phaseRef.current;
      if (current !== 'sleeping' && current !== 'transcribing') return;
      if (text) setLastHeard(text);

      if (!wasListening) {
        const wakeMatch = text ? parseWake(text, settingsRef.current.assistantName) : null;
        if (!wakeMatch) return;
        if (/\bgood morning\b/i.test(text) && settingsRef.current.morningEnabled) {
          runMorning();
        } else if (wakeMatch.command) {
          log('wake', `${settingsRef.current.assistantName || 'Jarvis'} activated`, 'Wake word heard');
          void runCommand(wakeMatch.command, true);
        } else {
          void wake('voice');
        }
        return;
      }

      if (!text || NOISE_PHRASE.test(text)) {
        setPhase('listening');
        return;
      }
      // With music or a video playing, the microphone hears it too. Unless you
      // just woke Jarvis, a command must then include its name, so song lyrics
      // are never mistaken for you.
      const justWoke = Date.now() - wakeAtRef.current < 12000;
      if (!justWoke && !parseWake(text, settingsRef.current.assistantName) && (await othersPlaying())) {
        setPhase('listening');
        return;
      }
      if (/^(hey |hi |ok |okay )?good morning\b/i.test(text) && settingsRef.current.morningEnabled) {
        runMorning();
        return;
      }
      if (SLEEP_PHRASE.test(text)) {
        const runId = ++runIdRef.current;
        log('system', 'Standing by', 'Sleep phrase heard');
        speakerRef.current?.enqueue(settingsRef.current.honorific.trim() ? `Very good, ${settingsRef.current.honorific.trim()}. I'll be right here.` : "Okay, I'll be right here.");
        setPhase('thinking');
        await speakerRef.current?.whenIdle();
        if (runId === runIdRef.current) setPhase(settingsRef.current.mode === 'realtime' ? 'sleeping' : restPhase());
        return;
      }
      // "Jarvis, ..." while already awake: drop the name, keep the command.
      const again = parseWake(text, settingsRef.current.assistantName);
      void runCommand(again?.command || text, true);
    },
    [log, restPhase, runCommand, runMorning, setPhase, wake],
  );

  // Handlers change identity; the engine keeps calling through this ref.
  const handlersRef = useRef({ handleUtterance, wake });
  handlersRef.current = { handleUtterance, wake };
  const warmUpRef = useRef(warmUp);
  warmUpRef.current = warmUp;
  const runMorningRef = useRef(runMorning);
  runMorningRef.current = runMorning;

  // ---- Lifecycle ----------------------------------------------------------

  useEffect(() => {
    const speaker = new Speaker((isSpeaking) => {
      setSpeaking(isSpeaking);
      engineRef.current?.setPaused(isSpeaking);
    });
    const engine = new VoiceEngine({
      onStatus: (status, detail) => {
        setMicStatus(status);
        setMicDetail(detail || '');
        if (status === 'error' || status === 'unsupported') logRef.current('error', 'Microphone unavailable', detail || '');
      },
      onSpeechStart: () => {
        const p = phaseRef.current;
        if (p === 'listening' || p === 'sleeping') setHearing(true);
      },
      onSpeechDiscarded: () => setHearing(false),
      onUtterance: (wav) => {
        setHearing(false);
        void handlersRef.current.handleUtterance(wav);
      },
      onDoubleClap: () => {
        const p = phaseRef.current;
        if (p === 'sleeping' || p === 'standby') void handlersRef.current.wake('clap');
      },
    });
    speakerRef.current = speaker;
    engineRef.current = engine;
    const initial = settingsRef.current;
    speaker.enabled = initial.voiceReplies && initial.mode !== 'mute';
    speaker.style = { voiceId: initial.voiceId, speed: initial.voiceSpeed, pitch: initial.voicePitch };
    engine.tuning = { clapEnabled: initial.clapEnabled, clapPeak: initial.clapPeak, speechGate: initial.speechGate };

    let cancelled = false;
    void (async () => {
      const [modelList, stt, voice, claudeBrains, voiceList] = await Promise.all([
        fetchModels().then((list) => list.map((m) => m.id)).catch(() => null),
        fetchSpeechHealth().catch(() => ({ available: false, backend: undefined as string | undefined })),
        speaker.init(),
        fetchClaudeBrains(),
        fetchVoices(),
      ]);
      if (cancelled) return;
      setOnline(modelList !== null);
      // Cloud brains only. Models on this PC are listed just as a last
      // resort, when no cloud brain is available at all.
      const real: BrainOption[] = claudeBrains.length
        ? claudeBrains
        : (modelList || []).map((id) => ({ id, label: id, kind: 'local' as const }));
      const options: BrainOption[] = real.length
        ? [{ id: AUTO_BRAIN, label: 'Auto (best brain for each question)', kind: 'auto' }, ...real]
        : [];
      brainsRef.current = options;
      setBrains(options);
      setVoices(voice.backend === 'server' ? voiceList : []);
      setSttBackend(stt.available ? stt.backend || 'speech' : null);
      setVoiceInfo(voice);

      const saved = settingsRef.current.model;
      const fromApp = useAppStore.getState().selectedModel;
      const available = options.map((o) => o.id);
      const firstLocal = (modelList || [])[0] || '';
      const model = available.includes(saved) ? saved : available.includes(fromApp) ? fromApp : firstLocal || available[0] || '';
      if (model !== saved) updateSettings({ model });
      settingsRef.current = { ...settingsRef.current, model };
      memory = await fetchMemory();
      if (cancelled) return;
      if (memory.facts.length || memory.recent.length) {
        log('system', 'Memory loaded', `${memory.facts.length} facts, ${memory.recent.length} recent exchanges`);
      }
      warmUpRef.current();
      // Speak up on its own when the HUD opens: the full briefing the first
      // time before noon, a short welcome otherwise.
      window.setTimeout(() => {
        const now = settingsRef.current;
        if (cancelled || now.mode === 'mute') return;
        if (morningDue(now)) runMorningRef.current();
        else speaker.enqueue(`Welcome back, ${now.honorific.trim() || now.userName.trim() || 'friend'}.`);
      }, 2500);

      log('system', modelList ? 'Core systems online' : 'Server unreachable', modelList ? `${model || 'no model'} · ${stt.available ? stt.backend : 'no speech input'}` : 'Check that OpenJarvis is running');
      if (voice.backend !== 'none') log('system', 'Voice output ready', voice.backend === 'server' ? settingsRef.current.voiceId : voice.voice);
      if (settingsRef.current.mode !== 'mute') void engine.start();
    })();

    // Browsers start audio suspended until the first user gesture.
    const unlock = () => {
      void engine.unlock();
      void speaker.unlock();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);

    return () => {
      cancelled = true;
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      abortRef.current?.abort();
      speaker.stop();
      engine.stop();
      engineRef.current = null;
      speakerRef.current = null;
    };
    // Runs once: the engine and speaker live for the lifetime of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the engine and speaker in step with settings.
  useEffect(() => {
    const engine = engineRef.current;
    const speaker = speakerRef.current;
    if (engine) engine.tuning = { clapEnabled: settings.clapEnabled, clapPeak: settings.clapPeak, speechGate: settings.speechGate };
    if (speaker) {
      speaker.style = { voiceId: settings.voiceId, speed: settings.voiceSpeed, pitch: settings.voicePitch };
      speaker.enabled = settings.voiceReplies && settings.mode !== 'mute';
      if (!speaker.enabled) speaker.stop();
    }
  }, [settings.clapEnabled, settings.clapPeak, settings.speechGate, settings.voiceReplies, settings.mode, settings.voiceId, settings.voiceSpeed, settings.voicePitch]);

  // Turn other apps down while Jarvis is listening, thinking or talking,
  // and bring them back afterwards.
  const duckedRef = useRef(false);
  useEffect(() => {
    const engaged =
      speaking || phase === 'thinking' || phase === 'transcribing' || (phase === 'listening' && settings.mode !== 'realtime') || (hearing && phase === 'listening');
    if (engaged === duckedRef.current) return;
    duckedRef.current = engaged;
    setDuck(engaged);
  }, [phase, speaking, hearing, settings.mode]);
  useEffect(() => () => setDuck(false), []);

  // Fall back to sleep when nothing is said during the follow-up window.
  useEffect(() => {
    if (phase !== 'listening' || hearing || settings.mode === 'realtime') return;
    const timer = window.setTimeout(() => {
      if (phaseRef.current === 'listening') setPhase(restPhase());
    }, FOLLOW_UP_MS);
    return () => window.clearTimeout(timer);
  }, [phase, hearing, settings.mode, restPhase, setPhase]);

  // ---- Public actions -----------------------------------------------------

  const setMode = useCallback(
    (mode: HudMode) => {
      if (mode === settingsRef.current.mode) return;
      runIdRef.current += 1;
      abortRef.current?.abort();
      speakerRef.current?.stop();
      updateSettings({ mode });
      setHearing(false);
      if (mode === 'mute') engineRef.current?.stop();
      else void engineRef.current?.start();
      setPhase(restPhase(mode));
      const labels: Record<HudMode, string> = {
        general: 'Type, or click the core to talk',
        realtime: 'Open microphone, no wake word',
        auto: 'Listening for "Jarvis" or a double clap',
        mute: 'Microphone and voice off',
      };
      log('system', `${mode[0].toUpperCase()}${mode.slice(1)} mode`, labels[mode]);
    },
    [log, restPhase, setPhase, updateSettings],
  );

  const send = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (trimmed) void runCommand(trimmed, false);
    },
    [runCommand],
  );

  const stop = useCallback(() => {
    runIdRef.current += 1;
    abortRef.current?.abort();
    speakerRef.current?.stop();
    setMessages((prev) => prev.map((m) => (m.pending ? { ...m, pending: false, content: m.content || '(stopped)' } : m)));
    setPhase(restPhase());
  }, [restPhase, setPhase]);

  /** Click on the core: talk now, or interrupt whatever is happening. */
  const toggleListening = useCallback(() => {
    const p = phaseRef.current;
    if (speakerRef.current?.speaking || p === 'thinking' || p === 'transcribing') {
      stop();
      return;
    }
    if (settingsRef.current.mode === 'mute') return;
    if (p === 'listening') {
      setPhase(restPhase() === 'listening' ? 'sleeping' : restPhase());
      return;
    }
    void engineRef.current?.start();
    void wake('manual');
  }, [restPhase, setPhase, stop, wake]);

  /** Speak a sample with the current voice settings. */
  const testVoice = useCallback(() => {
    const speaker = speakerRef.current;
    if (!speaker) return;
    speaker.stop();
    const wasEnabled = speaker.enabled;
    speaker.enabled = true;
    speaker.enqueue(VOICE_SAMPLE);
    speaker.enabled = wasEnabled;
  }, []);

  const enableMic = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.status === 'blocked') void engine.unlock();
    else void engine.start();
  }, []);

  const coreState: CoreState = online === false ? 'offline' : speaking ? 'speaking' : phase;

  return useMemo(
    () => ({
      settings,
      updateSettings,
      setMode,
      phase,
      coreState,
      hearing,
      speaking,
      micStatus,
      micDetail,
      messages,
      activity,
      lastHeard,
      brains,
      voices,
      testVoice,
      runMorning,
      music,
      stopMusic,
      musicBlocked,
      sttBackend,
      voiceInfo,
      online,
      send,
      stop,
      toggleListening,
      enableMic,
      engineRef,
      speakerRef,
    }),
    [settings, updateSettings, setMode, phase, coreState, hearing, speaking, micStatus, micDetail, messages, activity, lastHeard, brains, voices, testVoice, runMorning, music, stopMusic, musicBlocked, sttBackend, voiceInfo, online, send, stop, toggleListening, enableMic],
  );
}

export type Jarvis = ReturnType<typeof useJarvis>;
