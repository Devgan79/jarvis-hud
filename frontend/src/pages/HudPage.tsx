/**
 * Full-screen JARVIS HUD: live system panels around an animated core, with an
 * always-listening voice loop (wake word, double clap, spoken replies).
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { Eye, Maximize, MessageSquare, MicOff, Palette, Radio, Settings, Sparkles, Volume2, X, Zap, type LucideIcon } from 'lucide-react';
import { CoreOrb } from '../hud/CoreOrb';
import { MusicPlayer } from '../hud/MusicPlayer';
import { CORE_STYLES, ParticleCore } from '../hud/ParticleCore';
import {
  ActivityPanel,
  AgentsPanel,
  AnalyticsPanel,
  ChatPanel,
  SystemMetricsPanel,
  TelemetryPanel,
  VoicePanel,
  WidgetsPanel,
} from '../hud/HudPanels';
import { isClaudeBrain, runAction } from '../hud/brain';
import { apiFetch } from '../lib/api';
import { THEMES, getTheme } from '../hud/themes';
import { useHudData, useSystemMetrics } from '../hud/useHudData';
import { VOICE_PRESETS, useJarvis, type HudMode, type Jarvis } from '../hud/useJarvis';
import '../hud/hud.css';
import '../hud/hud-themes.css';
import '../hud/hud-layout.css';

const MODES: Array<{ id: HudMode; label: string; hint: string; icon: LucideIcon }> = [
  { id: 'general', label: 'General', hint: 'Type, or click the core to talk', icon: MessageSquare },
  { id: 'realtime', label: 'Realtime', hint: 'Open mic conversation, no wake word', icon: Radio },
  { id: 'auto', label: 'Auto', hint: 'Always listening for "Jarvis" or a double clap', icon: Zap },
  { id: 'mute', label: 'Mute', hint: 'Microphone and voice off', icon: MicOff },
];

const CORE_CAPTION: Record<string, string> = {
  offline: 'SERVER OFFLINE',
  standby: 'STANDING BY',
  sleeping: 'AWAITING WAKE WORD',
  listening: 'LISTENING',
  transcribing: 'TRANSCRIBING',
  thinking: 'THINKING',
  speaking: 'SPEAKING',
};

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function StatusItem({ label, value, tone }: { label: string; value: string; tone: 'ok' | 'idle' | 'off' }) {
  return (
    <li>
      <span>{label}</span>
      <strong>
        <i className={`jv-dot jv-dot-${tone}`} />
        {value}
      </strong>
    </li>
  );
}

type GenderFilter = 'all' | 'Male' | 'Female';

function SettingsSheet({ jarvis, onClose }: { jarvis: Jarvis; onClose: () => void }) {
  const { settings, updateSettings, brains, voices, voiceInfo } = jarvis;
  const [gender, setGender] = useState<GenderFilter>('all');
  const shownVoices = useMemo(
    () => voices.filter((v) => gender === 'all' || v.gender === gender || v.id === settings.voiceId),
    [voices, gender, settings.voiceId],
  );
  const claudeSelected = isClaudeBrain(settings.model);
  const pitchLabel = settings.voicePitch === 0 ? 'natural' : `${settings.voicePitch > 0 ? '+' : ''}${settings.voicePitch} Hz`;

  return (
    <div className="jv-sheet" role="dialog" aria-label="HUD settings">
      <header>
        <h2>Settings</h2>
        <button type="button" onClick={onClose} aria-label="Close settings">
          <X size={16} />
        </button>
      </header>

      <h3>Names</h3>
      <label>
        <span>Assistant name (also the wake word)</span>
        <input type="text" value={settings.assistantName} maxLength={24} onChange={(e) => updateSettings({ assistantName: e.target.value })} placeholder="Jarvis" />
      </label>
      <label>
        <span>Your name</span>
        <input type="text" value={settings.userName} maxLength={32} onChange={(e) => updateSettings({ userName: e.target.value })} placeholder="What should I call you?" />
      </label>
      <label>
        <span>How it addresses you</span>
        <input type="text" value={settings.honorific} maxLength={20} onChange={(e) => updateSettings({ honorific: e.target.value })} placeholder="sir, boss, ma'am, or leave empty" />
      </label>
      <label>
        <span>Your city (for weather)</span>
        <input type="text" value={settings.city} maxLength={48} onChange={(e) => updateSettings({ city: e.target.value })} placeholder="Leave empty to detect it automatically" />
      </label>

      <label>
        <span>
          Humour setting <span className="jv-slider-value">{Math.round(settings.humor)}%</span>
        </span>
        <span className="jv-slider-row">
          serious
          <input type="range" min={0} max={100} step={5} value={settings.humor} onChange={(e) => updateSettings({ humor: Number(e.target.value) })} />
          TARS
        </span>
      </label>
      <button type="button" className="jv-button" onClick={() => void runAction('memory_folder', '')}>
        Open {settings.assistantName || 'Jarvis'}'s memory folder
      </button>

      <hr />
      <h3>Skin</h3>
      <div className="jv-themes">
        {THEMES.map((theme) => (
          <button
            key={theme.id}
            type="button"
            className="jv-theme"
            aria-pressed={settings.theme === theme.id}
            onClick={() => updateSettings({ theme: theme.id })}
          >
            <span className="jv-theme-chips" aria-hidden="true">
              {theme.swatch.map((colour) => (
                <i key={colour} style={{ background: colour }} />
              ))}
            </span>
            <strong>{theme.name}</strong>
            <small>{theme.tagline}</small>
          </button>
        ))}
      </div>

      <label>
        <span>Core</span>
        <span className="jv-segment" role="group" aria-label="Core style">
          {CORE_STYLES.map((core) => (
            <button key={core.id} type="button" aria-pressed={settings.coreStyle === core.id} onClick={() => updateSettings({ coreStyle: core.id })}>
              {core.name}
            </button>
          ))}
        </span>
      </label>

      <hr />
      <h3>Voice</h3>
      {voices.length > 0 ? (
        <>
          <label>
            <span>Saved voices</span>
            <span className="jv-segment" role="group" aria-label="Saved voices">
              {VOICE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={settings.voiceId === preset.voiceId && settings.voicePitch === preset.voicePitch && settings.voiceSpeed === preset.voiceSpeed}
                  onClick={() => updateSettings({ voiceId: preset.voiceId, voicePitch: preset.voicePitch, voiceSpeed: preset.voiceSpeed })}
                >
                  {preset.name}
                </button>
              ))}
            </span>
          </label>
          <div className="jv-segment" role="group" aria-label="Voice gender">
            {(['all', 'Male', 'Female'] as GenderFilter[]).map((g) => (
              <button key={g} type="button" aria-pressed={gender === g} onClick={() => setGender(g)}>
                {g === 'all' ? 'All' : g}
              </button>
            ))}
          </div>
          <label>
            <span>Voice</span>
            <select value={settings.voiceId} onChange={(e) => updateSettings({ voiceId: e.target.value })}>
              {shownVoices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} · {v.gender} · {v.locale.replace('en-', '')}
                  {v.natural ? ' · most natural' : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>
              Pitch <span className="jv-slider-value">{pitchLabel}</span>
            </span>
            <span className="jv-slider-row">
              deeper
              <input
                type="range"
                min={-40}
                max={40}
                step={2}
                value={settings.voicePitch}
                onChange={(e) => updateSettings({ voicePitch: Number(e.target.value) })}
              />
              higher
            </span>
          </label>
          <label>
            <span>
              Speed <span className="jv-slider-value">{settings.voiceSpeed.toFixed(2)}x</span>
            </span>
            <span className="jv-slider-row">
              slower
              <input
                type="range"
                min={0.75}
                max={1.4}
                step={0.05}
                value={settings.voiceSpeed}
                onChange={(e) => updateSettings({ voiceSpeed: Number(e.target.value) })}
              />
              faster
            </span>
          </label>
          <div className="jv-segment">
            <button type="button" className="jv-button-primary" onClick={jarvis.testVoice}>
              <Volume2 size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} />
              Test this voice
            </button>
            <button type="button" onClick={() => updateSettings({ voicePitch: 0, voiceSpeed: 1.05 })}>
              Reset
            </button>
          </div>
        </>
      ) : (
        <p className="jv-sheet-note">
          {voiceInfo.backend === 'browser' ? `Using the browser voice: ${voiceInfo.voice}.` : 'No voice is available right now.'}
        </p>
      )}
      <label className="jv-check">
        <input type="checkbox" checked={settings.voiceReplies} onChange={(e) => updateSettings({ voiceReplies: e.target.checked })} />
        <span>Speak replies aloud</span>
      </label>

      <hr />
      <h3>Brain</h3>
      <label>
        <span>Language model</span>
        <select value={settings.model} onChange={(e) => updateSettings({ model: e.target.value })}>
          {!brains.length && <option value="">No models found</option>}
          {brains.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
              {b.kind === 'local' ? ' (on this PC)' : ''}
            </option>
          ))}
        </select>
      </label>
      <p className="jv-sheet-note">
        {claudeSelected
          ? 'Claude runs through the claude command line tool under your own Claude login, and can search the web. It needs a one-time sign-in: run claude in a terminal and type /login.'
          : 'Small models on this PC answer fast but are not very smart. Claude is far more natural to talk to.'}
      </p>

      <p className="jv-sheet-note">
        Auto picks a fast brain for quick things and the smartest one for hard questions, and falls back if one fails. To add Gemini,
        OpenAI or OpenRouter (DeepSeek and many more), paste a key on the <Link to="/settings">classic Settings page</Link>; they show up here
        by themselves.
      </p>
      <p className="jv-sheet-note">
        Free extra brains: a Gemini key from aistudio.google.com/apikey, or an OpenRouter key from openrouter.ai/keys (it includes free
        DeepSeek models). Paste them into the keys file, save it, then press Reload.
      </p>
      <div className="jv-segment">
        <button type="button" onClick={() => void runAction('keys_file', '')}>
          Open my brain keys file
        </button>
        <button
          type="button"
          onClick={() => {
            void apiFetch('/v1/cloud/reload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
              .catch(() => null)
              .then(() => window.location.reload());
          }}
        >
          Reload brains
        </button>
      </div>
      <label className="jv-check">
        <input type="checkbox" checked={settings.screenLook} onChange={(e) => updateSettings({ screenLook: e.target.checked })} />
        <span>
          Look at my screen when I ask
          <small>Say "look at my screen" or "what is this error". A screenshot goes to Claude with that question only.</small>
        </span>
      </label>

      <hr />
      <h3>Morning routine</h3>
      <label className="jv-check">
        <input type="checkbox" checked={settings.morningEnabled} onChange={(e) => updateSettings({ morningEnabled: e.target.checked })} />
        <span>
          Wake-up song and briefing
          <small>
            Say "Good morning, {settings.assistantName || 'Jarvis'}" at any time, or just wake it for the first time before noon. Your song plays, then
            the date, weather and headlines.
          </small>
        </span>
      </label>
      <label>
        <span>Wake-up song</span>
        <input type="text" value={settings.morningSong} maxLength={80} onChange={(e) => updateSettings({ morningSong: e.target.value })} placeholder="Song and artist, or leave empty" />
      </label>
      <p className="jv-sheet-note">
        Most reliable: put an audio file you own in your Jarvis music folder and name it <strong>wake-up</strong> (for example wake-up.mp3). It
        plays instantly from this PC. Otherwise the song above is looked up online.
      </p>
      <button type="button" className="jv-button" onClick={() => void runAction('music_folder', '')}>
        Open my Jarvis music folder
      </button>
      <button type="button" className="jv-button" onClick={() => { onClose(); jarvis.runMorning(); }}>
        Run the morning routine now
      </button>

      <hr />
      <h3>Listening</h3>
      <label>
        <span>Speech language</span>
        <select value={settings.language} onChange={(e) => updateSettings({ language: e.target.value })}>
          <option value="en">English</option>
          <option value="hi">Hindi</option>
          <option value="">Auto-detect (slower)</option>
        </select>
      </label>
      <label className="jv-check">
        <input type="checkbox" checked={settings.clapEnabled} onChange={(e) => updateSettings({ clapEnabled: e.target.checked })} />
        <span>
          Wake on double clap
          <small>Two sharp claps, about half a second apart</small>
        </span>
      </label>
      <label>
        <span>Clap sensitivity</span>
        <input
          type="range"
          min={0.1}
          max={0.7}
          step={0.05}
          value={0.8 - settings.clapPeak}
          onChange={(e) => updateSettings({ clapPeak: Number((0.8 - Number(e.target.value)).toFixed(2)) })}
        />
      </label>
      <label>
        <span>Voice sensitivity</span>
        <input
          type="range"
          min={0.5}
          max={2.5}
          step={0.1}
          value={3 - settings.speechGate}
          onChange={(e) => updateSettings({ speechGate: Number((3 - Number(e.target.value)).toFixed(1)) })}
        />
      </label>
      <p className="jv-sheet-note">Raise the sensitivity if Jarvis misses you; lower it if a noisy room keeps triggering it.</p>
    </div>
  );
}

export function HudPage() {
  const jarvis = useJarvis();
  const { metrics, history, available } = useSystemMetrics();
  const data = useHudData();
  const now = useClock();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const theme = getTheme(jarvis.settings.theme);
  const nextTheme = () => {
    const index = THEMES.findIndex((t) => t.id === theme.id);
    jarvis.updateSettings({ theme: THEMES[(index + 1) % THEMES.length].id });
  };

  // The HUD is always dark, whatever theme the rest of the app uses.
  useEffect(() => {
    const previous = document.title;
    document.title = 'JARVIS';
    return () => {
      document.title = previous;
    };
  }, []);

  // The app's offline cache serves the previous build on the first load after
  // an update. The HUD runs unattended, so reload as soon as the new build
  // takes over instead of showing stale code until someone refreshes.
  useEffect(() => {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const hadController = Boolean(sw.controller);
    const onChange = () => {
      if (hadController) window.location.reload();
    };
    sw.addEventListener('controllerchange', onChange);
    void sw.getRegistration().then((registration) => registration?.update()).catch(() => {});
    return () => sw.removeEventListener('controllerchange', onChange);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (settingsOpen) setSettingsOpen(false);
        else jarvis.stop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [jarvis, settingsOpen]);

  const { engineRef, speakerRef } = jarvis;
  const getLevel = useCallback(() => {
    const speaker = speakerRef.current;
    if (speaker?.speaking) return speaker.level;
    return engineRef.current?.level ?? 0;
  }, [engineRef, speakerRef]);

  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => {});
  };

  const { settings, coreState, micStatus } = jarvis;
  const micLive = micStatus === 'on';
  const wakeArmed = micLive && coreState === 'sleeping';
  const voiceLabel = jarvis.voiceInfo.backend === 'none' ? 'Offline' : !settings.voiceReplies || settings.mode === 'mute' ? 'Off' : 'Online';
  const name = (settings.assistantName.trim() || 'Jarvis').toUpperCase();
  const brainLabel = jarvis.brains.find((b) => b.id === settings.model)?.label ?? settings.model;
  const lastUser = [...jarvis.messages].reverse().find((m) => m.role === 'user');
  const lastReply = [...jarvis.messages].reverse().find((m) => m.role === 'assistant');
  const replyText = lastReply?.content ? (lastReply.content.length > 260 ? `…${lastReply.content.slice(-260)}` : lastReply.content) : '';

  return (
    <div
      className={`jv-hud jv-state-${coreState}`}
      data-shape={theme.shape}
      data-fx={theme.fx}
      data-focus={settings.focus ? 'on' : undefined}
      style={theme.vars as CSSProperties}
    >
      <header className="jv-top">
        <div className="jv-brand">
          <span className="jv-logo" aria-hidden="true" />
          <span className="jv-brand-name">{name}</span>
          <span className="jv-brand-tag">{settings.userName.trim() ? `Online for ${settings.userName.trim()}` : 'Your AI Assistant'}</span>
        </div>
        <div className="jv-clock">
          <span>{now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</span>
          <strong>{now.toLocaleTimeString([], { hour12: false })}</strong>
        </div>
        <div className="jv-top-status">
          <span className={jarvis.online ? 'jv-ok' : 'jv-warn'}>
            <i className={`jv-dot jv-dot-${jarvis.online ? 'ok' : 'warn'}`} />
            {jarvis.online === null ? 'Connecting' : jarvis.online ? 'Online' : 'Offline'}
          </span>
          <span className="jv-accent">
            <Sparkles size={13} />
            {settings.model ? brainLabel.replace(/ \(.*\)$/, '') : 'No brain'}
          </span>
          <button
            type="button"
            className="jv-icon-button"
            onClick={() => jarvis.updateSettings({ focus: !settings.focus })}
            title={settings.focus ? 'Show the panels' : 'Focus: hide the panels'}
            aria-label="Toggle focus view"
            aria-pressed={settings.focus}
          >
            <Eye size={15} />
          </button>
          <button type="button" className="jv-icon-button" onClick={nextTheme} title={`Skin: ${theme.name} (click for next)`} aria-label="Next skin">
            <Palette size={15} />
          </button>
          <Link to="/" className="jv-icon-button" title="Classic interface" aria-label="Classic interface">
            <MessageSquare size={15} />
          </Link>
          <button type="button" className="jv-icon-button" onClick={fullscreen} title="Fullscreen" aria-label="Toggle fullscreen">
            <Maximize size={15} />
          </button>
          <button type="button" className="jv-icon-button" onClick={() => setSettingsOpen((v) => !v)} title="Settings" aria-label="Settings" aria-expanded={settingsOpen}>
            <Settings size={15} />
          </button>
        </div>
      </header>

      <main className="jv-grid">
        {/* The core fills the whole screen behind the panels. */}
        <div className="jv-stage jv-stage-full">
          {settings.coreStyle === 'wire' ? (
            <CoreOrb state={coreState} hearing={jarvis.hearing} getLevel={getLevel} palette={theme.orb} />
          ) : (
            <ParticleCore style={settings.coreStyle} state={coreState} hearing={jarvis.hearing} getLevel={getLevel} palette={theme.orb} />
          )}
          <button
            type="button"
            className="jv-core"
            onClick={jarvis.toggleListening}
            aria-label={coreState === 'listening' ? 'Stop listening' : `Talk to ${settings.assistantName || 'Jarvis'}`}
            title={settings.mode === 'mute' ? 'Muted' : 'Click to talk, or to interrupt'}
          />
        </div>

        <div className="jv-col">
          <SystemMetricsPanel metrics={metrics} available={available} />
          <VoicePanel jarvis={jarvis} />
          <AgentsPanel data={data} />
          <AnalyticsPanel history={history} metrics={metrics} />
        </div>

        <div className="jv-center">
          <div className="jv-title">
            <h1>{name}</h1>
            <p aria-live="polite">{settings.mode === 'mute' ? 'MUTED' : CORE_CAPTION[coreState]}</p>
          </div>
          <ul className="jv-status jv-status-left">
            <StatusItem label="Speech Input" value={jarvis.sttBackend ? 'Online' : 'Offline'} tone={jarvis.sttBackend ? 'ok' : 'off'} />
            <StatusItem label="Voice Output" value={voiceLabel} tone={voiceLabel === 'Online' ? 'ok' : 'off'} />
            <StatusItem label="Wake Word" value={wakeArmed ? 'Armed' : micLive && settings.mode === 'realtime' ? 'Not needed' : 'Standby'} tone={wakeArmed ? 'ok' : 'idle'} />
            <StatusItem label="Clap Detect" value={micLive && settings.clapEnabled ? 'Armed' : 'Off'} tone={micLive && settings.clapEnabled ? 'ok' : 'off'} />
          </ul>
          <ul className="jv-status jv-status-right">
            <StatusItem label="Brain" value={settings.model ? brainLabel.replace(/ \(.*\)$/, '') : 'None'} tone={settings.model ? 'ok' : 'off'} />
            <StatusItem label="Tools" value={data.toolCount === null ? '--' : `${data.toolCount} loaded`} tone={data.toolCount ? 'ok' : 'idle'} />
            <StatusItem label="Connectors" value={data.connectorsLinked === null ? '--' : `${data.connectorsLinked} linked`} tone={data.connectorsLinked ? 'ok' : 'idle'} />
            <StatusItem label="Screen Look" value={settings.screenLook ? 'On request' : 'Off'} tone={settings.screenLook ? 'ok' : 'off'} />
          </ul>

          <div className="jv-subtitles">
            {lastUser && <p className="jv-sub-user">{lastUser.content}</p>}
            {replyText && <p className="jv-sub-reply">{replyText}</p>}
          </div>

          <div className="jv-modes" role="radiogroup" aria-label="Assistant mode">
            {MODES.map(({ id, label, hint, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={settings.mode === id}
                className={settings.mode === id ? 'jv-mode jv-mode-active' : 'jv-mode'}
                onClick={() => jarvis.setMode(id)}
                title={hint}
              >
                <span className="jv-mode-icon"><Icon size={17} strokeWidth={1.8} /></span>
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="jv-col">
          <ChatPanel jarvis={jarvis} />
          <ActivityPanel entries={jarvis.activity} />
          <TelemetryPanel metrics={metrics} history={history} available={available} />
          <WidgetsPanel data={data} metrics={metrics} />
        </div>
      </main>

      {jarvis.music && (
        <MusicPlayer
          track={jarvis.music}
          duck={jarvis.speaking || jarvis.hearing || coreState === 'listening' || coreState === 'transcribing'}
          onClose={jarvis.stopMusic}
          onBlocked={jarvis.musicBlocked}
        />
      )}
      {settingsOpen && <SettingsSheet jarvis={jarvis} onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
