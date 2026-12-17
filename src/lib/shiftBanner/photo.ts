// 告知バナーの写真：端末の中で読み込み・人の切り抜き（MediaPipe、写真は外に送らない）をする。
import { detectSubjectMask } from "../subjectSegmentation.ts";
import { alphaBounds, type Box } from "./layout.ts";
import type { BannerPhoto } from "./render.ts";

/** 長い辺をこの大きさまでにして扱う（バナーの人物は最大でも高さ900px前後なので十分） */
const MAX_EDGE = 1600;

export async function loadPhotoFile(file: File): Promise<HTMLCanvasElement> {
  if (!file.type.startsWith("image/")) throw new Error("写真（画像）を選んでください");
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("写真を読み込めませんでした（HEICの場合は「写真」アプリで共有し直すか、スクリーンショットで試してください）"));
      img.src = url;
    });
    const scale = Math.min(1, MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("写真を読み込めませんでした");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 写真の左右の端で切れている側を少し透かす（ひじ・肩の切り口を見せない） */
function fadeCutEdges(canvas: HTMLCanvasElement, bbox: Box) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width, h = canvas.height;
  const fade = Math.max(8, Math.round(w * 0.045));
  ctx.save();
  ctx.globalCompositeOperation = "destination-in";
  const g = ctx.createLinearGradient(0, 0, w, 0);
  const left = bbox.x <= w * 0.01, right = bbox.x + bbox.w >= w * 0.99;
  g.addColorStop(0, left ? "rgba(0,0,0,0)" : "rgba(0,0,0,1)");
  g.addColorStop(fade / w, "rgba(0,0,0,1)");
  g.addColorStop(1 - fade / w, "rgba(0,0,0,1)");
  g.addColorStop(1, right ? "rgba(0,0,0,0)" : "rgba(0,0,0,1)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

/** 人を切り抜いた画像（背景は透明）と、人の範囲を作る */
export async function cutoutPerson(photo: HTMLCanvasElement): Promise<BannerPhoto> {
  const mask = await detectSubjectMask(photo);
  const out = document.createElement("canvas");
  out.width = photo.width;
  out.height = photo.height;
  const ctx = out.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("切り抜けませんでした");
  ctx.drawImage(photo, 0, 0);
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(mask, 0, 0, out.width, out.height);
  ctx.globalCompositeOperation = "source-over";
  const data = ctx.getImageData(0, 0, out.width, out.height).data;
  const alpha = new Uint8ClampedArray(out.width * out.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
  const bbox = alphaBounds(alpha, out.width, out.height);
  if (!bbox || bbox.w * bbox.h < out.width * out.height * 0.04) throw new Error("人を見分けられませんでした");
  fadeCutEdges(out, bbox);
  return { source: out, width: out.width, height: out.height, cutout: true, bbox };
}

/** 切り抜かずにそのまま使う */
export function plainPhoto(photo: HTMLCanvasElement): BannerPhoto {
  return { source: photo, width: photo.width, height: photo.height, cutout: false, bbox: null };
}

/** canvas → JPEG のデータURL（保存用） */
export function canvasToJpeg(canvas: HTMLCanvasElement, quality = 0.9) {
  return canvas.toDataURL("image/jpeg", quality);
}
