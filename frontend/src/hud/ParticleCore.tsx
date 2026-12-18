/**
 * The particle core: thousands of points forming a nebula, a spiral galaxy or
 * a globe. The cloud breathes when idle and shakes with the live audio level:
 * your voice while you speak, Jarvis's voice while it answers.
 */
import { useEffect, useRef } from 'react';
import type { HudTheme, Rgb } from './themes';
import type { CoreState } from './useJarvis';

export type CoreStyle = 'blackhole' | 'nebula' | 'galaxy' | 'sphere' | 'wire';

export const CORE_STYLES: Array<{ id: CoreStyle; name: string }> = [
  { id: 'blackhole', name: 'Black hole' },
  { id: 'nebula', name: 'Nebula' },
  { id: 'galaxy', name: 'Galaxy' },
  { id: 'sphere', name: 'Globe' },
  { id: 'wire', name: 'Wireframe' },
];

interface Props {
  style: Exclude<CoreStyle, 'wire'>;
  state: CoreState;
  hearing: boolean;
  getLevel: () => number;
  palette: HudTheme['orb'];
}

interface Cloud {
  count: number;
  /** x, y, z per particle, in units of the core radius */
  pos: Float32Array;
  /** 0..1: where the particle sits between the theme's two colours */
  tint: Float32Array;
  size: Float32Array;
  phase: Float32Array;
  /** how strongly the particle reacts to sound */
  react: Float32Array;
  tilt: number;
}

// Deterministic randomness so the shape is identical on every load.
function mulberry(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildCloud(style: Props['style']): Cloud {
  const rand = mulberry(style === 'nebula' ? 11 : style === 'galaxy' ? 23 : style === 'blackhole' ? 51 : 37);
  const gauss = () => (rand() + rand() + rand() + rand() - 2) / 2;
  const points: number[] = [];
  const tints: number[] = [];
  const sizes: number[] = [];
  const reacts: number[] = [];
  const add = (x: number, y: number, z: number, tint: number, size: number, react: number) => {
    points.push(x, y, z);
    tints.push(tint);
    sizes.push(size);
    reacts.push(react);
  };

  if (style === 'blackhole') {
    // Accretion disk: a flat ring of matter, densest and brightest at its inner edge.
    for (let i = 0; i < 3600; i++) {
      const r = 0.46 + Math.pow(rand(), 1.7) * 1.75;
      const a = rand() * Math.PI * 2;
      const heat = Math.max(0, 1 - (r - 0.5) / 0.85);
      add(Math.cos(a) * r, gauss() * 0.014 * (0.6 + r), Math.sin(a) * r, heat, 0.7 + rand() * 1.5, 0.35 + heat * 0.75);
    }
    // Lensed light. Gravity bends the far side of the disk into view: a tall
    // arch over the top of the shadow and a smaller one underneath. These
    // always face the viewer, so they are stored as (angle, radius, kind) and
    // marked with react >= 10.
    for (let i = 0; i < 2600; i++) {
      const r = 0.43 + Math.pow(rand(), 2.2) * 0.62;
      const heat = Math.max(0, 1 - (r - 0.43) / 0.5);
      add(rand() * Math.PI * 2, r, 1, heat, 0.7 + rand() * 1.4, 10 + 0.3 + heat * 0.6);
    }
    for (let i = 0; i < 1100; i++) {
      const r = 0.43 + Math.pow(rand(), 2) * 0.26;
      const heat = Math.max(0, 1 - (r - 0.43) / 0.22);
      add(rand() * Math.PI * 2, r, 2, heat, 0.7 + rand() * 1.2, 10 + 0.3 + heat * 0.5);
    }
    // Sparse infalling dust far out
    for (let i = 0; i < 260; i++) {
      const r = 1.3 + rand() * 0.9;
      const a = rand() * Math.PI * 2;
      add(Math.cos(a) * r, gauss() * 0.25, Math.sin(a) * r, rand() * 0.3, 0.5 + rand() * 0.8, 0.2);
    }
    return pack(points, tints, sizes, reacts, rand, 0.13);
  }

  if (style === 'nebula') {
    // Dense glowing heart
    for (let i = 0; i < 1700; i++) {
      const r = Math.abs(gauss()) * 0.62;
      const theta = rand() * Math.PI * 2;
      const phi = Math.acos(2 * rand() - 1);
      add(r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi) * 0.85, r * Math.sin(phi) * Math.sin(theta), 0.55 + rand() * 0.45, 0.8 + rand() * 1.5, 1);
    }
    // Orbit rings, each on its own tilted plane
    const rings: Array<[number, number, number]> = [
      [1.0, 0.25, 0.1],
      [1.22, -0.5, 0.6],
      [0.82, 1.15, -0.3],
    ];
    for (const [radius, tiltX, tiltZ] of rings) {
      for (let i = 0; i < 300; i++) {
        const a = rand() * Math.PI * 2;
        const r = radius + gauss() * 0.02;
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        const y = gauss() * 0.012;
        const y1 = y * Math.cos(tiltX) - z * Math.sin(tiltX);
        const z1 = y * Math.sin(tiltX) + z * Math.cos(tiltX);
        const x2 = x * Math.cos(tiltZ) - y1 * Math.sin(tiltZ);
        const y2 = x * Math.sin(tiltZ) + y1 * Math.cos(tiltZ);
        add(x2, y2, z1, 0.25 + rand() * 0.4, 0.9 + rand() * 1.2, 0.45);
      }
    }
    // Far dust
    for (let i = 0; i < 420; i++) {
      const r = 0.9 + rand() * 1.1;
      const theta = rand() * Math.PI * 2;
      const phi = Math.acos(2 * rand() - 1);
      add(r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta), rand() * 0.5, 0.5 + rand() * 0.9, 0.25);
    }
    return pack(points, tints, sizes, reacts, rand, 0.32);
  }

  if (style === 'galaxy') {
    const arms = 3;
    for (let i = 0; i < 3300; i++) {
      const arm = i % arms;
      const r = Math.pow(rand(), 0.62) * 1.25;
      const angle = (arm / arms) * Math.PI * 2 + r * 4.6 + gauss() * (0.32 - r * 0.12);
      const lift = gauss() * 0.07 * (1.3 - r);
      add(Math.cos(angle) * r, lift, Math.sin(angle) * r, Math.min(1, r / 1.1 + gauss() * 0.15), 0.7 + rand() * 1.5, 0.5 + (1 - r / 1.25) * 0.6);
    }
    // Bright bulge at the centre
    for (let i = 0; i < 380; i++) {
      const r = Math.abs(gauss()) * 0.2;
      const theta = rand() * Math.PI * 2;
      add(Math.cos(theta) * r, gauss() * 0.06, Math.sin(theta) * r, 0, 0.9 + rand() * 1.4, 1);
    }
    return pack(points, tints, sizes, reacts, rand, 0.95);
  }

  // Globe: an even shell of points with a fuzzy atmosphere and three meridians.
  const shell = 1500;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < shell; i++) {
    const y = 1 - (i / (shell - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const theta = golden * i;
    const wobble = 1 + gauss() * 0.015;
    add(Math.cos(theta) * r * wobble, y * wobble, Math.sin(theta) * r * wobble, rand() * 0.6, 0.9 + rand() * 1.1, 0.8);
  }
  for (let ring = 0; ring < 3; ring++) {
    const tiltX = [0.4, -0.7, 1.3][ring];
    for (let i = 0; i < 220; i++) {
      const a = (i / 220) * Math.PI * 2;
      const x = Math.cos(a) * 1.18;
      const z = Math.sin(a) * 1.18;
      add(x, -z * Math.sin(tiltX), z * Math.cos(tiltX), 0.8 + rand() * 0.2, 0.8 + rand() * 0.8, 0.4);
    }
  }
  for (let i = 0; i < 500; i++) {
    const r = Math.abs(gauss()) * 0.55;
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    add(r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta), 0.7 + rand() * 0.3, 0.6 + rand() * 1.0, 1);
  }
  return pack(points, tints, sizes, reacts, rand, 0.3);
}

function pack(points: number[], tints: number[], sizes: number[], reacts: number[], rand: () => number, tilt: number): Cloud {
  const count = tints.length;
  const phase = new Float32Array(count);
  for (let i = 0; i < count; i++) phase[i] = rand() * Math.PI * 2;
  return {
    count,
    pos: Float32Array.from(points),
    tint: Float32Array.from(tints),
    size: Float32Array.from(sizes),
    phase,
    react: Float32Array.from(reacts),
    tilt,
  };
}

const SPIN: Record<CoreState, number> = {
  offline: 0.02,
  standby: 0.07,
  sleeping: 0.05,
  listening: 0.12,
  transcribing: 0.3,
  thinking: 0.55,
  speaking: 0.16,
};
const BRIGHT: Record<CoreState, number> = {
  offline: 0.3,
  standby: 0.7,
  sleeping: 0.6,
  listening: 1,
  transcribing: 0.95,
  thinking: 1,
  speaking: 1,
};

const TINT_STEPS = 12;

export function ParticleCore({ style, state, hearing, getLevel, palette }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const live = useRef({ state, hearing, getLevel, palette });
  live.current = { state, hearing, getLevel, palette };

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const cloud = buildCloud(style);

    let width = 0;
    let height = 0;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      // One backing pixel per CSS pixel: additive particles look the same and
      // cost a quarter as much as on a high-DPI backing store.
      width = Math.round(rect.width);
      height = Math.round(rect.height);
      canvas.width = width;
      canvas.height = height;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const hole = style === 'blackhole';
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const cosTilt = Math.cos(cloud.tilt);
    const sinTilt = Math.sin(cloud.tilt);
    let raf = 0;
    let last = performance.now();
    let angle = 0;
    let level = 0;
    let bright = BRIGHT[live.current.state];
    const from = [...live.current.palette.idle] as number[];
    const to = [...live.current.palette.active] as number[];
    const colours: string[] = new Array(TINT_STEPS);

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < 32 || document.hidden) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (width < 10 || height < 10) return;

      const current = live.current;
      const thinking = current.state === 'thinking' || current.state === 'transcribing';
      const target = current.getLevel();
      level += (target - level) * (target > level ? 0.55 : 0.2);
      bright += (BRIGHT[current.state] - bright) * 0.08;
      angle += dt * SPIN[current.state] * (reduceMotion ? 0.2 : 1) * (1 + level);

      // Ease the two ends of the colour ramp toward the theme (and toward the
      // "thinking" colour while Jarvis is working something out).
      const wantFrom: Rgb = current.palette.idle;
      const wantTo: Rgb = thinking ? current.palette.think : current.palette.active;
      for (let i = 0; i < 3; i++) {
        from[i] += (wantFrom[i] - from[i]) * 0.08;
        to[i] += (wantTo[i] - to[i]) * 0.08;
      }
      for (let s = 0; s < TINT_STEPS; s++) {
        const t = s / (TINT_STEPS - 1);
        const r = from[0] + (to[0] - from[0]) * t;
        const g = from[1] + (to[1] - from[1]) * t;
        const b = from[2] + (to[2] - from[2]) * t;
        colours[s] = `rgb(${r | 0}, ${g | 0}, ${b | 0})`;
      }

      const time = now / 1000;
      const cx = width / 2;
      const cy = height * 0.47;
      const base = Math.min(width * 0.2, height * 0.3);
      const breathe = 1 + Math.sin(time * (thinking ? 6 : 1.1)) * (thinking ? 0.035 : 0.012);
      const radius = base * breathe * (1 + level * 0.1);
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      // How far sound pushes particles outward, and how hard they jitter.
      const push = level * 0.34;
      const shake = level * 0.05 + (current.hearing ? 0.006 : 0);

      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, width, height);

      // Soft glow behind the cloud
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 1.9);
      glow.addColorStop(0, `rgba(${to[0] | 0}, ${to[1] | 0}, ${to[2] | 0}, ${(0.28 + level * 0.3) * bright})`);
      glow.addColorStop(0.35, `rgba(${from[0] | 0}, ${from[1] | 0}, ${from[2] | 0}, ${0.1 * bright})`);
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      // Black hole: a perfectly dark disc with a thin ring of bent light around it.
      const shadow = radius * 0.4;
      if (hole) {
        ctx.fillStyle = '#000';
        ctx.beginPath();
        ctx.arc(cx, cy, shadow, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 1.5 + level * 4;
        ctx.strokeStyle = `rgba(${to[0] | 0}, ${to[1] | 0}, ${to[2] | 0}, ${0.85 * bright})`;
        ctx.shadowColor = `rgb(${to[0] | 0}, ${to[1] | 0}, ${to[2] | 0})`;
        ctx.shadowBlur = 16 + level * 30;
        ctx.beginPath();
        ctx.arc(cx, cy, shadow * (1.03 + level * 0.05), 0, Math.PI * 2);
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Smooth bands of bent light: a tall arch over the shadow and a
        // smaller one beneath it, brightest where they hug the hole.
        ctx.globalCompositeOperation = 'lighter';
        const swell = 1 + level * 0.14;
        for (let k = 0; k < 10; k++) {
          const f = k / 9;
          const r0 = to[0] + (from[0] - to[0]) * Math.min(1, f * 1.6);
          const g0 = to[1] + (from[1] - to[1]) * Math.min(1, f * 1.6);
          const b0 = to[2] + (from[2] - to[2]) * Math.min(1, f * 1.6);
          const shimmer = 0.78 + 0.22 * Math.sin(time * 1.4 + k * 1.9);
          const alpha = (0.9 - f * 0.68) * shimmer * bright;
          const rr = shadow * (1.1 + f * 1.3) * swell;
          ctx.lineWidth = shadow * (0.2 - f * 0.08);
          ctx.strokeStyle = `rgba(${r0 | 0}, ${g0 | 0}, ${b0 | 0}, ${alpha})`;
          ctx.beginPath();
          ctx.ellipse(cx, cy, rr, rr * 0.93, 0, Math.PI, Math.PI * 2);
          ctx.stroke();
          if (k < 6) {
            ctx.strokeStyle = `rgba(${r0 | 0}, ${g0 | 0}, ${b0 | 0}, ${alpha * 0.85})`;
            ctx.beginPath();
            ctx.ellipse(cx, cy, rr * 0.8, rr * 0.66, 0, 0, Math.PI);
            ctx.stroke();
          }
        }
        ctx.globalCompositeOperation = 'source-over';
      }
      const shadowSquared = shadow * shadow;

      ctx.globalCompositeOperation = 'lighter';
      const { pos, tint, size, phase, react, count } = cloud;
      for (let i = 0; i < count; i++) {
        const j = i * 3;
        const wave = Math.sin(phase[i] + time * 9);
        if (react[i] >= 10) {
          // Lensed light: circles the shadow, flattened into the disk on one side.
          const feel = react[i] - 10;
          const upper = pos[j + 2] < 1.5;
          const a = pos[j] + time * (upper ? 0.22 : -0.3);
          const r = pos[j + 1] * (1 + feel * (push * (0.6 + 0.4 * wave) + shake));
          const sy = Math.sin(a) * r;
          // Screen y grows downward: the upper arch keeps its top half, the
          // lower arch its bottom half; the other half hides inside the disk.
          const flat = upper ? (sy < 0 ? 1 : 0.1) : sy > 0 ? 0.78 : 0.08;
          const fx = cx + Math.cos(a) * r * radius;
          const fy = cy + sy * flat * radius;
          ctx.globalAlpha = Math.min(1, (0.3 + tint[i] * 0.55) * (0.75 + 0.25 * Math.sin(phase[i] * 3 + time * 2.2)) * bright);
          ctx.fillStyle = colours[(tint[i] * (TINT_STEPS - 1)) | 0];
          const fs = size[i] * (1 + level * feel * 0.9);
          ctx.fillRect(fx - fs / 2, fy - fs / 2, fs, fs);
          continue;
        }
        const scale = 1 + react[i] * (push * (0.6 + 0.4 * wave) + shake * Math.sin(phase[i] * 7 + time * 31));
        const x = pos[j] * scale;
        const y = pos[j + 1] * scale;
        const z = pos[j + 2] * scale;
        // spin around the vertical axis, then tilt toward the viewer
        const x1 = x * cosA + z * sinA;
        const z1 = -x * sinA + z * cosA;
        const y1 = y * cosTilt - z1 * sinTilt;
        const z2 = y * sinTilt + z1 * cosTilt;
        const perspective = 1 / (1 - z2 * 0.22);
        const px = cx + x1 * radius * perspective;
        const py = cy + y1 * radius * perspective;
        // Matter passing behind the hole is swallowed by its shadow.
        if (hole && z2 < 0 && (px - cx) * (px - cx) + (py - cy) * (py - cy) < shadowSquared) continue;
        const twinkle = 0.75 + 0.25 * Math.sin(phase[i] * 3 + time * 2.2);
        ctx.globalAlpha = Math.min(1, (0.22 + (z2 + 1.4) * 0.3) * twinkle * bright);
        ctx.fillStyle = colours[(tint[i] * (TINT_STEPS - 1)) | 0];
        const s = size[i] * perspective * (1 + level * react[i] * 0.9);
        ctx.fillRect(px - s / 2, py - s / 2, s, s);
      }

      ctx.globalAlpha = 1;
      if (hole) {
        // The near side of the disk: a thin bright band crossing in front.
        for (let k = 0; k < 8; k++) {
          const f = k / 7;
          const rx = shadow * (1.25 + f * 4.6) * (1 + level * 0.08);
          const shimmer = 0.8 + 0.2 * Math.sin(time * 1.1 + k * 2.3);
          ctx.lineWidth = Math.max(1, shadow * (0.085 - f * 0.06));
          ctx.strokeStyle = `rgba(${(to[0] + (from[0] - to[0]) * f) | 0}, ${(to[1] + (from[1] - to[1]) * f) | 0}, ${(to[2] + (from[2] - to[2]) * f) | 0}, ${(0.95 - f * 0.75) * shimmer * bright})`;
          ctx.beginPath();
          ctx.ellipse(cx, cy + shadow * 0.04, rx, rx * 0.05, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        return;
      }
      // White-hot centre
      const heartR = radius * (0.2 + level * 0.3);
      const heart = ctx.createRadialGradient(cx, cy, 0, cx, cy, heartR);
      heart.addColorStop(0, `rgba(255, 255, 255, ${0.55 * bright})`);
      heart.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = heart;
      ctx.beginPath();
      ctx.arc(cx, cy, heartR, 0, Math.PI * 2);
      ctx.fill();
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [style]);

  return <canvas ref={canvasRef} className="jv-orb-canvas" aria-hidden="true" />;
}
