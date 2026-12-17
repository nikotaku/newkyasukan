// 確定シフトの告知バナーを canvas に描く（背景 → 人物 → 手前の飾り → 文字）。
// 背景と手前の飾りはテーマ・大きさごとに一度だけ描いて使い回す（ファーの毛並みが重いため）。
import {
  band, beads, BEADS, setShadowScale, shadowPx, blossomCluster, bokeh, bow, drawBase, gemHeart, glint, glitter, glossyHeart, hex, makeCanvas,
  ornament, outlineHeart, petal, rgba, rng, rose, roundRectPath, satin, snowflake, type Ctx, type Rand,
} from "./deco.ts";
import {
  BANNER_REGIONS, BANNER_SIZES, cellPosition, fitFontSize, placePerson, planEntries,
  type BannerEntry, type BannerSize, type Box,
} from "./layout.ts";
import { DECO_SLOTS, type BannerTheme, type FlowerSlot } from "./themes.ts";

export const FONT_NAME = '"Shippori Mincho B1", "Shippori Mincho", "Noto Serif JP", serif';
export const FONT_SCRIPT = '"Great Vibes", "Playfair Display", cursive';
export const FONT_NUM = '"Playfair Display", "Shippori Mincho B1", serif';

export interface BannerContent { name: string; romaji: string; title: string; tagline: string; entries: BannerEntry[] }

/** 人物：切り抜いた画像（透明の背景）か、切り抜かない写真 */
export interface BannerPhoto { source: HTMLCanvasElement | HTMLImageElement; width: number; height: number; cutout: boolean; bbox: Box | null }

const layerCache = new Map<string, HTMLCanvasElement>();

function flower(ctx: Ctx, theme: BannerTheme, slot: FlowerSlot, r: Rand, index: number) {
  const f = theme.flowers;
  if (f.kind === "rose") rose(ctx, slot.x, slot.y, slot.R, slot.tone === "main" ? f.main : f.accent, r, slot.blur ?? 0);
  else if (f.kind === "blossom") blossomCluster(ctx, slot.x, slot.y, slot.R, slot.tone === "main" ? f.main : f.accent, r, slot.blur ?? 0);
  else glossyHeart(ctx, slot.x, slot.y, slot.R * 0.85, (r() - 0.5) * 40, f.colors[index % f.colors.length]);
}

function drawBackground(ctx: Ctx, theme: BannerTheme, size: BannerSize, detail: number) {
  const { w: W, h: H } = BANNER_SIZES[size];
  const slots = DECO_SLOTS[size].back;
  const r = rng(size === "hp" ? 20270104 : 20270105);
  drawBase(ctx, W, H, r, theme.base, detail);
  bokeh(ctx, W, H, r, theme.bokeh, theme.bokehTint);
  if (theme.extras.includes("confetti")) {
    const colors = theme.flowers.kind === "hearts" ? theme.flowers.colors : ["#ffffff"];
    for (let i = 0; i < (size === "hp" ? 26 : 20); i++) {
      glossyHeart(ctx, r() * W, r() * H, 8 + r() * 16, (r() - 0.5) * 60, colors[i % colors.length]);
    }
  }
  if (theme.satin) for (const s of slots.satins) satin(ctx, s, theme.satin);
  if (theme.beads) for (const b of slots.beads) beads(ctx, b, BEADS[theme.beads]);
  slots.flowers.forEach((slot, i) => flower(ctx, theme, slot, r, i));
  if (theme.gem) for (const [x, y, s, rot] of slots.gems) gemHeart(ctx, x, y, s, rot, r, theme.gem);
  if (theme.extras.includes("ornaments")) {
    for (const [x, y, s] of slots.petals.slice(0, 4)) ornament(ctx, x, y, s * 1.1, ["#d6a640", "#c41f3a", "#e8c45a", "#a01a30"][Math.floor(r() * 4)]);
  } else if (theme.petals) {
    for (const [x, y, s, rot] of slots.petals) petal(ctx, x, y, s, rot, theme.petals);
  }
  if (theme.extras.includes("snow")) {
    for (let i = 0; i < (size === "hp" ? 34 : 26); i++) snowflake(ctx, r() * W, r() * H, 6 + r() * 16, r() * 60, "rgba(255,255,255,.85)");
  }
  glitter(ctx, W, H, r, Math.round(theme.glitter * (size === "hp" ? 1 : 0.75)), theme.glitterColor);
}

function drawFront(ctx: Ctx, theme: BannerTheme, size: BannerSize) {
  const slots = DECO_SLOTS[size];
  const r = rng(size === "hp" ? 777 : 778);
  slots.front.flowers.forEach((slot, i) => flower(ctx, theme, slot, r, i + 3));
  if (theme.gem) for (const [x, y, s, rot] of slots.front.gems) gemHeart(ctx, x, y, s, rot, r, theme.gem);
  if (theme.petals) for (const [x, y, s, rot] of slots.front.petals) petal(ctx, x, y, s, rot, theme.petals);
  for (const [x, y, s] of slots.stars) glint(ctx, x, y, s * 0.9, 0.95);
  for (const [x, y, s, rot] of slots.hearts) outlineHeart(ctx, x, y, s, rot, theme.sparkle.color, theme.sparkle.glow);
  const sr = rng(55);
  const { w: W, h: H } = BANNER_SIZES[size];
  ctx.save();
  for (let i = 0; i < (size === "hp" ? 70 : 55); i++) {
    const x = sr() * W, y = sr() * H, d = 2 + sr() * 4;
    ctx.globalAlpha = 0.5 + sr() * 0.5;
    ctx.shadowColor = "rgba(255,255,255,.9)";
    ctx.shadowBlur = shadowPx(6);
    ctx.fillStyle = theme.sparkle.color;
    ctx.beginPath();
    ctx.arc(x, y, d / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** 背景（奥）・手前の飾りを、出力の大きさ×倍率で一度だけ描いて取っておく */
function layer(kind: "back" | "front", theme: BannerTheme, size: BannerSize, scale: number) {
  const key = `${kind}:${theme.id}:${size}:${scale}`;
  const hit = layerCache.get(key);
  if (hit) return hit;
  const { w, h } = BANNER_SIZES[size];
  const c = makeCanvas(w * scale, h * scale);
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.scale(scale, scale);
    setShadowScale(scale);
    if (kind === "back") drawBackground(ctx, theme, size, Math.min(1, Math.max(0.05, scale * scale)));
    else drawFront(ctx, theme, size);
  }
  if (layerCache.size > 40) layerCache.delete(layerCache.keys().next().value as string);
  layerCache.set(key, c);
  return c;
}

// ---------- 人物 ----------
function drawPerson(ctx: Ctx, size: BannerSize, photo: BannerPhoto, theme: BannerTheme, scale: number) {
  const { w: W, h: H } = BANNER_SIZES[size];
  const region = BANNER_REGIONS[size].person;
  const rx = region.x * W, rw = region.w * W;
  if (photo.cutout && photo.bbox) {
    const p = placePerson(photo.bbox, { w: photo.width, h: photo.height }, { x: rx, w: rw }, { w: W, h: H });
    const dw = photo.width * p.s, dh = photo.height * p.s;
    // 後ろのふんわりした光
    const bx = p.dx + photo.bbox.x * p.s, by = p.dy + photo.bbox.y * p.s, bw = photo.bbox.w * p.s, bh = photo.bbox.h * p.s;
    const halo = ctx.createRadialGradient(bx + bw / 2, by + bh * 0.38, 0, bx + bw / 2, by + bh * 0.38, Math.max(bw, bh) * 0.62);
    halo.addColorStop(0, "rgba(255,255,255,.55)");
    halo.addColorStop(0.5, "rgba(255,240,245,.25)");
    halo.addColorStop(1, "rgba(255,240,245,0)");
    ctx.fillStyle = halo;
    ctx.fillRect(bx - bw * 0.3, by - bh * 0.1, bw * 1.6, bh * 1.2);
    // 影だけを先に描く（画像を画面の外に置いて影だけ戻す。影は拡大縮小の影響を受けないので倍率を掛ける）
    const far = 20000;
    const shadowPass = (color: string, blur: number, offY: number) => {
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = blur * scale;
      ctx.shadowOffsetX = far * scale;
      ctx.shadowOffsetY = offY * scale;
      ctx.drawImage(photo.source, p.dx - far, p.dy, dw, dh);
      ctx.restore();
    };
    shadowPass("rgba(90,15,40,.3)", 28, 12);
    shadowPass("rgba(255,255,255,.9)", 16, 0);
    ctx.drawImage(photo.source, p.dx, p.dy, dw, dh);
    return;
  }
  // 切り抜かない写真：人物の場所いっぱいに置き、右の端（と左の端）を背景へ溶かす
  const ph = H;
  const pw = ph * (photo.width / photo.height);
  const boxW = Math.max(rw + W * 0.06, Math.min(pw, rw * 1.25));
  const off = makeCanvas(boxW * scale, ph * scale);
  const octx = off.getContext("2d");
  if (!octx) return;
  octx.scale(scale, scale);
  const sx = (boxW - pw) / 2;
  octx.drawImage(photo.source, sx, 0, pw, ph);
  const tint = hex(theme.base.colors[1]);
  const wash = octx.createLinearGradient(0, 0, boxW, 0);
  wash.addColorStop(0.55, rgba(tint, 0));
  wash.addColorStop(1, rgba(tint, 0.85));
  octx.fillStyle = wash;
  octx.fillRect(0, 0, boxW, ph);
  octx.globalCompositeOperation = "destination-in";
  const mask = octx.createLinearGradient(0, 0, boxW, 0);
  const startX = Math.max(0, rx);
  mask.addColorStop(0, startX > 4 ? "rgba(0,0,0,0)" : "rgba(0,0,0,1)");
  mask.addColorStop(startX > 4 ? 0.08 : 0, "rgba(0,0,0,1)");
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    mask.addColorStop(0.66 + 0.34 * t, `rgba(0,0,0,${(1 - t * t * (3 - 2 * t)).toFixed(3)})`);
  }
  octx.fillStyle = mask;
  octx.fillRect(0, 0, boxW, ph);
  ctx.drawImage(off, startX, 0, boxW, ph);
}

// ---------- 文字 ----------
interface TextMetrics {
  nameMax: number; nameTop: number; romaji: number; ruleW: number; bandFont: number; bandPadY: number; bandPadX: number; bowPad: number;
  tag: number; bottomPad: number; gap: number; gridGap: number; maxCellH: number; maxCols: number;
}
const TEXT: Record<BannerSize, TextMetrics> = {
  hp: { nameMax: 168, nameTop: 46, romaji: 64, ruleW: 150, bandFont: 52, bandPadY: 22, bandPadX: 58, bowPad: 132, tag: 40, bottomPad: 30, gap: 22, gridGap: 16, maxCellH: 92, maxCols: 3 },
  square: { nameMax: 108, nameTop: 46, romaji: 48, ruleW: 70, bandFont: 38, bandPadY: 16, bandPadX: 30, bowPad: 88, tag: 32, bottomPad: 36, gap: 18, gridGap: 12, maxCellH: 84, maxCols: 2 },
};

function spacedWidth(ctx: Ctx, text: string, spacing: number) {
  const chars = [...text];
  return chars.reduce((sum, ch) => sum + ctx.measureText(ch).width, 0) + spacing * Math.max(0, chars.length - 1);
}

function eachChar(ctx: Ctx, text: string, cx: number, spacing: number, draw: (ch: string, x: number) => void) {
  const chars = [...text];
  let x = cx - spacedWidth(ctx, text, spacing) / 2;
  for (const ch of chars) {
    draw(ch, x);
    x += ctx.measureText(ch).width + spacing;
  }
}

function drawName(ctx: Ctx, theme: BannerTheme, text: string, cx: number, cy: number, size: number, scale: number) {
  const N = theme.text.name;
  ctx.save();
  ctx.font = `800 ${size}px ${FONT_NAME}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const spacing = size * 0.06;
  const fill = Array.isArray(N.fill)
    ? (() => {
        const g = ctx.createLinearGradient(0, cy - size * 0.5, 0, cy + size * 0.5);
        g.addColorStop(0, N.fill[0]);
        g.addColorStop(1, N.fill[1]);
        return g;
      })()
    : N.fill;
  for (const [blur, alpha] of [[size * 0.32, 1], [size * 0.12, 1]] as const) {
    ctx.save();
    ctx.shadowColor = N.glow;
    ctx.shadowBlur = blur * scale;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = fill;
    eachChar(ctx, text, cx, spacing, (ch, x) => ctx.fillText(ch, x, cy));
    ctx.restore();
  }
  ctx.lineJoin = "round";
  ctx.strokeStyle = N.stroke;
  ctx.lineWidth = Math.max(2, size * 0.036);
  eachChar(ctx, text, cx, spacing, (ch, x) => ctx.strokeText(ch, x, cy));
  ctx.fillStyle = fill;
  eachChar(ctx, text, cx, spacing, (ch, x) => ctx.fillText(ch, x, cy));
  ctx.restore();
}

function glowText(ctx: Ctx, text: string, x: number, y: number, fill: string, glow: string, blur: number, scale: number) {
  ctx.save();
  ctx.fillStyle = fill;
  ctx.shadowColor = glow;
  for (const b of [blur, blur * 0.4]) {
    ctx.shadowBlur = b * scale;
    ctx.fillText(text, x, y);
  }
  ctx.shadowColor = "transparent";
  ctx.fillText(text, x, y);
  ctx.restore();
}

function rule(ctx: Ctx, x0: number, x1: number, y: number, color: string, glow: string, scale: number) {
  const c = hex(color.startsWith("#") ? color : "#ffffff");
  const g = ctx.createLinearGradient(x0, 0, x1, 0);
  g.addColorStop(0, rgba(c, 0));
  g.addColorStop(0.3, rgba(c, 1));
  g.addColorStop(0.7, rgba(c, 1));
  g.addColorStop(1, rgba(c, 0));
  ctx.save();
  ctx.shadowColor = glow;
  ctx.shadowBlur = 8 * scale;
  ctx.fillStyle = g;
  ctx.fillRect(x0, y - 1.25, x1 - x0, 2.5);
  ctx.restore();
}

function smallHeart(ctx: Ctx, x: number, y: number, s: number, color: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, s * 0.35);
  ctx.bezierCurveTo(-s * 0.55, -s * 0.05, -s * 0.5, -s * 0.5, -s * 0.22, -s * 0.5);
  ctx.bezierCurveTo(-s * 0.08, -s * 0.5, 0, -s * 0.4, 0, -s * 0.3);
  ctx.bezierCurveTo(0, -s * 0.4, s * 0.08, -s * 0.5, s * 0.22, -s * 0.5);
  ctx.bezierCurveTo(s * 0.5, -s * 0.5, s * 0.55, -s * 0.05, 0, s * 0.35);
  ctx.closePath();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.2, s * 0.09);
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.restore();
}

function drawPill(ctx: Ctx, theme: BannerTheme, box: Box, entry: BannerEntry, withTime: boolean, scale: number) {
  const P = theme.text.pill;
  const { x, y, w, h } = box;
  const rr = h / 2;
  ctx.save();
  ctx.shadowColor = P.glow;
  ctx.shadowBlur = 16 * scale;
  roundRectPath(ctx, x - 2, y - 2, w + 4, h + 4, rr + 2);
  ctx.fillStyle = P.ring;
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.shadowColor = "rgba(90,15,40,.28)";
  ctx.shadowBlur = 12 * scale;
  ctx.shadowOffsetY = 5 * scale;
  roundRectPath(ctx, x, y, w, h, rr);
  ctx.fillStyle = P.border;
  ctx.fill();
  ctx.restore();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, P.top);
  g.addColorStop(0.55, P.mid);
  g.addColorStop(1, P.bottom);
  roundRectPath(ctx, x + 3, y + 3, w - 6, h - 6, rr - 3);
  ctx.fillStyle = g;
  ctx.fill();
  roundRectPath(ctx, x + 7, y + 7, w - 14, h - 14, rr - 7);
  ctx.strokeStyle = P.inner;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // 中身：日付（大）・曜日（小）・時間・ハート。幅に収まるように縮める
  let dateSize = h * 0.64, wdSize = h * 0.34, timeSize = h * 0.43;
  const heart = h * 0.26;
  const measure = () => {
    ctx.font = `italic 700 ${dateSize}px ${FONT_NUM}`;
    const dw = ctx.measureText(entry.date).width;
    ctx.font = `700 ${wdSize}px ${FONT_NAME}`;
    const ww = ctx.measureText(`(${entry.weekday})`).width;
    ctx.font = `600 ${timeSize}px ${FONT_NUM}`;
    const tw = withTime ? ctx.measureText(entry.time).width : 0;
    const gapA = h * 0.04, gapB = withTime ? h * 0.22 : 0, gapC = h * 0.12;
    return { dw, ww, tw, gapA, gapB, gapC, total: dw + gapA + ww + gapB + tw + gapC + heart };
  };
  let m = measure();
  const room = w - h * 0.55;
  if (m.total > room) {
    const k = room / m.total;
    dateSize *= k;
    wdSize *= k;
    timeSize *= k;
    m = measure();
  }
  let cx = x + (w - m.total) / 2;
  const base = y + h * 0.5 + dateSize * 0.34;
  ctx.fillStyle = P.text;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.font = `italic 700 ${dateSize}px ${FONT_NUM}`;
  ctx.fillText(entry.date, cx, base);
  cx += m.dw + m.gapA;
  ctx.font = `700 ${wdSize}px ${FONT_NAME}`;
  ctx.fillText(`(${entry.weekday})`, cx, base - dateSize * 0.04);
  cx += m.ww + m.gapB;
  if (withTime) {
    ctx.font = `600 ${timeSize}px ${FONT_NUM}`;
    ctx.fillText(entry.time, cx, base - dateSize * 0.02);
    cx += m.tw;
  }
  cx += m.gapC;
  smallHeart(ctx, cx + heart / 2, y + h * 0.5 + heart * 0.05, heart, P.accent);
}

function drawText(ctx: Ctx, size: BannerSize, theme: BannerTheme, content: BannerContent, scale: number) {
  const { w: W, h: H } = BANNER_SIZES[size];
  const T = TEXT[size];
  const reg = BANNER_REGIONS[size].text;
  const x0 = reg.x * W, tw = reg.w * W, cx = x0 + tw / 2;
  const r = rng(99);
  let y = T.nameTop;

  // 名前（幅に収まるように小さくする）
  ctx.font = `800 100px ${FONT_NAME}`;
  const nameSize = fitFontSize(spacedWidth(ctx, content.name, 6), tw * 0.94, T.nameMax);
  drawName(ctx, theme, content.name, cx, y + nameSize * 0.5, nameSize, scale);
  y += nameSize * 1.02;

  // ローマ字（両側に線）
  if (content.romaji.trim()) {
    ctx.font = `400 ${T.romaji}px ${FONT_SCRIPT}`;
    let rs = T.romaji;
    const rw0 = ctx.measureText(content.romaji).width;
    if (rw0 > tw * 0.7) rs = (T.romaji * tw * 0.7) / rw0;
    ctx.font = `400 ${rs}px ${FONT_SCRIPT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const rw = ctx.measureText(content.romaji).width;
    const ry = y + rs * 0.5;
    glowText(ctx, content.romaji, cx, ry, theme.text.romaji.fill, theme.text.romaji.glow, 16, scale);
    const ruleW = Math.min(T.ruleW, (tw - rw) / 2 - 24);
    if (ruleW > 20) {
      rule(ctx, cx - rw / 2 - 14 - ruleW, cx - rw / 2 - 14, ry + rs * 0.05, theme.text.romaji.fill, theme.text.romaji.glow, scale);
      rule(ctx, cx + rw / 2 + 14, cx + rw / 2 + 14 + ruleW, ry + rs * 0.05, theme.text.romaji.fill, theme.text.romaji.glow, scale);
    }
    y += rs * 1.02;
  }

  // リボンの帯（タイトル）と蝶結び
  y += T.gap;
  ctx.font = `800 ${T.bandFont}px ${FONT_NAME}`;
  let bandFont = T.bandFont;
  let titleW = spacedWidth(ctx, content.title, bandFont * 0.06);
  const maxTitle = tw - T.bandPadX * 2 - T.bowPad - T.bandFont * 1.6;
  if (titleW > maxTitle) {
    bandFont = (bandFont * maxTitle) / titleW;
    ctx.font = `800 ${bandFont}px ${FONT_NAME}`;
    titleW = spacedWidth(ctx, content.title, bandFont * 0.06);
  }
  const bandH = bandFont + T.bandPadY * 2;
  const bandW = titleW + T.bandPadX * 2 + T.bowPad;
  let bandX = cx - T.bandPadX - titleW / 2;
  const tailOut = bandH * 0.68;
  bandX = Math.min(bandX, x0 + tw - tailOut - bandW);
  bandX = Math.max(bandX, x0 + tailOut);
  const top = band(ctx, { x: bandX, y, w: bandW, h: bandH }, theme.text.band);
  const textCx = bandX + T.bandPadX + titleW / 2;
  const textCy = top((textCx - bandX) / bandW) + bandH / 2 + bandFont * 0.04;
  ctx.save();
  ctx.font = `800 ${bandFont}px ${FONT_NAME}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#fff8f4";
  ctx.shadowColor = "rgba(40,0,12,.6)";
  ctx.shadowBlur = 4 * scale;
  ctx.shadowOffsetY = 2 * scale;
  eachChar(ctx, content.title, textCx, bandFont * 0.06, (ch, x) => ctx.fillText(ch, x, textCy));
  ctx.restore();
  bow(ctx, bandX + bandW - T.bowPad * 0.55, y + bandH * 0.42, bandH * 0.62, r, theme.text.bow);
  y += bandH + T.gap * 1.3;

  // ひとこと（いちばん下）
  const tagY = H - T.bottomPad - T.tag * 0.75;
  const tagline = content.tagline.trim();

  // 出勤の一覧
  const bottomLimit = (tagline ? tagY - T.tag * 0.75 : H - T.bottomPad) - T.gap * 0.6;
  const boxW = tw * 0.98;
  const entries = content.entries;
  if (entries.length > 0) {
    let boxH = Math.max(40, bottomLimit - y);
    const pre = planEntries(entries, { w: boxW, h: boxH }, { gap: T.gridGap, maxCellH: T.maxCellH, maxCols: T.maxCols });
    let { plan } = pre;
    const { sharedTime } = pre;
    const captionH = sharedTime ? Math.min(T.maxCellH * 0.55, plan.cellH * 0.8) : 0;
    if (sharedTime) {
      boxH -= captionH + T.gridGap;
      plan = planEntries(entries, { w: boxW, h: boxH }, { gap: T.gridGap, maxCellH: T.maxCellH, maxCols: T.maxCols }).plan;
    }
    const gridW = plan.cols * plan.cellW + (plan.cols - 1) * T.gridGap;
    const gridH = plan.rows * plan.cellH + (plan.rows - 1) * T.gridGap;
    const totalH = gridH + (sharedTime ? captionH + T.gridGap : 0);
    const gx = cx - gridW / 2;
    const gy = y + Math.max(0, (bottomLimit - y - totalH) / 2);
    entries.forEach((entry, i) => {
      const p = cellPosition(i, plan, T.gridGap);
      drawPill(ctx, theme, { x: gx + p.x, y: gy + p.y, w: plan.cellW, h: plan.cellH }, entry, plan.withTime, scale);
    });
    if (sharedTime) {
      ctx.font = `600 ${captionH * 0.72}px ${FONT_NUM}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      glowText(ctx, `全日 ${sharedTime}`, cx, gy + gridH + T.gridGap + captionH / 2, theme.text.tag.fill, theme.text.tag.glow, 12, scale);
    }
  }

  if (tagline) {
    ctx.font = `700 ${T.tag}px ${FONT_NAME}`;
    let ts = T.tag;
    const w0 = spacedWidth(ctx, tagline, T.tag * 0.08);
    if (w0 > tw * 0.9) {
      ts = (T.tag * tw * 0.9) / w0;
      ctx.font = `700 ${ts}px ${FONT_NAME}`;
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const sw = spacedWidth(ctx, tagline, ts * 0.08);
    ctx.save();
    ctx.fillStyle = theme.text.tag.fill;
    ctx.shadowColor = theme.text.tag.glow;
    for (const b of [14, 5, 0]) {
      ctx.shadowBlur = b * scale;
      if (b === 0) ctx.shadowColor = "transparent";
      eachChar(ctx, tagline, cx, ts * 0.08, (ch, x) => ctx.fillText(ch, x, tagY));
    }
    ctx.restore();
    rule(ctx, cx - sw / 2 - ts * 0.4, cx + sw / 2 + ts * 0.4, tagY + ts * 0.78, theme.text.tag.fill === "#ffffff" ? "#ffffff" : theme.text.tag.fill, theme.text.tag.glow, scale);
  }
}

export interface RenderOptions { scale?: number; withText?: boolean }

/** バナーを1枚描く。scale は見本（一覧）用の縮小。HP 1774×887・スクエア 1080×1080 が scale 1 */
export function renderShiftBanner(
  canvas: HTMLCanvasElement,
  size: BannerSize,
  theme: BannerTheme,
  content: BannerContent | null,
  photo: BannerPhoto | null,
  options: RenderOptions = {},
) {
  const scale = options.scale ?? 1;
  const { w, h } = BANNER_SIZES[size];
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const back = layer("back", theme, size, scale);
  const front = layer("front", theme, size, scale);
  setShadowScale(scale);
  ctx.save();
  ctx.drawImage(back, 0, 0);
  ctx.scale(scale, scale);
  if (photo) drawPerson(ctx, size, photo, theme, scale);
  ctx.restore();
  ctx.drawImage(front, 0, 0);
  if (content && options.withText !== false) {
    ctx.save();
    ctx.scale(scale, scale);
    drawText(ctx, size, theme, content, scale);
    ctx.restore();
  }
  return canvas;
}

/** 見本の一覧用（背景と手前の飾り。人物・文字なし）を取り出す（同じものは使い回す） */
export function backgroundPreview(theme: BannerTheme, size: BannerSize, scale: number) {
  const key = `preview:${theme.id}:${size}:${scale}`;
  const hit = layerCache.get(key);
  if (hit) return hit;
  const back = layer("back", theme, size, scale);
  const c = makeCanvas(back.width, back.height);
  const ctx = c.getContext("2d");
  ctx?.drawImage(back, 0, 0);
  ctx?.drawImage(layer("front", theme, size, scale), 0, 0);
  layerCache.set(key, c);
  return c;
}

