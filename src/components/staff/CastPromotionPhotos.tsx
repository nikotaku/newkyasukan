import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Download, FolderOpen, ImagePlus, Loader2, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StorageImage } from "@/components/StorageImage";
import { supabase } from "@/integrations/supabase/client";
import { uploadImageWithVariants } from "@/lib/castPhotoUpload";
import { saveBlob } from "@/lib/rateSheet";
import {
  PROMOTION_PHOTO_BUCKET, promotionPhotoCount, promotionPhotoError, promotionPhotoFileName,
  promotionPhotoPath, promotionPhotoStoragePath,
} from "@/lib/castPromotionPhotos";

// 女の子ごとの「宣伝用写真」フォルダ。
//  - 一覧のカードの「📁 宣伝写真（〇枚）」から、編集画面を開かずにそのままフォルダを開ける
//  - 写真は cast-photos の promotion-folder/<cast_id>/ に置き、並びは casts.promotion_photos で持つ
//  - 何枚でも置ける・タップで拡大・保存（ダウンロード）・削除ができる。HPに出す写真とは別（HPは写真タブの「HP表示」）
// 置いた・消したはその場で保存する（セラピスト編集の「保存する」を押さなくてよい）。

type CastPromotionPhotosTarget = {
  castId: string;
  castName: string;
  photos?: string[] | null;
  onSaved?: (next: string[]) => void;
};

/** 一覧のカードに置く「📁 宣伝写真（〇枚）」。押しても編集ダイアログは開かない */
export function CastPromotionPhotosButton({ castId, castName, photos, onSaved, className = "" }: CastPromotionPhotosTarget & { className?: string }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<string[]>(photos ?? []);
  const [previewOpen, setPreviewOpen] = useState(false);

  useEffect(() => {
    setItems(photos ?? []);
  }, [photos]);

  const count = promotionPhotoCount(items);

  return (
    <>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
        onMouseDown={(event) => event.stopPropagation()}
        className={`inline-flex shrink-0 items-center gap-1 rounded-full border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:border-primary hover:text-primary ${className}`}
        title="宣伝用写真のフォルダを開く"
        aria-label={`${castName}の宣伝用写真フォルダを開く（${count}枚）`}
      >
        <FolderOpen size={11} />
        宣伝写真{count > 0 ? `（${count}枚）` : ""}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* ポータルの中のクリックは React の流れでカードの onClick まで届いてしまうので、ここで止める
            （止めないと写真を押すたびに後ろの「セラピスト編集」が開く） */}
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          // 拡大している間は、外を押してもフォルダを閉じない（写真だけ閉じる）
          onPointerDownOutside={(event) => { if (previewOpen) event.preventDefault(); }}
          onInteractOutside={(event) => { if (previewOpen) event.preventDefault(); }}
        >
          <DialogHeader>
            <DialogTitle>📁 {castName} 宣伝用写真</DialogTitle>
            <DialogDescription>
              この子の宣伝用の写真をまとめて置いておくフォルダです。ここに置いた写真はHPには出ません（HPに出す写真は編集画面の「HP表示」）。
            </DialogDescription>
          </DialogHeader>
          <CastPromotionPhotosPanel
            castId={castId}
            castName={castName}
            photos={items}
            onPreviewChange={setPreviewOpen}
            onSaved={(next) => {
              setItems(next);
              onSaved?.(next);
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** フォルダの中身（アップロード・拡大・保存・削除）。編集画面の「写真」タブにも同じものを置く */
export function CastPromotionPhotosPanel({ castId, castName, photos, onSaved, onPreviewChange }: CastPromotionPhotosTarget & { onPreviewChange?: (open: boolean) => void }) {
  const [items, setItems] = useState<string[]>(photos ?? []);
  const [uploading, setUploading] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setItems(photos ?? []);
  }, [photos]);

  useEffect(() => {
    onPreviewChange?.(preview !== null);
  }, [preview, onPreviewChange]);

  // 並び（public URL の配列）を casts.promotion_photos に保存し、画面の状態もそろえる
  const savePhotos = async (next: string[]) => {
    const { data, error } = await supabase
      .from("casts")
      .update({ promotion_photos: next })
      .eq("id", castId)
      .select("promotion_photos")
      .single();
    if (error) throw error;
    const saved = ((data as { promotion_photos?: string[] | null } | null)?.promotion_photos ?? next).filter(Boolean);
    setItems(saved);
    onSaved?.(saved);
    return saved;
  };

  const upload = async (files: File[]) => {
    if (!files.length) return;
    const errors = files.map((file) => promotionPhotoError(file)).filter(Boolean) as string[];
    errors.forEach((message) => toast.error(message));
    const ok = files.filter((file) => !promotionPhotoError(file));
    if (!ok.length) return;

    const uploaded: { url: string; path: string }[] = [];
    for (const [index, file] of ok.entries()) {
      setUploading(`${index + 1}/${ok.length}`);
      const path = promotionPhotoPath(castId, crypto.randomUUID(), file);
      try {
        // 大きい写真は長辺2000pxのJPEGに軽くしてから置く（表示は /api/img が縮めて配る）
        const image = await uploadImageWithVariants(PROMOTION_PHOTO_BUCKET, file, path, { contentType: file.type || undefined });
        uploaded.push({ url: image.publicUrl, path: image.path });
      } catch (error) {
        console.error("promotion photo upload failed", error);
        toast.error(`${file.name}：アップロードできませんでした`);
      }
    }
    setUploading(null);
    if (!uploaded.length) return;

    try {
      await savePhotos([...items, ...uploaded.map((item) => item.url)]);
      toast.success(`宣伝用写真を${uploaded.length}枚追加しました`);
    } catch (error) {
      console.error("promotion photo save failed", error);
      // フォルダに記録できなかった写真は置いたままにしない
      await supabase.storage.from(PROMOTION_PHOTO_BUCKET).remove(uploaded.map((item) => item.path));
      toast.error("写真は置けましたが、フォルダに記録できませんでした。もう一度お試しください");
    }
  };

  const remove = async (url: string) => {
    if (!window.confirm("この写真を宣伝用フォルダから削除しますか？（元に戻せません）")) return;
    setBusy(url);
    try {
      await savePhotos(items.filter((item) => item !== url));
      const path = promotionPhotoStoragePath(url);
      if (path) await supabase.storage.from(PROMOTION_PHOTO_BUCKET).remove([path]);
      if (preview !== null) setPreview(null);
      toast.success("宣伝用写真を削除しました");
    } catch (error) {
      console.error("promotion photo delete failed", error);
      toast.error("削除できませんでした。もう一度お試しください");
    } finally {
      setBusy(null);
    }
  };

  const download = async (url: string, index: number) => {
    setBusy(url);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`保存できませんでした（${response.status}）`);
      await saveBlob(await response.blob(), promotionPhotoFileName(url, castName, index));
    } catch (error) {
      console.error("promotion photo download failed", error);
      toast.error(error instanceof Error ? error.message : "保存できませんでした");
    } finally {
      setBusy(null);
    }
  };

  const pickFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void upload(files);
  };

  const previewUrl = preview !== null ? items[preview] : null;

  return (
    <div className="space-y-3" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
      <div
        onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          void upload(Array.from(event.dataTransfer.files ?? []));
        }}
        className={`rounded-lg border border-dashed p-3 text-center ${dragOver ? "border-primary bg-primary/5" : "border-muted-foreground/30"}`}
      >
        <p className="text-xs text-muted-foreground">
          宣伝に使う写真をここにドラッグするか、ボタンから選んでください（何枚でも）。大きい写真は自動で軽くします。
        </p>
        <input ref={input} type="file" accept="image/*" multiple className="hidden" aria-label="宣伝用写真を選ぶ" onChange={pickFiles} />
        <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => input.current?.click()} disabled={uploading !== null}>
          {uploading ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <ImagePlus size={14} className="mr-1.5" />}
          {uploading ? `アップロード中 ${uploading}` : "写真を追加"}
        </Button>
      </div>

      {items.length === 0 ? (
        <p className="rounded-md border border-dashed py-6 text-center text-xs text-muted-foreground">まだ写真がありません</p>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {items.map((url, index) => (
            <div key={url} className="overflow-hidden rounded-md border bg-muted/30">
              <button
                type="button"
                className="block aspect-square w-full"
                onClick={() => setPreview(index)}
                aria-label={`宣伝写真${index + 1}を拡大`}
              >
                <StorageImage src={url} variant="thumb" alt={`宣伝写真${index + 1}`} loading="lazy" className="h-full w-full object-cover" />
              </button>
              <div className="flex items-center justify-between px-1 py-0.5">
                <span className="pl-0.5 text-[10px] tabular-nums text-muted-foreground">{index + 1}枚目</span>
                <span className="flex">
                  <button
                    type="button"
                    className="rounded p-1 text-primary hover:bg-primary/10 disabled:opacity-50"
                    disabled={busy === url}
                    onClick={() => void download(url, index)}
                    aria-label={`宣伝写真${index + 1}を保存`}
                    title="保存（ダウンロード）"
                  >
                    {busy === url ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                  </button>
                  <button
                    type="button"
                    className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                    disabled={busy === url}
                    onClick={() => void remove(url)}
                    aria-label={`宣伝写真${index + 1}を削除`}
                    title="削除"
                  >
                    <Trash2 size={13} />
                  </button>
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">写真をタップすると大きく見られます（{items.length}枚）。</p>

      {/* 拡大プレビュー（ダイアログの中でも開けるよう、body へ直接出す） */}
      {previewUrl && preview !== null && typeof document !== "undefined" && createPortal(
        <div
          className="fixed inset-0 z-[120] flex flex-col bg-black/90 p-3"
          onClick={(event) => { event.stopPropagation(); setPreview(null); }}
          onPointerDown={(event) => event.stopPropagation()}
          role="dialog"
          aria-label="宣伝写真を拡大"
        >
          <div className="flex items-center justify-between gap-2 text-white">
            <span className="text-xs">{castName}・{preview + 1} / {items.length}</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                className="flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-xs"
                onClick={(event) => { event.stopPropagation(); void download(previewUrl, preview); }}
              >
                <Download size={13} />保存
              </button>
              <button type="button" className="rounded-full bg-white/15 p-1.5" onClick={() => setPreview(null)} aria-label="閉じる">
                <X size={15} />
              </button>
            </div>
          </div>
          <div className="flex flex-1 items-center justify-center gap-2 overflow-hidden" onClick={(event) => event.stopPropagation()}>
            {preview > 0 && (
              <button type="button" className="rounded-full bg-white/15 p-1.5 text-white" onClick={() => setPreview(preview - 1)} aria-label="前の写真">
                <ChevronLeft size={18} />
              </button>
            )}
            <img src={previewUrl} alt={`宣伝写真${preview + 1}`} className="max-h-full max-w-full object-contain" />
            {preview < items.length - 1 && (
              <button type="button" className="rounded-full bg-white/15 p-1.5 text-white" onClick={() => setPreview(preview + 1)} aria-label="次の写真">
                <ChevronRight size={18} />
              </button>
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
