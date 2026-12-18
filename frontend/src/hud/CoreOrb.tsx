/**
 * The animated AI core: a rotating wireframe sphere inside HUD rings, standing
 * on a holographic platform. It reacts to what Jarvis is doing and to the live
 * audio level (microphone while listening, voice while speaking).
 */
import { useEffect, useRef } from 'react';
import type { HudTheme, Rgb } from './themes';
import type { CoreState } from './useJarvis';

interface Props {
  state: CoreState;
  hearing: boolean;
  /** Returns the current audio level, 0..1. Called every frame. */
  getLevel: () => number;
  palette: HudTheme['orb'];
}

interface Look {
  rgb: Rgb;
  spin: number;
  glow: number;
}

const OFFLINE: Rgb = [120, 134, 160];

function lookFor(state: CoreState, palette: HudTheme['orb']): Look {
  switch (state) {
    case 'offline':
      return { rgb: OFFLINE, spin: 0.05, glow: 0.25 };
    case 'standby':
      return { rgb: palette.idle, spin: 0.12, glow: 0.55 };
    case 'sleeping':
      return { rgb: palette.idle, spin: 0.1, glow: 0.5 };
    case 'listening':
      return { rgb: palette.active, spin: 0.22, glow: 0.9 };
    case 'transcribing':
      return { rgb: palette.think, spin: 0.5, glow: 0.85 };
    case 'thinking':
      return { rgb: palette.think, spin: 0.75, glow: 0.95 };
    default:
      return { rgb: palette.active, spin: 0.28, glow: 1 };
  }
}

const NODE_COUNT = 84;

function buildSphere() {
  const nodes: Array<[number, number, number]> = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < NODE_COUNT; i++) {
    const y = 1 - (i / (NODE_COUNT - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const theta = golden * i;
    nodes.push([Math.cos(theta) * r, y, Math.sin(theta) * r]);
  }
  // Link every node to its three nearest neighbours.
  const edges: Array<[number, number]> = [];
  const seen = new Set<string>();
  nodes.forEach((a, i) => {
    const nearest = nodes
      .map((b, j) => ({ j, d: (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 }))
      .filter((n) => n.j !== i)
      .sort((p, q) => p.d - q.d)
      .slice(0, 3);
    for (const { j } of nearest) {
      const key = i < j ? `${i}-${j}` : `${j}-${i}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push([i, j]);
      }
    }
  });
  return { nodes, edges };
}

const SPHERE = buildSphere();

export function CoreOrb({ state, hearing, getLevel, palette }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef({ state, hearing, getLevel, palette });
  stateRef.current = { state, hearing, getLevel, palette };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0;
    let last = performance.now();
    let angle = 0;
    let ring = 0;
    let level = 0;
    const first = lookFor(stateRef.current.state, stateRef.current.palette);
    const colour = [...first.rgb];
    let glow = first.glow;

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      // ~30 fps is plenty and keeps a small GPU free for the model.
      if (now - last < 32) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (width < 10 || height < 10) return;

      const current = stateRef.current;
      const look = lookFor(current.state, current.palette);
      const target = current.getLevel();
      level += (target - level) * 0.35;
      for (let i = 0; i < 3; i++) colour[i] += (look.rgb[i] - colour[i]) * 0.08;
      glow += (look.glow - glow) * 0.08;
      const motion = reduceMotion ? 0.15 : 1;
      angle += dt * look.spin * motion * (1 + level * 1.5);
      ring += dt * (0.15 + look.spin * 0.5) * motion;

      const rgb = `${colour[0] | 0}, ${colour[1] | 0}, ${colour[2] | 0}`;
      const c = (alpha: number) => `rgba(${rgb}, ${Math.max(0, Math.min(1, alpha))})`;
      const t = now / 1000;
      const breathe = 0.5 + 0.5 * Math.sin(t * (current.state === 'thinking' ? 5 : 1.4));
      const pulse = Math.max(level, current.state === 'thinking' ? breathe * 0.35 : breathe * 0.08);

      const cx = width / 2;
      const cy = height * 0.46;
      const R = Math.min(width * 0.21, height * 0.26);

      ctx.clearRect(0, 0, width, height);

      // Ambient glow behind everything
      const ambient = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 2.6);
      ambient.addColorStop(0, c(0.22 * glow + pulse * 0.12));
      ambient.addColorStop(0.5, c(0.06 * glow));
      ambient.addColorStop(1, c(0));
      ctx.fillStyle = ambient;
      ctx.fillRect(0, 0, width, height);

      // Crosshair axes
      ctx.lineWidth = 1;
      ctx.strokeStyle = c(0.28);
      ctx.setLineDash([2, 6]);
      ctx.beginPath();
      ctx.moveTo(cx - R * 2.15, cy);
      ctx.lineTo(cx + R * 2.15, cy);
      ctx.moveTo(cx, cy - R * 1.85);
      ctx.lineTo(cx, cy + R * 1.4);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const side of [-1, 1]) {
        for (const dist of [1.45, 2.15]) {
          ctx.fillStyle = c(0.9);
          ctx.beginPath();
          ctx.arc(cx + side * R * dist, cy, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // HUD rings: [radius, width, alpha, speed, segments, fill fraction]
      const rings: Array<[number, number, number, number, number, number]> = [
        [1.2, 1, 0.5, 0.6, 1, 1],
        [1.34, 3, 0.75, -0.9, 3, 0.62],
        [1.5, 1, 0.35, 0.4, 60, 0.35],
        [1.66, 2, 0.55, 0.7, 2, 0.4],
        [1.84, 1, 0.22, -0.3, 1, 1],
      ];
      for (const [radius, lineWidth, alpha, speed, segments, fill] of rings) {
        const r = R * radius * (1 + pulse * 0.03 * (radius - 1));
        const span = (Math.PI * 2) / segments;
        ctx.lineWidth = lineWidth;
        ctx.strokeStyle = c(alpha * (0.6 + glow * 0.4));
        ctx.shadowColor = c(0.8);
        ctx.shadowBlur = lineWidth > 1 ? 10 : 0;
        for (let s = 0; s < segments; s++) {
          const start = ring * speed * 2 + s * span;
          ctx.beginPath();
          ctx.arc(cx, cy, r, start, start + span * fill);
          ctx.stroke();
        }
      }
      ctx.shadowBlur = 0;

      // Holographic platform under the sphere
      const py = cy + R * 1.55;
      for (let i = 0; i < 6; i++) {
        const rx = R * (0.75 + i * 0.3) * (1 + pulse * 0.04 * i);
        const ry = rx * 0.2;
        ctx.lineWidth = i % 2 === 0 ? 2 : 1;
        ctx.strokeStyle = c((0.55 - i * 0.075) * (0.5 + glow * 0.5));
        ctx.shadowColor = c(0.9);
        ctx.shadowBlur = i < 3 ? 12 : 0;
        ctx.beginPath();
        if (i % 2 === 1) {
          ctx.setLineDash([14, 10]);
          ctx.lineDashOffset = -ring * 60 * (i % 4 === 1 ? 1 : -1);
        }
        ctx.ellipse(cx, py, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.shadowBlur = 0;
      const beam = ctx.createLinearGradient(0, cy + R * 0.6, 0, py);
      beam.addColorStop(0, c(0));
      beam.addColorStop(1, c(0.16 * glow + pulse * 0.1));
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(cx - R * 0.55, cy + R * 0.75);
      ctx.lineTo(cx + R * 0.55, cy + R * 0.75);
      ctx.lineTo(cx + R * 0.95, py);
      ctx.lineTo(cx - R * 0.95, py);
      ctx.closePath();
      ctx.fill();

      // Sphere body
      const sphereR = R * (1 + pulse * 0.05);
      const body = ctx.createRadialGradient(cx, cy, 0, cx, cy, sphereR);
      body.addColorStop(0, c(0.55 * glow + pulse * 0.3));
      body.addColorStop(0.45, c(0.2 * glow));
      body.addColorStop(1, c(0.06));
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(cx, cy, sphereR, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = c(0.85);
      ctx.shadowColor = c(1);
      ctx.shadowBlur = 18;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Wireframe network
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const tilt = 0.35;
      const cosT = Math.cos(tilt);
      const sinT = Math.sin(tilt);
      const projected = SPHERE.nodes.map(([x, y, z]) => {
        const x1 = x * cosA + z * sinA;
        const z1 = -x * sinA + z * cosA;
        const y1 = y * cosT - z1 * sinT;
        const z2 = y * sinT + z1 * cosT;
        return [cx + x1 * sphereR * 0.96, cy + y1 * sphereR * 0.96, z2] as const;
      });
      ctx.lineWidth = 0.8;
      for (const [a, b] of SPHERE.edges) {
        const pa = projected[a];
        const pb = projected[b];
        const depth = (pa[2] + pb[2]) / 2;
        ctx.strokeStyle = c(0.1 + (depth + 1) * 0.22);
        ctx.beginPath();
        ctx.moveTo(pa[0], pa[1]);
        ctx.lineTo(pb[0], pb[1]);
        ctx.stroke();
      }
      for (const [x, y, z] of projected) {
        const front = (z + 1) / 2;
        ctx.fillStyle = `rgba(210, 236, 255, ${0.15 + front * 0.75})`;
        ctx.beginPath();
        ctx.arc(x, y, 0.8 + front * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }

      // Bright heart of the core
      const heartR = R * (0.34 + pulse * 0.22);
      const heart = ctx.createRadialGradient(cx, cy, 0, cx, cy, heartR);
      heart.addColorStop(0, `rgba(255, 255, 255, ${0.95 * glow})`);
      heart.addColorStop(0.25, c(0.8 * glow));
      heart.addColorStop(1, c(0));
      ctx.fillStyle = heart;
      ctx.beginPath();
      ctx.arc(cx, cy, heartR, 0, Math.PI * 2);
      ctx.fill();

      // Listening ripple while the user is speaking
      if (current.hearing) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = c(0.5 + level * 0.5);
        ctx.beginPath();
        ctx.arc(cx, cy, sphereR * (1.06 + level * 0.1), 0, Math.PI * 2);
        ctx.stroke();
      }
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className="jv-orb-canvas" aria-hidden="true" />;
}
