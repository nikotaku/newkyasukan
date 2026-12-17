// 写真の加工（背景ぼかし）の計算だけ。canvas を使わないので node のテストでも動く。
// ・人のマスクのふちを写真の輪郭に合わせる（ガイデッドフィルタ）
// ・背景のぼかし（箱ぼかし3回＝ガウスぼかしに近い）

/** 小さいマスク（0〜1）をなめらかに広げる（双一次補間・画素の中心をそろえる） */
export function resizeBilinear(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  const sx = sw / dw;
  const sy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const top = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
      const bottom = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
      out[y * dw + x] = top * (1 - ty) + bottom * ty;
    }
  }
  return out;
}

/**
 * まわり（一辺 2r+1 の四角）の平均。写真の端では、はみ出した所を数えずに平均する（端が暗くならない）。
 * 横・縦の順に1回ずつ通すので、r が大きくても速さは変わらない。
 */
export function boxMean(src: Float32Array, w: number, h: number, r: number, out = new Float32Array(w * h)): Float32Array {
  if (r <= 0) {
    out.set(src);
    return out;
  }
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let count = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) {
      sum += src[row + x];
      count++;
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / count;
      const add = x + r + 1;
      const drop = x - r;
      if (add < w) {
        sum += src[row + add];
        count++;
      }
      if (drop >= 0) {
        sum -= src[row + drop];
        count--;
      }
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let count = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) {
      sum += tmp[y * w + x];
      count++;
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / count;
      const add = y + r + 1;
      const drop = y - r;
      if (add < h) {
        sum += tmp[add * w + x];
        count++;
      }
      if (drop >= 0) {
        sum -= tmp[drop * w + x];
        count--;
      }
    }
  }
  return out;
}

/** ガウスぼかし（σ）に近くなる、3回の箱ぼかしの半径 */
export function boxRadiiForGauss(sigma: number, passes = 3): number[] {
  if (sigma <= 0) return Array(passes).fill(0);
  const ideal = Math.sqrt((12 * sigma * sigma) / passes + 1);
  let lower = Math.floor(ideal);
  if (lower % 2 === 0) lower--;
  const upper = lower + 2;
  const m = Math.round((12 * sigma * sigma - passes * lower * lower - 4 * passes * lower - 3 * passes) / (-4 * lower - 4));
  return Array.from({ length: passes }, (_, i) => ((i < m ? lower : upper) - 1) / 2);
}

/** なめらかなぼかし（ガウスぼかしに近い）。端は数えずに平均するので暗くならない */
export function gaussianish(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  let a = src;
  for (const r of boxRadiiForGauss(sigma)) a = boxMean(a, w, h, Math.max(0, Math.round(r)));
  return a === src ? Float32Array.from(src) : a;
}

/**
 * ガイデッドフィルタ（色の写真を手がかりにする版）。荒いマスク p のふちを、写真の色の境目に合わせる。
 * guide の各色は 0〜1。radius はふちを探す幅（画素）、eps が小さいほど写真の境目に強く合わせる。
 */
export function guidedFilter(
  guide: { r: Float32Array; g: Float32Array; b: Float32Array },
  p: Float32Array,
  w: number,
  h: number,
  radius: number,
  eps: number,
): Float32Array {
  const n = w * h;
  const { r: ir, g: ig, b: ib } = guide;
  const mean = (a: Float32Array) => boxMean(a, w, h, radius);
  const mul = (a: Float32Array, b: Float32Array) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = a[i] * b[i];
    return out;
  };
  const mR = mean(ir);
  const mG = mean(ig);
  const mB = mean(ib);
  const mP = mean(p);
  const mRP = mean(mul(ir, p));
  const mGP = mean(mul(ig, p));
  const mBP = mean(mul(ib, p));
  const mRR = mean(mul(ir, ir));
  const mRG = mean(mul(ir, ig));
  const mRB = mean(mul(ir, ib));
  const mGG = mean(mul(ig, ig));
  const mGB = mean(mul(ig, ib));
  const mBB = mean(mul(ib, ib));

  const aR = new Float32Array(n);
  const aG = new Float32Array(n);
  const aB = new Float32Array(n);
  const bb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const covR = mRP[i] - mR[i] * mP[i];
    const covG = mGP[i] - mG[i] * mP[i];
    const covB = mBP[i] - mB[i] * mP[i];
    // 3×3 の分散（＋eps）の逆行列で、色ごとの傾きを出す
    const s11 = mRR[i] - mR[i] * mR[i] + eps;
    const s12 = mRG[i] - mR[i] * mG[i];
    const s13 = mRB[i] - mR[i] * mB[i];
    const s22 = mGG[i] - mG[i] * mG[i] + eps;
    const s23 = mGB[i] - mG[i] * mB[i];
    const s33 = mBB[i] - mB[i] * mB[i] + eps;
    const c11 = s22 * s33 - s23 * s23;
    const c12 = s13 * s23 - s12 * s33;
    const c13 = s12 * s23 - s13 * s22;
    const c22 = s11 * s33 - s13 * s13;
    const c23 = s12 * s13 - s11 * s23;
    const c33 = s11 * s22 - s12 * s12;
    const det = s11 * c11 + s12 * c12 + s13 * c13;
    const inv = det > 1e-12 ? 1 / det : 0;
    const a1 = (c11 * covR + c12 * covG + c13 * covB) * inv;
    const a2 = (c12 * covR + c22 * covG + c23 * covB) * inv;
    const a3 = (c13 * covR + c23 * covG + c33 * covB) * inv;
    aR[i] = a1;
    aG[i] = a2;
    aB[i] = a3;
    bb[i] = mP[i] - a1 * mR[i] - a2 * mG[i] - a3 * mB[i];
  }
  const maR = mean(aR);
  const maG = mean(aG);
  const maB = mean(aB);
  const mb = mean(bb);
  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = maR[i] * ir[i] + maG[i] * ig[i] + maB[i] * ib[i] + mb[i];
    q[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return q;
}

/** sRGB（0〜255）→ 光の量（0〜1）。ぼかしは光の量で混ぜると、明るい所がにじんで本物のレンズのボケに近くなる */
export const SRGB_TO_LINEAR: Float32Array = (() => {
  const table = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    table[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return table;
})();

/** 光の量（0〜1）→ sRGB（0〜255） */
export function linearToSrgb(v: number): number {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v;
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

/**
 * ポートレート風のぼかしの強さ（ガウスの σ・出来上がりの画素）。強さ1〜100、longEdge は出来上がりの長い辺。
 * 50 で長い辺の約1.1%（2000pxなら22px）、100 で約2.2%。
 */
export function portraitSigma(strength: number, longEdge: number) {
  const s = Math.min(100, Math.max(1, strength)) / 100;
  return longEdge * (0.002 + 0.02 * s);
}

/**
 * ふちの迷っている所（0.04〜0.96）を、近くの「確かに人」の色と「確かに背景」の色のどちらに近いかで決め直す。
 * モデルのマスクは人の形が背景へ数画素〜十数画素はみ出す（ぼやける）ので、写真の色で境目を引き直す。
 * 人と背景の色が似ている所（黒髪と暗い背景など）は決め直さず、元の値のまま。
 */
export function snapToColors(
  guide: { r: Float32Array; g: Float32Array; b: Float32Array },
  mask: Float32Array,
  w: number,
  h: number,
  radius: number,
): Float32Array {
  const n = w * h;
  const { r, g, b } = guide;
  const fg = new Float32Array(n);
  const bg = new Float32Array(n);
  const fr = new Float32Array(n);
  const fgc = new Float32Array(n);
  const fb = new Float32Array(n);
  const br = new Float32Array(n);
  const bgc = new Float32Array(n);
  const bb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const f = mask[i] > 0.92 ? 1 : 0;
    const k = mask[i] < 0.08 ? 1 : 0;
    fg[i] = f;
    bg[i] = k;
    fr[i] = r[i] * f;
    fgc[i] = g[i] * f;
    fb[i] = b[i] * f;
    br[i] = r[i] * k;
    bgc[i] = g[i] * k;
    bb[i] = b[i] * k;
  }
  const mean = (a: Float32Array) => boxMean(a, w, h, radius);
  const mFg = mean(fg);
  const mBg = mean(bg);
  const mFr = mean(fr);
  const mFg2 = mean(fgc);
  const mFb = mean(fb);
  const mBr = mean(br);
  const mBg2 = mean(bgc);
  const mBb = mean(bb);
  const out = Float32Array.from(mask);
  for (let i = 0; i < n; i++) {
    const m = mask[i];
    if (m <= 0.04 || m >= 0.96 || mFg[i] < 0.02 || mBg[i] < 0.02) continue;
    // 近くの人の平均の色 F・背景の平均の色 B
    const Fr = mFr[i] / mFg[i];
    const Fg = mFg2[i] / mFg[i];
    const Fb = mFb[i] / mFg[i];
    const Br = mBr[i] / mBg[i];
    const Bg = mBg2[i] / mBg[i];
    const Bb = mBb[i] / mBg[i];
    const dr = Fr - Br;
    const dg = Fg - Bg;
    const db = Fb - Bb;
    const sep2 = dr * dr + dg * dg + db * db;
    const sep = Math.sqrt(sep2);
    if (sep < 0.08) continue;
    // この画素の色が B→F の線のどこにあるか（0＝背景の色、1＝人の色）
    const t = ((r[i] - Br) * dr + (g[i] - Bg) * dg + (b[i] - Bb) * db) / sep2;
    const alpha = t < 0 ? 0 : t > 1 ? 1 : t;
    // 色がはっきり違うほど色で決める。迷いの真ん中ほど色に任せる
    const trust = Math.min(1, (sep - 0.08) / 0.12) * (1 - (2 * m - 1) * (2 * m - 1));
    const next = m + (alpha - m) * trust;
    // 背景寄り（0.5 未満）の所は減らすだけ（背景の中に人の色に似た点がぽつぽつ残らないように）
    out[i] = m < 0.5 ? Math.min(m, next) : next;
  }
  return out;
}

/** 人の切り抜きモデル（selfie_segmenter）が実際に見ている大きさ */
const MODEL_EDGE = 256;
/** 小さいほど写真の色の境目に強く合わせる（1e-3 だと髪のふちが背景に残り、1e-5 だと服の柄で穴があく） */
const REFINE_EPS = 1e-4;

/**
 * 人の確からしさ（モデルのマスク mw×mh、0〜1）を写真（guide、gw×gh の RGBA）の大きさに広げ、
 * ふちを写真の輪郭（髪・肩・服の線）に合わせて返す（0〜1）。
 * モデルのマスクは 256×256 しかないので、広げただけだとふちがぼやけて背景に食い込む・人が欠ける。
 */
export function refineSubjectMask(
  person: Float32Array,
  mw: number,
  mh: number,
  guide: Uint8ClampedArray,
  gw: number,
  gh: number,
): Float32Array {
  // MediaPipe は見分けた写真と同じ大きさで返す（中身はモデルの 256×256 を広げたもの）
  const coarse = mw === gw && mh === gh ? person : resizeBilinear(person, mw, mh, gw, gh);
  const n = gw * gh;
  const r = new Float32Array(n);
  const g = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    r[i] = guide[i * 4] / 255;
    g[i] = guide[i * 4 + 1] / 255;
    b[i] = guide[i * 4 + 2] / 255;
  }
  // ふちを探す幅は、モデルの2画素ぶん（長い辺 1024 なら 8 画素）
  const radius = Math.max(2, Math.round((Math.max(gw, gh) / MODEL_EDGE) * 2));
  const guideRgb = { r, g, b };
  const smoothed = guidedFilter(guideRgb, coarse, gw, gh, radius, REFINE_EPS);
  // はみ出した所は、近くの人・背景の色で境目を引き直し、最後にもう一度写真の輪郭でならす
  const snapped = snapToColors(guideRgb, smoothed, gw, gh, radius * 3);
  return guidedFilter(guideRgb, snapped, gw, gh, Math.max(1, Math.round(radius / 2)), REFINE_EPS);
}
