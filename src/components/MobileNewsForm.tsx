import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

function Photo({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return <img src={url} alt={file.name} className="size-16 rounded object-cover" />;
}

interface Props {
  title: string;
  body: string;
  onTitle: (value: string) => void;
  onBody: (value: string) => void;
  files: File[];
  onFiles: (files: File[]) => void;
  waiting: boolean;
  onReady: () => void;
  busy: boolean;
  onSubmit: () => void;
}
export function MobileNewsForm(p: Props) {
  return <div className="space-y-4 rounded-lg border bg-card p-4">
    <h2 className="font-bold">HPニュース投稿</h2>
    <label className="block">タイトル<Input value={p.title} disabled={p.busy} onChange={e => p.onTitle(e.target.value)} /></label>
    <label className="block">本文<Textarea rows={8} value={p.body} disabled={p.busy} onChange={e => p.onBody(e.target.value)} /></label>
    <label className="block">画像を添付（任意）
      <input id="enka-news-files" type="file" accept="image/*" multiple disabled={p.busy}
        className="block w-full py-2 text-sm" onChange={e => {
          p.onFiles([...p.files, ...Array.from(e.target.files || [])]);
          e.target.value = "";
          p.onReady();
        }} />
    </label>
    {p.waiting && <p className="text-sm" role="status">艶華フォルダから画像を読み込み中…</p>}
    {p.files.map((file, i) => <div key={i} className="flex items-center gap-2">
      <Photo file={file} /><span className="min-w-0 flex-1 truncate text-sm">{file.name}</span>
      <Button variant="outline" disabled={p.busy} onClick={() => p.onFiles(p.files.filter((_, j) => j !== i))}>外す</Button>
    </div>)}
    <Button disabled={p.busy || p.waiting || !p.title.trim() || !p.body.trim()} onClick={p.onSubmit}>
      {p.busy ? "送信中…" : "HPニュースに公開"}
    </Button>
  </div>;
}
