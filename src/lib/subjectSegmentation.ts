// 写真の人（被写体）を自動で見分けて、背景ぼかし用のマスクを作る。
// MediaPipe の人の切り抜きモデル（selfie_segmenter・約250KB）をブラウザの中だけで動かす（写真は外に送らない）。
// 髪・服まで分ける selfie_multiclass（16MB）も試したが、仕上がりはほぼ同じでスマホの通信が重いのでこちらにした。
// 仕組みのファイル（wasm）とモデルは、初めて使うときに CDN から読む。
// モデルのマスクは 256×256 と荒いので、写真の色の境目に合わせてふちを整える（maskRefine の refineSubjectMask）。

import { refineSubjectMask } from "./maskRefine.ts";

const TASKS_VISION_VERSION = "0.10.35";
const WASM_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`;
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite";

/** 見分けるときの写真の長い辺（大きいと遅いだけで、細かさは変わらない） */
const SEGMENT_EDGE = 1024;

type Segmenter = {
  segment: (image: HTMLCanvasElement) => {
    confidenceMasks?: { width: number; height: number; getAsFloat32Array: () => Float32Array }[];
    close: () => void;
  };
};

let segmenterPromise: Promise<Segmenter> | null = null;

async function loadSegmenter(): Promise<Segmenter> {
  const { FilesetResolver, ImageSegmenter } = await import("@mediapipe/tasks-vision");
  const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
  const create = (delegate: "GPU" | "CPU") =>
    ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "IMAGE",
      outputCategoryMask: false,
      outputConfidenceMasks: true,
    });
  try {
    return (await create("GPU")) as unknown as Segmenter;
  } catch {
    return (await create("CPU")) as unknown as Segmenter;
  }
}

/** 人の確からしさ（0〜1）から、人の部分ほど不透明なマスクの画素を作る */
export function personAlpha(personConfidence: Float32Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(personConfidence.length * 4);
  for (let i = 0; i < personConfidence.length; i++) {
    const person = personConfidence[i];
    // ふちの迷いは少し人側に寄せて、髪の毛先が背景ぼかしに負けないようにする
    const a = Math.min(1, Math.max(0, (person - 0.25) / 0.5));
    out[i * 4 + 3] = Math.round(a * 255);
  }
  return out;
}

/**
 * 写真の人を見分けて、元の写真と同じ大きさのマスク（人＝不透明、背景＝透明）を返す。
 * 加工の回転・切り抜きはマスクにも同じようにかけるので、ここでは元の向きのまま作る。
 */
export async function detectSubjectMask(image: HTMLImageElement | HTMLCanvasElement): Promise<HTMLCanvasElement> {
  segmenterPromise ??= loadSegmenter().catch((error) => {
    segmenterPromise = null;
    throw error;
  });
  const segmenter = await segmenterPromise;

  const iw = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
  const ih = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
  const scale = Math.min(1, SEGMENT_EDGE / Math.max(iw, ih));
  const input = document.createElement("canvas");
  input.width = Math.max(1, Math.round(iw * scale));
  input.height = Math.max(1, Math.round(ih * scale));
  input.getContext("2d")?.drawImage(image, 0, 0, input.width, input.height);

  const result = segmenter.segment(input);
  let person: Float32Array;
  let mw: number;
  let mh: number;
  try {
    const masks = result.confidenceMasks ?? [];
    const background = masks[0];
    if (!background) throw new Error("人を見分けられませんでした");
    // selfie_segmenter はマスク1枚＝人の確からしさ。複数あるモデル（multiclass）は1枚目が背景
    // （結果は close で消えるので写しておく）
    const values = background.getAsFloat32Array();
    person = masks.length === 1 ? Float32Array.from(values) : values.map((v) => 1 - v);
    mw = background.width;
    mh = background.height;
  } finally {
    result.close();
  }

  // モデルのマスク（256×256）を見分けた写真の大きさに広げ、ふちを写真の輪郭に合わせる
  const ictx = input.getContext("2d", { willReadFrequently: true });
  if (!ictx) throw new Error("人を見分けられませんでした");
  const guide = ictx.getImageData(0, 0, input.width, input.height).data;
  const refined = refineSubjectMask(person, mw, mh, guide, input.width, input.height);
  const small = document.createElement("canvas");
  small.width = input.width;
  small.height = input.height;
  const sctx = small.getContext("2d");
  if (!sctx) throw new Error("人を見分けられませんでした");
  sctx.putImageData(new ImageData(personAlpha(refined), input.width, input.height), 0, 0);

  // 元の写真の大きさに広げる（なめらかに広げてふちを自然に）
  const mask = document.createElement("canvas");
  mask.width = iw;
  mask.height = ih;
  const mctx = mask.getContext("2d");
  if (!mctx) throw new Error("人を見分けられませんでした");
  mctx.imageSmoothingEnabled = true;
  mctx.imageSmoothingQuality = "high";
  mctx.drawImage(small, 0, 0, iw, ih);
  return mask;
}

/**
 * 写真の人の確からしさ（0〜1）を、見分けたときの大きさのまま返す（切り抜く位置を決めるだけなら元の大きさは要らない）。
 * セラピストの写真の自動切り抜き（panelPhotoAutoCrop）で使う。
 */
export async function detectPersonConfidence(
  source: HTMLImageElement | HTMLCanvasElement,
  maxEdge = 512,
): Promise<{ person: Float32Array; width: number; height: number }> {
  segmenterPromise ??= loadSegmenter().catch((error) => {
    segmenterPromise = null;
    throw error;
  });
  const segmenter = await segmenterPromise;

  const sw = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
  const sh = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const input = document.createElement("canvas");
  input.width = Math.max(1, Math.round(sw * scale));
  input.height = Math.max(1, Math.round(sh * scale));
  input.getContext("2d")?.drawImage(source, 0, 0, input.width, input.height);

  const result = segmenter.segment(input);
  try {
    const masks = result.confidenceMasks ?? [];
    const first = masks[0];
    if (!first) throw new Error("人を見分けられませんでした");
    const values = first.getAsFloat32Array();
    // 結果は close で消えるので写しておく。複数あるモデル（multiclass）は1枚目が背景
    const person = masks.length === 1 ? Float32Array.from(values) : values.map((v) => 1 - v);
    return { person, width: first.width, height: first.height };
  } finally {
    result.close();
  }
}
