// 告知バナーの画像を端末に保存する（iPhone・Android は共有シート →「画像を保存」、パソコンはダウンロード）
export async function saveImageBlob(blob: Blob, fileName: string) {
  if (typeof navigator.canShare === "function") {
    const file = new File([blob], fileName, { type: blob.type || "image/jpeg" });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: fileName });
        return;
      } catch (error) {
        if ((error as Error).name === "AbortError") return;
      }
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function saveImageUrl(url: string, fileName: string) {
  const res = await fetch(url, { cache: "force-cache" });
  if (!res.ok) throw new Error("画像を読み込めませんでした");
  await saveImageBlob(await res.blob(), fileName);
}

export function canvasToBlob(canvas: HTMLCanvasElement, quality = 0.9) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("画像を作れませんでした"))), "image/jpeg", quality);
  });
}
