/** The panels that surround the core on the HUD. Every number shown is live. */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  Activity,
  AudioLines,
  BatteryCharging,
  Bot,
  Cable,
  ChartLine,
  CircleAlert,
  ClipboardCheck,
  Cpu,
  Gauge,
  LayoutGrid,
  MessageSquare,
  Mic,
  Send,
  Sparkles,
  Square,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { HudData, MetricsHistory, SystemMetrics } from './useHudData';
import type { ActivityEntry, ActivityKind, Jarvis } from './useJarvis';
import { LEVEL_HISTORY } from './voiceEngine';

// ---- Building blocks --------------------------------------------------------

export function Panel({
  icon: Icon,
  title,
  aside,
  className = '',
  children,
}: {
  icon: LucideIcon;
  title: string;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`jv-panel ${className}`}>
      <header className="jv-panel-head">
        <Icon size={15} strokeWidth={1.8} className="jv-panel-icon" />
        <h2>{title}</h2>
        {aside && <div className="jv-panel-aside">{aside}</div>}
      </header>
      {children}
    </section>
  );
}

function Dot({ tone }: { tone: 'ok' | 'idle' | 'warn' | 'off' }) {
  return <span className={`jv-dot jv-dot-${tone}`} />;
}

function clock(time: number): string {
  return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function Sparkline({ values, max, height = 30 }: { values: number[]; max?: number; height?: number }) {
  const width = 100;
  if (values.length < 2) return <svg className="jv-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" />;
  const top = Math.max(max ?? 0, ...values, 1e-6);
  const step = width / (values.length - 1);
  const points = values.map((v, i) => `${(i * step).toFixed(1)},${(height - 2 - (v / top) * (height - 4)).toFixed(1)}`);
  return (
    <svg className="jv-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <polygon points={`0,${height} ${points.join(' ')} ${width},${height}`} className="jv-spark-fill" />
      <polyline points={points.join(' ')} className="jv-spark-line" />
    </svg>
  );
}

// ---- System metrics ---------------------------------------------------------

function RingGauge({ label, percent, caption }: { label: string; percent: number | null; caption: string }) {
  const radius = 30;
  const circumference = 2 * Math.PI * radius;
  const value = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const hot = value >= 90;
  return (
    <div className="jv-gauge">
      <span className="jv-gauge-label">{label}</span>
      <div className="jv-gauge-ring">
        <svg viewBox="0 0 72 72" aria-hidden="true">
          <circle cx="36" cy="36" r={radius} className="jv-gauge-track" />
          <circle
            cx="36"
            cy="36"
            r={radius}
            className={`jv-gauge-value ${hot ? 'jv-gauge-hot' : ''}`}
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - value / 100)}
            transform="rotate(-90 36 36)"
          />
        </svg>
        <span className="jv-gauge-number">{percent === null ? '--' : `${Math.round(value)}%`}</span>
      </div>
      <span className="jv-gauge-caption">{caption}</span>
    </div>
  );
}

export function SystemMetricsPanel({ metrics, available }: { metrics: SystemMetrics | null; available: boolean | null }) {
  return (
    <Panel icon={Cpu} title="System Metrics" aside={available === false ? <span className="jv-muted">unavailable</span> : undefined}>
      <div className="jv-gauges">
        <RingGauge label="CPU" percent={metrics?.cpu.percent ?? null} caption={metrics ? `${metrics.cpu.freq_ghz} GHz` : '--'} />
        <RingGauge
          label="GPU"
          percent={metrics?.gpu ? metrics.gpu.percent : null}
          caption={metrics?.gpu ? `${metrics.gpu.mem_used_gb} / ${metrics.gpu.mem_total_gb} GB` : 'no GPU'}
        />
        <RingGauge
          label="RAM"
          percent={metrics?.memory.percent ?? null}
          caption={metrics ? `${metrics.memory.used_gb} / ${metrics.memory.total_gb} GB` : '--'}
        />
        <RingGauge
          label="Storage"
          percent={metrics?.disk.percent ?? null}
          caption={metrics ? `${metrics.disk.used_gb} / ${metrics.disk.total_gb} GB` : '--'}
        />
      </div>
    </Panel>
  );
}

// ---- Agents -----------------------------------------------------------------

const AGENT_TONE: Record<string, 'ok' | 'idle' | 'warn' | 'off'> = {
  running: 'ok',
  idle: 'ok',
  paused: 'idle',
  archived: 'off',
  error: 'warn',
  needs_attention: 'warn',
  budget_exceeded: 'warn',
  stalled: 'warn',
};

export function AgentsPanel({ data }: { data: HudData }) {
  const deployed = data.agents.filter((a) => a.status !== 'archived');
  const active = deployed.filter((a) => a.status === 'running' || a.status === 'idle').length;
  return (
    <Panel
      icon={Bot}
      title="AI Agents"
      className="jv-grow"
      aside={
        <Link to="/agents" className="jv-link">
          {deployed.length ? `${active} active` : 'Set up'}
        </Link>
      }
    >
      <ul className="jv-list jv-scroll">
        {deployed.slice(0, 6).map((agent) => (
          <li key={agent.id} className="jv-row">
            <span className="jv-row-icon"><Bot size={15} /></span>
            <span className="jv-row-text">
              <strong>{agent.name}</strong>
              <small>{agent.current_activity || agent.agent_type.replace(/_/g, ' ')}</small>
            </span>
            <span className="jv-row-status">
              <Dot tone={AGENT_TONE[agent.status] ?? 'idle'} />
              {agent.status.replace(/_/g, ' ')}
            </span>
          </li>
        ))}
        {!deployed.length &&
          data.templates.slice(0, 5).map((template) => (
            <li key={template.id} className="jv-row">
              <span className="jv-row-icon"><Sparkles size={15} /></span>
              <span className="jv-row-text">
                <strong>{template.name}</strong>
                <small>{template.description}</small>
              </span>
              <span className="jv-row-status jv-muted">
                <Dot tone="idle" />
                Available
              </span>
            </li>
          ))}
        {!deployed.length && !data.templates.length && <li className="jv-empty">No agents yet. Create one from the Agents page.</li>}
      </ul>
    </Panel>
  );
}

// ---- Voice ------------------------------------------------------------------

function Waveform({ jarvis }: { jarvis: Jarvis }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const jarvisRef = useRef(jarvis);
  jarvisRef.current = jarvis;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    let raf = 0;
    let last = 0;
    let colours = { idle: '56, 132, 255', active: '74, 190, 255', readAt: -Infinity };
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < 40) return;
      last = now;
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
        canvas.width = Math.round(rect.width * dpr);
        canvas.height = Math.round(rect.height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const j = jarvisRef.current;
      const levels = j.engineRef.current?.levels;
      const speakLevel = j.speakerRef.current?.level ?? 0;
      const mid = rect.height / 2;
      const bars = LEVEL_HISTORY;
      const gap = rect.width / bars;
      const active = j.coreState === 'listening' || j.hearing || j.speaking;
      if (now - colours.readAt > 1000) {
        // Follow the active theme without restarting the animation.
        const style = getComputedStyle(canvas);
        colours = {
          idle: style.getPropertyValue('--jv-a-rgb').trim() || colours.idle,
          active: style.getPropertyValue('--jv-b-rgb').trim() || colours.active,
          readAt: now,
        };
      }
      ctx.fillStyle = active ? `rgba(${colours.active}, 0.95)` : `rgba(${colours.idle}, 0.6)`;
      for (let i = 0; i < bars; i++) {
        let value = levels ? levels[i] * 7 : 0;
        if (j.speaking) {
          // No history for the output voice: shape the current level into a burst.
          const envelope = Math.sin((i / bars) * Math.PI);
          value = speakLevel * envelope * (0.55 + 0.45 * Math.sin(i * 1.7 + now / 90));
        }
        const h = Math.max(1.5, Math.min(1, Math.abs(value)) * (rect.height - 6));
        ctx.fillRect(i * gap + gap * 0.25, mid - h / 2, Math.max(1, gap * 0.5), h);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={canvasRef} className="jv-wave" aria-hidden="true" />;
}

const VOICE_STATUS: Record<string, string> = {
  offline: 'Offline',
  standby: 'Standby',
  sleeping: 'Awaiting wake word',
  listening: 'Listening...',
  transcribing: 'Transcribing...',
  thinking: 'Thinking...',
  speaking: 'Speaking...',
};

export function VoicePanel({ jarvis }: { jarvis: Jarvis }) {
  const { micStatus, coreState, settings, lastHeard, hearing } = jarvis;
  let status = VOICE_STATUS[coreState];
  if (settings.mode === 'mute') status = 'Muted';
  else if (hearing && coreState !== 'speaking') status = 'Hearing you...';

  let hint: ReactNode;
  if (micStatus === 'denied') {
    hint = (
      <button type="button" className="jv-inline-action" onClick={jarvis.enableMic}>
        <CircleAlert size={13} /> Microphone blocked. Allow it in the address bar, then click here.
      </button>
    );
  } else if (micStatus === 'blocked') {
    hint = (
      <button type="button" className="jv-inline-action" onClick={jarvis.enableMic}>
        <Mic size={13} /> Click anywhere to enable the microphone
      </button>
    );
  } else if (micStatus === 'unsupported' || micStatus === 'error') {
    hint = (
      <button type="button" className="jv-inline-action" onClick={jarvis.enableMic} title={jarvis.micDetail}>
        <CircleAlert size={13} /> {jarvis.micDetail || 'The microphone could not be started.'} Click to retry.
      </button>
    );
  } else if (!jarvis.sttBackend && jarvis.online) {
    hint = <span className="jv-muted">Speech recognition is not installed on the server.</span>;
  } else if (lastHeard) {
    hint = <span className="jv-heard">&ldquo;{lastHeard}&rdquo;</span>;
  } else if (settings.mode === 'auto') {
    hint = <span className="jv-muted">Say &ldquo;Hey Jarvis&rdquo; or clap twice</span>;
  } else if (settings.mode === 'realtime') {
    hint = <span className="jv-muted">Just start talking</span>;
  } else if (settings.mode === 'general') {
    hint = <span className="jv-muted">Click the core to talk, or type a message</span>;
  } else {
    hint = <span className="jv-muted">Microphone and voice are off</span>;
  }

  return (
    <Panel icon={Mic} title="Voice Assistant" aside={<span className="jv-accent">{status}</span>}>
      <Waveform jarvis={jarvis} />
      <div className="jv-voice-hint">{hint}</div>
    </Panel>
  );
}

// ---- Analytics --------------------------------------------------------------

const SERIES: Array<{ key: keyof MetricsHistory; label: string; className: string; unit: string }> = [
  { key: 'cpu', label: 'CPU', className: 'jv-series-a', unit: '%' },
  { key: 'gpu', label: 'GPU', className: 'jv-series-b', unit: '%' },
  { key: 'ram', label: 'RAM', className: 'jv-series-c', unit: '%' },
];

export function AnalyticsPanel({ history, metrics }: { history: MetricsHistory; metrics: SystemMetrics | null }) {
  const width = 200;
  const height = 80;
  const line = (values: number[]) => {
    if (values.length < 2) return '';
    const step = width / (values.length - 1);
    return values.map((v, i) => `${(i * step).toFixed(1)},${(height - (Math.min(100, v) / 100) * height).toFixed(1)}`).join(' ');
  };
  const latest = (values: number[]) => (values.length ? Math.round(values[values.length - 1]) : null);
  return (
    <Panel icon={ChartLine} title="System Analytics" className="jv-grow" aside={<span className="jv-muted">Last 3 min</span>}>
      <div className="jv-analytics">
        <svg className="jv-chart" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="CPU, GPU and RAM usage over the last three minutes">
          {[0.25, 0.5, 0.75].map((y) => (
            <line key={y} x1="0" x2={width} y1={height * y} y2={height * y} className="jv-chart-grid" />
          ))}
          {SERIES.map((s) => (
            <polyline key={s.key} points={line(history[s.key])} className={`jv-chart-line ${s.className}`} />
          ))}
        </svg>
        <ul className="jv-legend">
          {SERIES.map((s) => (
            <li key={s.key}>
              <span className={`jv-legend-swatch ${s.className}`} />
              <span>{s.label}</span>
              <strong>{latest(history[s.key]) === null ? '--' : `${latest(history[s.key])}${s.unit}`}</strong>
            </li>
          ))}
          <li>
            <span className="jv-legend-swatch jv-series-d" />
            <span>Network</span>
            <strong>{metrics ? `${(metrics.network.down_mbps + metrics.network.up_mbps).toFixed(1)} Mb` : '--'}</strong>
          </li>
        </ul>
      </div>
    </Panel>
  );
}

// ---- Chat -------------------------------------------------------------------

export function ChatPanel({ jarvis }: { jarvis: Jarvis }) {
  const [draft, setDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const busy = jarvis.coreState === 'thinking' || jarvis.coreState === 'speaking' || jarvis.coreState === 'transcribing';

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [jarvis.messages]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    jarvis.send(draft);
    setDraft('');
  };

  return (
    <Panel icon={MessageSquare} title="Chat Assistant" className="jv-chat" aside={<span className="jv-muted">{jarvis.brains.find((b) => b.id === jarvis.settings.model)?.label ?? (jarvis.settings.model || 'no model')}</span>}>
      <div className="jv-chat-scroll jv-scroll" ref={scrollRef}>
        {!jarvis.messages.length && (
          <p className="jv-empty">
            {jarvis.online === false
              ? 'The OpenJarvis server is not reachable.'
              : 'Ask anything. Replies are spoken aloud and shown here.'}
          </p>
        )}
        {jarvis.messages.map((m) => (
          <div key={m.id} className={`jv-msg jv-msg-${m.role}`}>
            <div className="jv-bubble">
              {m.content || (m.pending ? <span className="jv-typing"><i /><i /><i /></span> : '')}
            </div>
            <time>{clock(m.time)}{m.viaVoice ? ' · voice' : ''}</time>
          </div>
        ))}
      </div>
      <form className="jv-chat-input" onSubmit={submit}>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Type a message..."
          aria-label="Message Jarvis"
          autoComplete="off"
        />
        {busy ? (
          <button type="button" onClick={jarvis.stop} aria-label="Stop" title="Stop">
            <Square size={14} />
          </button>
        ) : (
          <button type="submit" aria-label="Send" title="Send" disabled={!draft.trim()}>
            <Send size={15} />
          </button>
        )}
      </form>
    </Panel>
  );
}

// ---- Activity ---------------------------------------------------------------

const ACTIVITY_ICON: Record<ActivityKind, LucideIcon> = {
  wake: Zap,
  voice: AudioLines,
  reply: MessageSquare,
  tool: Wrench,
  system: Activity,
  error: CircleAlert,
};

export function ActivityPanel({ entries }: { entries: ActivityEntry[] }) {
  return (
    <Panel icon={Activity} title="Activity Log" className="jv-grow" aside={<Link to="/logs" className="jv-link">View all</Link>}>
      <ul className="jv-list jv-scroll">
        {entries.map((entry) => {
          const Icon = ACTIVITY_ICON[entry.kind];
          return (
            <li key={entry.id} className={`jv-row ${entry.kind === 'error' ? 'jv-row-error' : ''}`}>
              <span className="jv-row-icon jv-row-icon-round"><Icon size={14} /></span>
              <span className="jv-row-text">
                <strong>{entry.title}</strong>
                {entry.detail && <small>{entry.detail}</small>}
              </span>
              <time className="jv-row-time">{clock(entry.time)}</time>
            </li>
          );
        })}
        {!entries.length && <li className="jv-empty">Nothing yet.</li>}
      </ul>
    </Panel>
  );
}

// ---- Telemetry --------------------------------------------------------------

function uptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function TelemetryPanel({ metrics, history, available }: { metrics: SystemMetrics | null; history: MetricsHistory; available: boolean | null }) {
  const net = metrics ? metrics.network.down_mbps + metrics.network.up_mbps : null;
  return (
    <Panel
      icon={Gauge}
      title="Telemetry"
      aside={
        <span className={available ? 'jv-ok' : 'jv-muted'}>
          <Dot tone={available ? 'ok' : 'off'} /> {available ? 'Live' : 'Offline'}
        </span>
      }
    >
      <div className="jv-tiles">
        <div className="jv-tile">
          <span>Network</span>
          <strong>{net === null ? '--' : `${net.toFixed(1)} Mbps`}</strong>
          <Sparkline values={history.net} />
        </div>
        <div className="jv-tile">
          <span>GPU temp</span>
          <strong>{metrics?.gpu ? `${Math.round(metrics.gpu.temp_c)}°C` : '--'}</strong>
          <Sparkline values={history.temp} max={100} />
        </div>
        <div className="jv-tile">
          <span>Uptime</span>
          <strong>{metrics ? uptime(metrics.uptime_s) : '--'}</strong>
          <small>{metrics ? `${metrics.processes} processes` : ''}</small>
        </div>
        <div className="jv-tile">
          <span>Load</span>
          <strong>{metrics ? `${Math.round(metrics.cpu.percent)}%` : '--'}</strong>
          <Sparkline values={history.cpu} max={100} />
        </div>
      </div>
    </Panel>
  );
}

// ---- Widgets ----------------------------------------------------------------

export function WidgetsPanel({ data, metrics }: { data: HudData; metrics: SystemMetrics | null }) {
  const battery = metrics?.battery;
  return (
    <Panel icon={LayoutGrid} title="Smart Widgets" aside={<Link to="/data-sources" className="jv-link">Manage</Link>}>
      <div className="jv-tiles">
        <Link to="/data-sources" className="jv-tile jv-widget">
          <Cable size={20} />
          <strong>Connectors</strong>
          <small>{data.connectorsTotal === null ? '--' : `${data.connectorsLinked} of ${data.connectorsTotal} linked`}</small>
        </Link>
        <Link to="/agents" className="jv-tile jv-widget">
          <Wrench size={20} />
          <strong>Tools</strong>
          <small>{data.toolCount === null ? '--' : `${data.toolCount} available`}</small>
        </Link>
        <div className="jv-tile jv-widget">
          <ClipboardCheck size={20} />
          <strong>Approvals</strong>
          <small>{data.approvals === null ? '--' : `${data.approvals} pending`}</small>
        </div>
        <div className="jv-tile jv-widget">
          <BatteryCharging size={20} />
          <strong>{battery ? `${battery.percent}%` : 'Power'}</strong>
          <small>{battery ? (battery.plugged ? 'Plugged in' : 'On battery') : 'No battery'}</small>
        </div>
      </div>
    </Panel>
  );
}
