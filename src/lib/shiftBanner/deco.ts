// 確定シフトの告知バナー：背景の飾りを canvas に描く部品（ファー・ぼけ・サテンのリボン・パール・バラ・花・ハート・花びら・雪・リボンの帯と蝶結び）。
// 写真や外部の素材は使わず、全部その場で描く（色はテーマ themes.ts から渡す）。
// Safari は ctx.filter（ぼかし）が使えないので、ぼかしは画素を直接ならす（blurCanvas）。

export type Ctx = CanvasRenderingContext2D;
export type Rand = () => number;
export type RGB = [number, number, number];

const TAU = Math.PI * 2;

// 影のぼかし・ずれは ctx の拡大縮小が効かない（画面の px のまま）。小さく描くときはこの倍率を掛ける
let SK = 1;
export function setShadowScale(k: number) {
  SK = k;
}
export const shadowPx = (v: number) => v * SK;

export const rng = (seed: number): Rand => {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
export const mix = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
export const rgba = (c: RGB, a = 1) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`;

export function makeCanvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

/** 画素をならしてぼかす（色と透明度を一緒にならす・3回の箱ぼかし） */
export function blurCanvas(canvas: HTMLCanvasElement, radius: number) {
  const r = Math.round(radius);
  if (r < 1) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const buf = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a = d[i * 4 + 3] / 255;
    buf[i * 4] = d[i * 4] * a;
    buf[i * 4 + 1] = d[i * 4 + 1] * a;
    buf[i * 4 + 2] = d[i * 4 + 2] * a;
    buf[i * 4 + 3] = d[i * 4 + 3];
  }
  const tmp = new Float32Array(buf.length);
  const pass = (src: Float32Array, dst: Float32Array, horizontal: boolean) => {
    const len = horizontal ? w : h;
    const lines = horizontal ? h : w;
    const win = r * 2 + 1;
    for (let line = 0; line < lines; line++) {
      for (let ch = 0; ch < 4; ch++) {
        let sum = 0;
        const at = (i: number) => {
          const k = Math.min(len - 1, Math.max(0, i));
          return horizontal ? (line * w + k) * 4 + ch : (k * w + line) * 4 + ch;
        };
        for (let i = -r; i <= r; i++) sum += src[at(i)];
        for (let i = 0; i < len; i++) {
          dst[at(i)] = sum / win;
          sum += src[at(i + r + 1)] - src[at(i - r)];
        }
      }
    }
  };
  for (let k = 0; k < 3; k++) {
    pass(buf, tmp, true);
    pass(tmp, buf, false);
  }
  for (let i = 0; i < w * h; i++) {
    const a = buf[i * 4 + 3];
    const inv = a > 0.5 ? 255 / a : 0;
    d[i * 4] = buf[i * 4] * inv;
    d[i * 4 + 1] = buf[i * 4 + 1] * inv;
    d[i * 4 + 2] = buf[i * 4 + 2] * inv;
    d[i * 4 + 3] = a;
  }
  ctx.putImageData(img, 0, 0);
}

// ---------- 地（ファー・ベルベット・グラデーション） ----------
export interface BaseStyle {
  kind: "fur" | "gradient";
  colors: [string, string, string];
  fiberLight?: string; // 毛並みの明るい線
  fiberDark?: string;
  blotchLight?: string;
  blotchDark?: string;
}

export function drawBase(ctx: Ctx, W: number, H: number, r: Rand, base: BaseStyle, detail: number) {
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, base.colors[0]);
  g.addColorStop(0.45, base.colors[1]);
  g.addColorStop(1, base.colors[2]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const light = hex(base.blotchLight ?? "#fff6f8");
  const dark = hex(base.blotchDark ?? "#be7082");
  for (let i = 0; i < 70; i++) {
    const x = r() * W, y = r() * H, rad = 60 + r() * 240, isLight = r() < 0.55;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, rad);
    rg.addColorStop(0, isLight ? rgba(light, 0.36) : rgba(dark, 0.16));
    rg.addColorStop(1, isLight ? rgba(light, 0) : rgba(dark, 0));
    ctx.fillStyle = rg;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  if (base.kind !== "fur") return;
  const fl = hex(base.fiberLight ?? "#fff7f9");
  const fd = hex(base.fiberDark ?? "#ac6476");
  ctx.lineCap = "round";
  const unit = 1; // 座標は出力の大きさ（px）のまま描く（縮小は ctx の拡大縮小で）
  const n = Math.round(((W * H) / (26 * unit * unit)) * detail);
  for (let i = 0; i < n; i++) {
    const x = r() * W, y = r() * H;
    const a = Math.sin((x / unit) * 0.006 + (y / unit) * 0.002) * 1.4 + Math.cos((y / unit) * 0.007 - (x / unit) * 0.001) * 1.1 + (r() - 0.5) * 0.9;
    const len = (4 + r() * 11) * unit;
    const isLight = r() < 0.62;
    ctx.strokeStyle = isLight ? rgba(fl, 0.1 + r() * 0.24) : rgba(fd, 0.05 + r() * 0.1);
    ctx.lineWidth = (0.6 + r() * 1.1) * unit;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + Math.cos(a + 0.7) * len * 0.5, y + Math.sin(a + 0.7) * len * 0.5, x + Math.cos(a) * len, y + Math.sin(a) * len);
    ctx.stroke();
  }
}

export function bokeh(ctx: Ctx, W: number, H: number, r: Rand, n: number, tint = "#ffecf2") {
  const t = hex(tint);
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  const unit = 1; // 座標は出力の大きさ（px）のまま描く（縮小は ctx の拡大縮小で）
  for (let i = 0; i < n; i++) {
    const x = r() * W, y = r() * H, rad = (6 + r() * 34) * unit;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, rad);
    const a = 0.18 + r() * 0.3;
    rg.addColorStop(0, `rgba(255,255,255,${a})`);
    rg.addColorStop(0.6, rgba(t, a * 0.5));
    rg.addColorStop(1, rgba(t, 0));
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

export function glint(ctx: Ctx, x: number, y: number, len: number, a = 1) {
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  const rg = ctx.createRadialGradient(x, y, 0, x, y, len * 0.35);
  rg.addColorStop(0, `rgba(255,255,255,${0.9 * a})`);
  rg.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = rg;
  ctx.beginPath();
  ctx.arc(x, y, len * 0.35, 0, TAU);
  ctx.fill();
  ctx.fillStyle = `rgba(255,255,255,${a})`;
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    ctx.beginPath();
    ctx.moveTo(x - dx * len, y - dy * len);
    ctx.quadraticCurveTo(x + dy * len * 0.06, y + dx * len * 0.06, x + dx * len, y + dy * len);
    ctx.quadraticCurveTo(x - dy * len * 0.06, y - dx * len * 0.06, x - dx * len, y - dy * len);
    ctx.fill();
  }
  ctx.restore();
}

export function glitter(ctx: Ctx, W: number, H: number, r: Rand, n: number, color = "#ffffff") {
  const c = hex(color);
  const unit = 1; // 座標は出力の大きさ（px）のまま描く（縮小は ctx の拡大縮小で）
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (let i = 0; i < n; i++) {
    const x = r() * W, y = r() * H, rad = (0.5 + r() * 1.6) * unit, a = 0.35 + r() * 0.6;
    ctx.fillStyle = rgba(c, a);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.4, rad), 0, TAU);
    ctx.fill();
    if (r() < 0.08) glint(ctx, x, y, (6 + r() * 10) * unit, a);
  }
  ctx.restore();
}

// ---------- サテンのリボン（ねじれ・つや） ----------
type Pt = [number, number];
const bez = (p: Pt[], t: number): Pt => {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * p[0][k] + 3 * u * u * t * p[1][k] + 3 * u * t * t * p[2][k] + t * t * t * p[3][k]) as Pt;
};
const bezD = (p: Pt[], t: number): Pt => {
  const u = 1 - t;
  return [0, 1].map((k) => 3 * u * u * (p[1][k] - p[0][k]) + 6 * u * t * (p[2][k] - p[1][k]) + 3 * t * t * (p[3][k] - p[2][k])) as Pt;
};

export interface SatinSpec { pts: Pt[]; W: number; twist0?: number; twists?: number; sheen?: number; sheenPhase?: number }
export interface SatinColors { dark: string; lite: string; edge?: string; shine?: string }

export function satin(ctx: Ctx, d: SatinSpec, colors: SatinColors) {
  const N = 220;
  const dark = hex(colors.dark), lite = hex(colors.lite), shine = hex(colors.shine ?? "#f0c4cc");
  const P: { x: number; y: number; nx: number; ny: number; hw: number; c: number; t: number }[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, p = bez(d.pts, t), dv = bezD(d.pts, t);
    const L = Math.hypot(dv[0], dv[1]) || 1;
    const ph = (d.twist0 ?? 0) + t * (d.twists ?? 1.4) * Math.PI;
    const c = Math.cos(ph);
    P.push({ x: p[0], y: p[1], nx: -dv[1] / L, ny: dv[0] / L, hw: (d.W / 2) * (0.16 + 0.84 * Math.abs(c)), c, t });
  }
  const at = (q: (typeof P)[number], s: number): Pt => [q.x + q.nx * q.hw * s, q.y + q.ny * q.hw * s];
  ctx.save();
  ctx.shadowColor = "rgba(40,5,15,.36)";
  ctx.shadowBlur = SK * (d.W * 0.35);
  ctx.shadowOffsetY = SK * (d.W * 0.14);
  ctx.beginPath();
  P.forEach((q, i) => (i ? ctx.lineTo(...at(q, 1)) : ctx.moveTo(...at(q, 1))));
  for (let i = N; i >= 0; i--) ctx.lineTo(...at(P[i], -1));
  ctx.closePath();
  ctx.fillStyle = rgba(dark);
  ctx.fill();
  ctx.restore();
  for (let i = 0; i < N; i++) {
    const a = P[i], b = P[i + 1];
    const front = a.c >= 0;
    const sh = 0.5 + 0.5 * Math.sin(a.t * (d.sheen ?? 3) * TAU + (d.sheenPhase ?? 0));
    const k = Math.pow(Math.abs(a.c), 0.6) * (0.35 + 0.65 * sh);
    const base = mix(dark, lite, front ? k : k * 0.55);
    const hi = mix(base, shine, (front ? 0.6 : 0.25) * sh * Math.abs(a.c));
    const edge = mix(base, [8, 2, 4], 0.5);
    const g = ctx.createLinearGradient(...at(a, 1), ...at(a, -1));
    g.addColorStop(0, rgba(edge));
    g.addColorStop(0.3, rgba(base));
    g.addColorStop(0.52, rgba(hi));
    g.addColorStop(0.74, rgba(base));
    g.addColorStop(1, rgba(edge));
    ctx.fillStyle = g;
    ctx.strokeStyle = g;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(...at(a, 1));
    ctx.lineTo(...at(b, 1));
    ctx.lineTo(...at(b, -1));
    ctx.lineTo(...at(a, -1));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.save();
  ctx.strokeStyle = colors.edge ?? "rgba(214,150,162,.38)";
  ctx.lineWidth = Math.max(0.8, d.W * 0.016);
  for (const s of [1, -1]) {
    ctx.beginPath();
    P.forEach((q, i) => (i ? ctx.lineTo(...at(q, s * 0.97)) : ctx.moveTo(...at(q, s * 0.97))));
    ctx.stroke();
  }
  ctx.restore();
}

// ---------- パール（白・金） ----------
export interface BeadColors { stops: [string, string, string, string]; tint: string }
export const BEADS: Record<"pearl" | "gold" | "silver", BeadColors> = {
  pearl: { stops: ["#ffffff", "#fcf5f2", "#dcc9c6", "#a38b8a"], tint: "rgba(255,196,210,.35)" },
  gold: { stops: ["#fffbe8", "#f3d77e", "#c79a32", "#7a5512"], tint: "rgba(255,230,160,.35)" },
  silver: { stops: ["#ffffff", "#eef1f6", "#b9bfcc", "#6f7686"], tint: "rgba(200,220,255,.3)" },
};

export function beads(ctx: Ctx, d: { p0: Pt; p1: Pt; sag: number; r: number }, colors: BeadColors) {
  const { p0, p1, sag, r } = d;
  const c: Pt = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2 + sag];
  const q = (t: number): Pt => [0, 1].map((k) => (1 - t) * (1 - t) * p0[k] + 2 * (1 - t) * t * c[k] + t * t * p1[k]) as Pt;
  const pts: Pt[] = [];
  let prev = p0, acc = 0, need = 0;
  for (let i = 0; i <= 800; i++) {
    const p = q(i / 800);
    acc += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    prev = p;
    if (acc >= need) { pts.push(p); need += r * 2.05; }
  }
  for (const [x, y] of pts) {
    ctx.save();
    ctx.shadowColor = "rgba(90,40,50,.35)";
    ctx.shadowBlur = SK * (r * 0.9);
    ctx.shadowOffsetY = SK * (r * 0.4);
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.08, x, y, r);
    g.addColorStop(0, colors.stops[0]);
    g.addColorStop(0.3, colors.stops[1]);
    g.addColorStop(0.75, colors.stops[2]);
    g.addColorStop(1, colors.stops[3]);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    ctx.restore();
    const g2 = ctx.createRadialGradient(x + r * 0.35, y + r * 0.4, 0, x + r * 0.35, y + r * 0.4, r * 0.7);
    g2.addColorStop(0, colors.tint);
    g2.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g2;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }
}

// ---------- バラ ----------
export interface RosePalette { deep: string; base: string; light: string; rim: string; shadow: string; core: string }

function petalPath(ctx: Ctx, w: number, h: number) {
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-0.65 * w, -0.08 * h, -1.05 * w, -0.62 * h, -0.58 * w, -0.96 * h);
  ctx.bezierCurveTo(-0.28 * w, -1.12 * h, 0.28 * w, -1.12 * h, 0.58 * w, -0.96 * h);
  ctx.bezierCurveTo(1.05 * w, -0.62 * h, 0.65 * w, -0.08 * h, 0, 0);
  ctx.closePath();
}

function roseShape(ctx: Ctx, cx: number, cy: number, R: number, P: RosePalette, r: Rand, tilt: number) {
  const deep = hex(P.deep), base = hex(P.base), light = hex(P.light), rimC = hex(P.rim);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(r() * TAU);
  ctx.scale(1, tilt);
  const rings = [
    { n: 7, h: 1.0, w: 0.8, off: 0 },
    { n: 6, h: 0.86, w: 0.72, off: 0.5 },
    { n: 6, h: 0.71, w: 0.64, off: 0.15 },
    { n: 5, h: 0.56, w: 0.58, off: 0.65 },
    { n: 5, h: 0.43, w: 0.52, off: 0.3 },
  ];
  rings.forEach((ring, idx) => {
    const shade = idx * 0.07;
    for (let k = 0; k < ring.n; k++) {
      const ang = ((k + ring.off) / ring.n) * TAU + (r() - 0.5) * 0.4;
      const h = ring.h * R * (0.92 + r() * 0.16), w = ring.w * R * (0.88 + r() * 0.24);
      const jit = (r() - 0.5) * 0.12;
      ctx.save();
      ctx.rotate(ang);
      ctx.shadowColor = P.shadow;
      ctx.shadowBlur = SK * (R * 0.15);
      ctx.shadowOffsetY = SK * (R * 0.025);
      petalPath(ctx, w, h);
      const g = ctx.createLinearGradient(0, 0, 0, -h);
      g.addColorStop(0, rgba(deep));
      g.addColorStop(0.42, rgba(mix(base, deep, Math.max(0, shade + jit))));
      g.addColorStop(0.84, rgba(mix(light, base, Math.max(0, shade * 1.2 + jit))));
      g.addColorStop(1, rgba(mix(rimC, light, shade)));
      ctx.fillStyle = g;
      ctx.fill();
      ctx.shadowColor = "transparent";
      const rim = () => {
        ctx.beginPath();
        ctx.moveTo(-0.58 * w, -0.96 * h);
        ctx.bezierCurveTo(-0.28 * w, -1.12 * h, 0.28 * w, -1.12 * h, 0.58 * w, -0.96 * h);
      };
      ctx.save();
      ctx.scale(0.93, 0.93);
      rim();
      ctx.strokeStyle = rgba(deep, idx < 2 ? 0.12 : 0.07);
      ctx.lineWidth = Math.max(1, R * 0.03);
      ctx.stroke();
      ctx.restore();
      rim();
      ctx.strokeStyle = rgba(rimC, idx < 2 ? 0.6 : 0.35);
      ctx.lineWidth = Math.max(1, R * 0.018);
      ctx.stroke();
      ctx.restore();
    }
  });
  const cr = R * 0.32;
  const dg = ctx.createRadialGradient(0, 0, 0, 0, 0, cr);
  dg.addColorStop(0, P.core);
  dg.addColorStop(0.55, P.deep);
  dg.addColorStop(1, rgba(mix(base, deep, 0.3)));
  ctx.fillStyle = dg;
  ctx.beginPath();
  ctx.arc(0, 0, cr, 0, TAU);
  ctx.fill();
  for (let j = 0; j < 5; j++) {
    const rr = cr * (1 - j * 0.17), a0 = j * 2.35 + r() * 0.6, span = Math.PI * (1.05 + r() * 0.35);
    const mid = a0 + span / 2, ox = Math.cos(mid) * rr * 0.22, oy = Math.sin(mid) * rr * 0.22;
    ctx.save();
    ctx.shadowColor = P.shadow;
    ctx.shadowBlur = SK * (R * 0.05);
    ctx.beginPath();
    ctx.arc(0, 0, rr, a0, a0 + span);
    ctx.arc(ox, oy, rr * 0.74, a0 + span, a0, true);
    ctx.closePath();
    const cg = ctx.createRadialGradient(0, 0, rr * 0.5, 0, 0, rr);
    cg.addColorStop(0, rgba(mix(base, deep, 0.35 + j * 0.08)));
    cg.addColorStop(1, rgba(mix(light, base, 0.25 + j * 0.1)));
    ctx.fillStyle = cg;
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    ctx.arc(0, 0, rr, a0 + 0.12, a0 + span - 0.12);
    ctx.strokeStyle = rgba(rimC, 0.5);
    ctx.lineWidth = Math.max(1, R * 0.014);
    ctx.stroke();
  }
  ctx.fillStyle = P.core;
  ctx.beginPath();
  ctx.arc(0, 0, cr * 0.13, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** 花（バラ・桜・梅）を別の canvas に描いて、ぼかしてから置く（奥のものはぼかして奥行きを出す） */
function placeOffscreen(ctx: Ctx, x: number, y: number, R: number, blur: number, draw: (c: Ctx, cx: number, cy: number) => void) {
  // 小さく描く（見本の一覧など）ときは、別の canvas も同じだけ小さくして重くしない
  const k = Math.max(0.05, Math.abs(ctx.getTransform().a));
  const pad = R * 1.4 + blur * 3;
  const off = makeCanvas(pad * 2 * k, pad * 2 * k);
  const octx = off.getContext("2d");
  if (!octx) return;
  octx.scale(k, k);
  draw(octx, pad, pad);
  blurCanvas(off, blur * k);
  ctx.drawImage(off, x - pad, y - pad, pad * 2, pad * 2);
}

export function rose(ctx: Ctx, x: number, y: number, R: number, pal: RosePalette, r: Rand, blur: number) {
  const tilt = 0.78 + r() * 0.2;
  placeOffscreen(ctx, x, y, R, Math.max(blur, R > 40 ? 0.6 : 0), (c, cx, cy) => roseShape(c, cx, cy, R, pal, r, tilt));
}

// ---------- 桜・梅（5枚の花びら） ----------
export interface BlossomPalette { petal: string; edge: string; center: string; stamen: string; notch: boolean }

function blossomShape(ctx: Ctx, cx: number, cy: number, R: number, P: BlossomPalette, r: Rand) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(r() * TAU);
  ctx.scale(1, 0.85 + r() * 0.15);
  for (let k = 0; k < 5; k++) {
    ctx.save();
    ctx.rotate((k / 5) * TAU);
    ctx.shadowColor = "rgba(150,60,90,.28)";
    ctx.shadowBlur = SK * (R * 0.12);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(-R * 0.55, -R * 0.2, -R * 0.6, -R * 0.85, -R * 0.18, -R * 1.0);
    if (P.notch) ctx.lineTo(0, -R * 0.86);
    ctx.lineTo(R * 0.18, -R * 1.0);
    ctx.bezierCurveTo(R * 0.6, -R * 0.85, R * 0.55, -R * 0.2, 0, 0);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, 0, 0, -R);
    g.addColorStop(0, P.center);
    g.addColorStop(0.35, P.petal);
    g.addColorStop(1, P.edge);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.restore();
  }
  ctx.strokeStyle = P.stamen;
  ctx.fillStyle = P.stamen;
  ctx.lineWidth = Math.max(0.8, R * 0.03);
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * TAU + r() * 0.2, l = R * (0.3 + r() * 0.15);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * l, Math.sin(a) * l);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(Math.cos(a) * l, Math.sin(a) * l, Math.max(1, R * 0.045), 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** 花の房（大きい1つ＋まわりに小さい花を2〜4つ） */
export function blossomCluster(ctx: Ctx, x: number, y: number, R: number, pal: BlossomPalette, r: Rand, blur: number) {
  const items: [number, number, number][] = [[0, 0, R * 0.55]];
  const n = 2 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const a = r() * TAU, d = R * (0.45 + r() * 0.3);
    items.push([Math.cos(a) * d, Math.sin(a) * d, R * (0.3 + r() * 0.15)]);
  }
  placeOffscreen(ctx, x, y, R * 1.2, blur, (c, cx, cy) => {
    for (const [dx, dy, s] of items.slice().reverse()) blossomShape(c, cx + dx, cy + dy, s, pal, r);
  });
}

// ---------- ハート（クリスタル・金・つやのある色） ----------
const heartPt = (t: number, s: number): Pt => {
  const x = 16 * Math.pow(Math.sin(t), 3);
  const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
  return [(x * s) / 16, (y * s) / 16 - s * 0.15];
};

export function heartPath(ctx: Ctx, s: number) {
  ctx.beginPath();
  for (let i = 0; i <= 120; i++) {
    const p = heartPt((i / 120) * TAU, s);
    if (i) ctx.lineTo(p[0], p[1]);
    else ctx.moveTo(p[0], p[1]);
  }
  ctx.closePath();
}

export type GemStyle = "crystal" | "gold" | "ruby";

export function gemHeart(ctx: Ctx, x: number, y: number, s: number, rot: number, r: Rand, style: GemStyle = "crystal") {
  const rim = style === "gold" ? ["#fff6d8", "#b8862a", "#fff1c0", "#8a6316", "#f1d488"] : ["#ffffff", "#a9aab8", "#f6f6fa", "#8e8fa0", "#e8e8ef"];
  const body = style === "crystal" ? ["#ffffff", "#e9e7f1", "#c4c7d6", "#f6f2f7"] : style === "gold" ? ["#fff8de", "#f4d77f", "#c99a34", "#fbe7a6"] : ["#ffd0da", "#e0405e", "#8e0d2a", "#f27b92"];
  const fills = style === "crystal"
    ? ["rgba(255,255,255,.8)", "rgba(196,200,218,.6)", "rgba(244,222,234,.55)", "rgba(150,158,182,.5)", "rgba(255,255,255,.35)", "rgba(226,230,242,.7)"]
    : style === "gold"
      ? ["rgba(255,250,220,.7)", "rgba(214,170,70,.55)", "rgba(250,225,140,.6)", "rgba(150,110,30,.45)", "rgba(255,255,255,.3)"]
      : ["rgba(255,190,205,.55)", "rgba(180,20,55,.5)", "rgba(240,90,120,.55)", "rgba(110,5,30,.45)", "rgba(255,255,255,.3)"];
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.save();
  ctx.shadowColor = "rgba(100,25,50,.42)";
  ctx.shadowBlur = SK * (s * 0.55);
  ctx.shadowOffsetY = SK * (s * 0.18);
  heartPath(ctx, s * 1.12);
  const mg = ctx.createLinearGradient(-s, -s, s, s);
  rim.forEach((c, i) => mg.addColorStop(i / (rim.length - 1), c));
  ctx.fillStyle = mg;
  ctx.fill();
  ctx.restore();
  ctx.save();
  heartPath(ctx, s);
  ctx.clip();
  const bg = ctx.createLinearGradient(-s, -s, s, s);
  body.forEach((c, i) => bg.addColorStop([0, 0.4, 0.7, 1][i], c));
  ctx.fillStyle = bg;
  ctx.fillRect(-2 * s, -2 * s, 4 * s, 4 * s);
  const K = 16;
  const outer = [...Array(K + 1)].map((_, k) => heartPt((k / K) * TAU, s * 1.02));
  const inner = [...Array(K + 1)].map((_, k) => heartPt((k / K) * TAU + TAU / (2 * K), s * 0.55));
  const c0: Pt = [0, -s * 0.05];
  const tri = (a: Pt, b: Pt, c: Pt) => {
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.lineTo(...c);
    ctx.closePath();
    ctx.fillStyle = fills[Math.floor(r() * fills.length)];
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.6)";
    ctx.lineWidth = Math.max(0.5, s * 0.02);
    ctx.stroke();
  };
  for (let k = 0; k < K; k++) {
    tri(outer[k], outer[k + 1], inner[k]);
    tri(inner[k], inner[k + 1], outer[k + 1]);
    tri(inner[k], inner[k + 1], c0);
  }
  const sh = ctx.createRadialGradient(-s * 0.35, -s * 0.45, 0, -s * 0.35, -s * 0.45, s * 0.6);
  sh.addColorStop(0, "rgba(255,255,255,.85)");
  sh.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = sh;
  ctx.fillRect(-2 * s, -2 * s, 4 * s, 4 * s);
  ctx.restore();
  heartPath(ctx, s);
  ctx.strokeStyle = "rgba(255,255,255,.95)";
  ctx.lineWidth = Math.max(0.8, s * 0.035);
  ctx.stroke();
  glint(ctx, -s * 0.42, -s * 0.5, s * 0.8);
  glint(ctx, s * 0.5, s * 0.15, s * 0.45, 0.8);
  ctx.restore();
}

/** つやのある色のハート（ポップ） */
export function glossyHeart(ctx: Ctx, x: number, y: number, s: number, rot: number, color: string) {
  const c = hex(color);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.shadowColor = "rgba(150,30,70,.35)";
  ctx.shadowBlur = SK * (s * 0.4);
  ctx.shadowOffsetY = SK * (s * 0.12);
  heartPath(ctx, s);
  const g = ctx.createRadialGradient(-s * 0.3, -s * 0.4, s * 0.1, 0, 0, s * 1.3);
  g.addColorStop(0, rgba(mix(c, [255, 255, 255], 0.55)));
  g.addColorStop(0.5, rgba(c));
  g.addColorStop(1, rgba(mix(c, [60, 0, 20], 0.35)));
  ctx.fillStyle = g;
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.strokeStyle = "rgba(255,255,255,.9)";
  ctx.lineWidth = Math.max(1, s * 0.06);
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(-s * 0.4, -s * 0.45, s * 0.22, s * 0.12, -0.6, 0, TAU);
  ctx.fillStyle = "rgba(255,255,255,.7)";
  ctx.fill();
  ctx.restore();
}

/** 線だけのハート */
export function outlineHeart(ctx: Ctx, x: number, y: number, s: number, rot: number, color = "#ffffff", glow = "rgba(255,120,160,.8)") {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.shadowColor = glow;
  ctx.shadowBlur = SK * (s * 0.25);
  heartPath(ctx, s * 0.5);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, s * 0.05);
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.restore();
}

// ---------- 花びら ----------
export function petal(ctx: Ctx, x: number, y: number, s: number, rot: number, pal: RosePalette) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.shadowColor = "rgba(60,0,12,.3)";
  ctx.shadowBlur = SK * (s * 0.45);
  ctx.shadowOffsetY = SK * (s * 0.18);
  ctx.beginPath();
  ctx.moveTo(0, s * 0.9);
  ctx.bezierCurveTo(-s * 0.95, s * 0.5, -s * 0.9, -s * 0.72, -s * 0.18, -s * 0.86);
  ctx.quadraticCurveTo(0, -s * 0.66, s * 0.18, -s * 0.86);
  ctx.bezierCurveTo(s * 0.9, -s * 0.72, s * 0.95, s * 0.5, 0, s * 0.9);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, s * 0.9, 0, -s * 0.86);
  g.addColorStop(0, pal.deep);
  g.addColorStop(0.5, pal.base);
  g.addColorStop(1, pal.light);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.strokeStyle = pal.rim;
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

// ---------- 雪の結晶 ----------
export function snowflake(ctx: Ctx, x: number, y: number, s: number, rot: number, color = "#ffffff") {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.strokeStyle = color;
  ctx.shadowColor = "rgba(160,200,255,.9)";
  ctx.shadowBlur = SK * (s * 0.2);
  ctx.lineCap = "round";
  ctx.lineWidth = Math.max(1, s * 0.07);
  for (let k = 0; k < 6; k++) {
    ctx.save();
    ctx.rotate((k / 6) * TAU);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -s);
    for (const t of [0.45, 0.72]) {
      ctx.moveTo(0, -s * t);
      ctx.lineTo(-s * 0.22, -s * (t + 0.18));
      ctx.moveTo(0, -s * t);
      ctx.lineTo(s * 0.22, -s * (t + 0.18));
    }
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

/** 金の玉の飾り（オーナメント） */
export function ornament(ctx: Ctx, x: number, y: number, s: number, color: string) {
  const c = hex(color);
  ctx.save();
  ctx.shadowColor = "rgba(60,10,20,.4)";
  ctx.shadowBlur = SK * (s * 0.5);
  ctx.shadowOffsetY = SK * (s * 0.2);
  const g = ctx.createRadialGradient(x - s * 0.35, y - s * 0.4, s * 0.05, x, y, s);
  g.addColorStop(0, "#ffffff");
  g.addColorStop(0.25, rgba(mix(c, [255, 255, 255], 0.45)));
  g.addColorStop(0.7, rgba(c));
  g.addColorStop(1, rgba(mix(c, [30, 10, 0], 0.5)));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, s, 0, TAU);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = "#c9a04a";
  ctx.fillRect(x - s * 0.22, y - s * 1.12, s * 0.44, s * 0.2);
}

// ---------- リボンの帯（タイトルの後ろ）と蝶結び ----------
export interface BandColors { top: string; mid: string; low: string; bottom: string; tail: [string, string, string]; fold: string; line: string; shine: string }

function bandTop(y: number, amp: number) {
  return (u: number) => y + amp * Math.sin(u * Math.PI * 1.1 + 0.4);
}

function bandPath(ctx: Ctx, x: number, y: number, w: number, h: number, amp: number) {
  const top = bandTop(y, amp);
  ctx.beginPath();
  for (let i = 0; i <= 60; i++) {
    const u = i / 60;
    if (i) ctx.lineTo(x + u * w, top(u));
    else ctx.moveTo(x, top(0));
  }
  for (let i = 60; i >= 0; i--) {
    const u = i / 60;
    ctx.lineTo(x + u * w, top(u) + h);
  }
  ctx.closePath();
}

function tail(ctx: Ctx, x: number, y: number, w: number, h: number, dir: -1 | 1, C: BandColors) {
  ctx.save();
  ctx.shadowColor = "rgba(60,5,20,.4)";
  ctx.shadowBlur = SK * (h * 0.25);
  ctx.shadowOffsetY = SK * (h * 0.1);
  const outer = dir < 0 ? x : x + w, innerX = dir < 0 ? x + w : x;
  ctx.beginPath();
  ctx.moveTo(innerX, y);
  ctx.lineTo(outer, y);
  ctx.lineTo(outer - dir * h * 0.32, y + h / 2);
  ctx.lineTo(outer, y + h);
  ctx.lineTo(innerX, y + h);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, C.tail[0]);
  g.addColorStop(0.5, C.tail[1]);
  g.addColorStop(1, C.tail[2]);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.moveTo(innerX, y);
  ctx.lineTo(innerX - dir * h * 0.3, y + h * 0.18);
  ctx.lineTo(innerX - dir * h * 0.3, y + h);
  ctx.lineTo(innerX, y + h);
  ctx.closePath();
  ctx.fillStyle = C.fold;
  ctx.fill();
}

export function band(ctx: Ctx, rc: { x: number; y: number; w: number; h: number }, C: BandColors) {
  const { x, y, w, h } = rc;
  const amp = h * 0.1;
  const tw = h * 0.95;
  tail(ctx, x - tw * 0.72, y + h * 0.3, tw, h * 0.86, -1, C);
  tail(ctx, x + w - tw * 0.28, y + h * 0.3, tw, h * 0.86, 1, C);
  ctx.save();
  ctx.shadowColor = "rgba(80,8,30,.45)";
  ctx.shadowBlur = SK * (h * 0.25);
  ctx.shadowOffsetY = SK * (h * 0.08);
  bandPath(ctx, x, y, w, h, amp);
  const g = ctx.createLinearGradient(0, y - amp, 0, y + h + amp);
  g.addColorStop(0, C.top);
  g.addColorStop(0.35, C.mid);
  g.addColorStop(0.75, C.low);
  g.addColorStop(1, C.bottom);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.restore();
  ctx.save();
  bandPath(ctx, x, y, w, h, amp);
  ctx.clip();
  const s = ctx.createLinearGradient(x, 0, x + w, 0);
  for (let i = 0; i <= 8; i++) s.addColorStop(i / 8, i % 2 ? "rgba(255,255,255,0)" : C.shine);
  ctx.fillStyle = s;
  ctx.fillRect(x, y - h, w, h * 3);
  const hl = ctx.createLinearGradient(0, y, 0, y + h * 0.45);
  hl.addColorStop(0, "rgba(255,230,236,.26)");
  hl.addColorStop(1, "rgba(255,230,236,0)");
  ctx.fillStyle = hl;
  ctx.fillRect(x, y - amp, w, h * 0.5 + amp);
  const top = bandTop(y, amp);
  ctx.strokeStyle = C.line;
  ctx.lineWidth = Math.max(1.2, h * 0.012);
  for (const off of [h * 0.07, h * 0.93]) {
    ctx.beginPath();
    for (let i = 0; i <= 60; i++) {
      const u = i / 60;
      if (i) ctx.lineTo(x + u * w, top(u) + off);
      else ctx.moveTo(x, top(0) + off);
    }
    ctx.stroke();
  }
  ctx.restore();
  return top;
}

export interface BowColors { light: string; mid: string; dark: string; shine: string; gem: GemStyle }

export function bow(ctx: Ctx, cx: number, cy: number, s: number, r: Rand, C: BowColors) {
  const lg = (x0: number, y0: number, x1: number, y1: number) => {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, C.light);
    g.addColorStop(0.45, C.mid);
    g.addColorStop(1, C.dark);
    return g;
  };
  ctx.save();
  ctx.shadowColor = "rgba(70,5,22,.45)";
  ctx.shadowBlur = SK * (s * 0.25);
  ctx.shadowOffsetY = SK * (s * 0.1);
  for (const dir of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(cx - dir * s * 0.08, cy);
    ctx.quadraticCurveTo(cx + dir * s * 0.2, cy + s * 0.6, cx + dir * s * 0.32, cy + s * 1.05);
    ctx.lineTo(cx + dir * s * 0.52, cy + s * 0.92);
    ctx.lineTo(cx + dir * s * 0.62, cy + s * 1.12);
    ctx.quadraticCurveTo(cx + dir * s * 0.5, cy + s * 0.5, cx + dir * s * 0.12, cy);
    ctx.closePath();
    ctx.fillStyle = lg(cx, cy, cx + dir * s * 0.6, cy + s);
    ctx.fill();
  }
  for (const dir of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.bezierCurveTo(cx + dir * s * 0.35, cy - s * 0.72, cx + dir * s * 1.15, cy - s * 0.62, cx + dir * s * 1.02, cy - s * 0.02);
    ctx.bezierCurveTo(cx + dir * s * 0.95, cy + s * 0.38, cx + dir * s * 0.45, cy + s * 0.3, cx, cy);
    ctx.closePath();
    ctx.fillStyle = lg(cx + dir * s, cy - s * 0.5, cx, cy + s * 0.2);
    ctx.fill();
  }
  ctx.restore();
  for (const dir of [-1, 1]) {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx + dir * s * 0.5, cy - s * 0.08, s * 0.32, s * 0.14, dir * -0.25, 0, TAU);
    const ig = ctx.createRadialGradient(cx + dir * s * 0.5, cy - s * 0.08, 0, cx + dir * s * 0.5, cy - s * 0.08, s * 0.34);
    ig.addColorStop(0, "rgba(40,0,10,.5)");
    ig.addColorStop(1, "rgba(40,0,10,0)");
    ctx.fillStyle = ig;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx + dir * s * 0.18, cy - s * 0.3);
    ctx.bezierCurveTo(cx + dir * s * 0.45, cy - s * 0.58, cx + dir * s * 0.9, cy - s * 0.52, cx + dir * s * 0.96, cy - s * 0.18);
    ctx.strokeStyle = C.shine;
    ctx.lineWidth = s * 0.04;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
  }
  ctx.save();
  ctx.shadowColor = "rgba(60,0,18,.5)";
  ctx.shadowBlur = SK * (s * 0.12);
  const kw = s * 0.34, kh = s * 0.4;
  roundRectPath(ctx, cx - kw / 2, cy - kh / 2 - s * 0.05, kw, kh, kw * 0.35);
  ctx.fillStyle = lg(cx - kw / 2, cy - kh / 2, cx + kw / 2, cy + kh / 2);
  ctx.fill();
  ctx.restore();
  gemHeart(ctx, cx, cy - s * 0.03, s * 0.2, 0, r, C.gem);
}

export function roundRectPath(ctx: Ctx, x: number, y: number, w: number, h: number, radius: number) {
  const rr = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}
