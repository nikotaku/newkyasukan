import { r2Storage } from "@/lib/r2Storage";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { ENKA_STORE_ID } from "@/lib/storeSwitch";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAdminStore } from "@/hooks/useAdminStore";
import { Button } from "@/components/ui/button";
import {
  categories,
  editorDb,
  formats,
  generate,
  japanDay,
  metrics,
  newDocument,
  states,
  type EditorDocument,
  type EditorRow,
} from "@/lib/aiEditor";
const field = "block w-full rounded-md border bg-background p-2 text-base";
const improvements = [
  "もっと自然に",
  "もっと短く",
  "もっと具体的に",
  "冒頭を強くする",
  "宣伝感を減らす",
  "自分らしい文章にする",
  "別パターンを作成",
  "誤字・事実確認",
  "画像案を提案",
];
const bucket = r2Storage.from("ai-editor-images");
export default function AiEditor() {
  const { user, loading: authLoading, isAdmin } = useAuth();
  const { storeId, loading } = useAdminStore();
  if (!authLoading && !user)
    return (
      <Navigate replace to="/login?returnTo=%2Fhp%2Fdashboard%3Ftab%3Deditor" />
    );
  if (authLoading || loading) return <p>読み込み中…</p>;
  if (!isAdmin || storeId !== ENKA_STORE_ID)
    return <p>艶華の店舗管理権限が必要です。</p>;
  return <Editor key={storeId} store={storeId} />;
}
function Editor({ store }: { store: string }) {
  const [doc, setDoc] = useState(newDocument);
  const [row, setRow] = useState<EditorRow | null>(null);
  const [busy, setBusy] = useState(false),
    [message, tell] = useState(""),
    [confirm, setConfirm] = useState(false);
  const change = (patch: Partial<EditorDocument>) => {
    setDoc((d) => ({ ...d, ...patch }));
    setConfirm(false);
  };
  const history = useQuery({
    queryKey: ["editor-posts", store],
    queryFn: async () => {
      const q = await editorDb
        .from("ai_editor_posts")
        .select("id,document,revision")
        .eq("store_id", store)
        .order("updated_at", { ascending: false });
      if (q.error) throw q.error;
      return q.data as EditorRow[];
    },
  });
  const imagePreview = useQuery({
    queryKey: ["editor-image", store, doc.image],
    enabled: !!doc.image,
    staleTime: 240000,
    queryFn: async () => {
      const q = await bucket.createSignedUrl(doc.image, 600);
      if (q.error) throw q.error;
      return q.data.signedUrl;
    },
  });
  const day = japanDay();
  const themes = useQuery({
    queryKey: ["editor-themes", store, day],
    enabled: history.isSuccess,
    staleTime: 300000,
    retry: false,
    queryFn: async () => {
      const lookup = () =>
        editorDb
          .from("ai_editor_themes")
          .select("themes")
          .eq("store_id", store)
          .eq("day", day)
          .maybeSingle();
      const saved = await lookup();
      if (saved.error) throw saved.error;
      if (saved.data) return saved.data.themes as string[];
      const ai = await generate(
        store,
        "themes",
        newDocument(),
        "",
        history.data,
      );
      const list = [
        ...new Set(
          ai
            .split("\n")
            .map((v) => v.replace(/^\s*[-*・#\d.、)）]+\s*/, "").trim())
            .filter(Boolean),
        ),
      ].slice(0, 5);
      if (list.length < 3) throw Error("テーマを再取得してください");
      const result = await editorDb
        .from("ai_editor_themes")
        .insert({ store_id: store, day, themes: list });
      if (result.error?.code === "23505") {
        const latest = await lookup();
        if (latest.data) return latest.data.themes as string[];
      }
      if (result.error) throw result.error;
      return list;
    },
  });
  async function run(action: () => Promise<void>) {
    setBusy(true);
    tell("");
    try {
      await action();
    } catch (e) {
      tell(
        e instanceof Error
          ? e.message
          : "処理に失敗しました。再度お試しください。",
      );
    } finally {
      setBusy(false);
    }
  }
  async function save(next: EditorDocument) {
    if (!next.theme.trim()) throw Error("投稿テーマを入力してください");
    const edits =
      next.body &&
      next.body !== next.generated &&
      next.body !== next.edits.at(-1)
        ? [...next.edits, next.body]
        : next.edits;
    const document = { ...next, edits };
    const values = {
      document,
      updated_at: new Date().toISOString(),
      store_id: store,
    };
    const query = row
      ? editorDb
          .from("ai_editor_posts")
          .update({ ...values, revision: row.revision + 1 })
          .eq("id", row.id)
          .eq("revision", row.revision)
      : editorDb.from("ai_editor_posts").insert(values);
    const q = await query.select("id,document,revision").single();
    if (q.error)
      throw Error(
        "保存できませんでした。他の画面で更新した場合は履歴から開き直してください。",
      );
    setRow(q.data);
    setDoc(document);
    await history.refetch();
    return q.data as EditorRow;
  }
  function choose(next: EditorDocument, r: EditorRow | null = null) {
    if (
      JSON.stringify(doc) !== JSON.stringify(row?.document || newDocument()) &&
      !window.confirm("保存していない編集を閉じますか？")
    )
      return false;
    setRow(r);
    setDoc(next);
    setConfirm(false);
    tell("");
    return true;
  }
  async function interview(next: EditorDocument) {
    const question = await generate(store, "interview", next, "", history.data);
    change({ question });
  }
  async function write(instruction = "") {
    const task =
      instruction === "画像案を提案"
        ? "image"
        : instruction === "誤字・事実確認"
          ? "check"
          : instruction
            ? "revise"
            : "draft";
    const result = await generate(store, task, doc, instruction, history.data);
    if (task === "image" || task === "check") {
      tell(result);
      return;
    }
    const edits =
      doc.body && doc.body !== doc.generated && doc.body !== doc.edits.at(-1)
        ? [...doc.edits, doc.body]
        : doc.edits;
    await save({
      ...doc,
      edits,
      body: result,
      generated: result,
      status: "下書き",
    });
  }
  async function upload(file: File) {
    const path = store + "/" + crypto.randomUUID();
    const q = await bucket.upload(path, file, { contentType: file.type });
    if (q.error)
      throw Error("画像を保存できませんでした（JPEG・PNG・WebP、10MB以内）");
    await save({ ...doc, image: path });
  }
  async function saveImage() {
    const q = await bucket.download(doc.image);
    if (q.error) throw q.error;
    const url = URL.createObjectURL(q.data),
      a = document.createElement("a");
    a.href = url;
    a.download = "艶華." + q.data.type.split("/")[1];
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const select = (
    label: string,
    value: string,
    options: string[],
    onChange: (v: string) => void,
  ) => (
    <label>
      {label}
      <select
        className={field}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    </label>
  );
  const parts =
    doc.format === formats[2]
      ? doc.body.split(/\n\s*\n/).filter(Boolean)
      : [doc.body];
  return (
    <fieldset disabled={busy} className="mx-auto max-w-xl space-y-4 pb-24">
      <h2 className="text-xl font-bold">AI EDITOR</h2>
      <section className="space-y-2">
        <h3 className="font-semibold">今日のおすすめ</h3>
        {themes.data?.map((theme) => (
          <button
            key={theme}
            className="block w-full rounded-lg border p-3 text-left"
            onClick={() => {
              const next = { ...newDocument(), theme };
              if (choose(next)) void run(() => interview(next));
            }}
          >
            {theme}
          </button>
        ))}
        {themes.isFetching && <p>テーマを準備中…</p>}
        {(themes.isError || history.isError) && (
          <Button
            onClick={() => {
              void history.refetch();
              void themes.refetch();
            }}
          >
            おすすめを再取得
          </Button>
        )}
      </section>
      <details>
        <summary>下書き・投稿履歴（{history.data?.length ?? 0}）</summary>
        <Button variant="outline" onClick={() => choose(newDocument())}>
          新しく作成
        </Button>
        {history.data?.map((r) => (
          <button
            key={r.id}
            onClick={() => choose(r.document, r)}
            className="block w-full border-b py-2 text-left"
          >
            {r.document.theme}　<small>{r.document.status}</small>
          </button>
        ))}
      </details>
      <label className="block">
        投稿テーマ
        <input
          className={field}
          value={doc.theme}
          onChange={(e) => change({ theme: e.target.value })}
        />
      </label>
      <div className="grid grid-cols-2 gap-2">
        {select("カテゴリ", doc.category, categories, (category) =>
          change({ category }),
        )}
        {select("形式", doc.format, formats, (format) =>
          change({
            format,
            destination: format.startsWith("X")
              ? "X"
              : format === "エステ魂向け告知"
                ? "HP＋エステ魂"
                : "HP",
          }),
        )}
      </div>
      <label className="block">
        投稿の目的
        <input
          className={field}
          value={doc.purpose}
          onChange={(e) => change({ purpose: e.target.value })}
        />
      </label>
      <Button
        variant="outline"
        disabled={!doc.theme}
        onClick={() => run(() => interview(doc))}
      >
        AIに質問してもらう
      </Button>
      <label className="block whitespace-pre-line">
        {doc.question || "伝えたいこと・自身の経験"}
        <textarea
          className={field}
          placeholder="入力、またはiPhoneキーボードのマイクで音声入力"
          value={doc.answer}
          onChange={(e) => change({ answer: e.target.value })}
        />
      </label>
      <Button disabled={!doc.theme} onClick={() => run(() => write())}>
        原稿を作成
      </Button>
      <label className="block">
        原稿
        <textarea
          rows={9}
          className={field}
          value={doc.body}
          onChange={(e) => change({ body: e.target.value })}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        {improvements.map((v) => (
          <Button
            size="sm"
            variant="outline"
            key={v}
            disabled={!doc.body}
            onClick={() => run(() => write(v))}
          >
            {v}
          </Button>
        ))}
      </div>
      <label className="block">
        添付画像
        <input
          className={field}
          type="file"
          disabled={!doc.theme}
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void run(() => upload(f));
          }}
        />
      </label>
      {doc.image && imagePreview.data && (
        <img
          className="max-h-44 rounded"
          src={imagePreview.data}
          alt="選択した添付画像"
        />
      )}
      {doc.image && (
        <Button variant="outline" onClick={() => run(saveImage)}>
          添付画像を保存
        </Button>
      )}
      {select(
        "投稿先",
        doc.destination,
        ["X", "HP", "HP＋エステ魂"],
        (destination) => change({ destination }),
      )}
      {select(
        "状態",
        doc.status,
        states.filter((v) => v !== "投稿済み" || doc.postedAt),
        (status) => change({ status }),
      )}
      <Button
        variant="outline"
        disabled={!doc.theme}
        onClick={() =>
          run(async () => {
            await save(doc);
            tell("保存しました");
          })
        }
      >
        編集内容を保存
      </Button>
      {confirm && (
        <section className="space-y-3 rounded-lg border p-3">
          <h3 className="font-bold">最終確認　{doc.destination}</h3>
          <p className="whitespace-pre-wrap">{doc.body}</p>
          {doc.destination === "X" ? (
            parts.map((p, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <a
                  className="underline"
                  href={
                    "https://twitter.com/intent/tweet?text=" +
                    encodeURIComponent(p)
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  Xの投稿画面へ{parts.length > 1 ? " " + (i + 1) : ""}
                </a>
                <Button
                  variant="outline"
                  onClick={() =>
                    run(async () => {
                      await navigator.clipboard.writeText(p);
                      tell("本文をコピーしました");
                    })
                  }
                >
                  本文コピー
                </Button>
              </div>
            ))
          ) : (
            <a
              className="underline"
              href={"/hp/dashboard?tab=news&editor=" + row?.id}
            >
              ニュース投稿画面で確認
            </a>
          )}
          <Button
            onClick={() =>
              run(async () => {
                if (!window.confirm("選んだ投稿先での掲載を確認しましたか？"))
                  return;
                await save({
                  ...doc,
                  status: "投稿済み",
                  postedAt: doc.postedAt || new Date().toISOString(),
                });
                setConfirm(false);
                tell("投稿履歴に保存しました");
              })
            }
          >
            掲載を確認して投稿済みにする
          </Button>
        </section>
      )}
      {doc.postedAt && (
        <section className="space-y-2">
          <h3 className="font-semibold">投稿結果</h3>
          <p>
            {new Date(doc.postedAt).toLocaleString("ja-JP", {
              timeZone: "Asia/Tokyo",
            })}{" "}
            JST
          </p>
          <label>
            投稿URL
            <input
              className={field}
              type="url"
              value={doc.url}
              onChange={(e) => change({ url: e.target.value })}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            {metrics.map((m) => (
              <label key={m}>
                {m}
                <input
                  className={field}
                  type="number"
                  min="0"
                  placeholder="未取得"
                  value={doc.results[m] ?? ""}
                  onChange={(e) =>
                    change({
                      results: {
                        ...doc.results,
                        [m]:
                          e.target.value === ""
                            ? null
                            : Math.max(0, Math.trunc(Number(e.target.value))),
                      },
                    })
                  }
                />
              </label>
            ))}
          </div>
          <label>
            振り返り
            <textarea
              className={field}
              value={doc.reflection}
              onChange={(e) => change({ reflection: e.target.value })}
            />
          </label>
          <label>
            改善点
            <textarea
              className={field}
              value={doc.improve}
              onChange={(e) => change({ improve: e.target.value })}
            />
          </label>
          <label className="block">
            <input
              type="checkbox"
              checked={doc.success}
              onChange={(e) => change({ success: e.target.checked })}
            />{" "}
            成功した投稿として次回の参考にする
          </label>
          <Button
            onClick={() =>
              run(async () => {
                await save(doc);
                tell("結果を保存しました");
              })
            }
          >
            結果を保存
          </Button>
        </section>
      )}
      <p aria-live="polite" className="whitespace-pre-wrap">
        {busy ? "処理中…" : message}
      </p>
      {!confirm && (
        <div className="fixed inset-x-3 bottom-[max(.5rem,env(safe-area-inset-bottom))] z-10 mx-auto max-w-xl rounded-lg bg-background p-2 shadow md:left-60">
          <Button
            className="w-full"
            disabled={!doc.theme || !doc.body || !!doc.postedAt}
            onClick={() =>
              run(async () => {
                await save({ ...doc, status: "投稿準備完了" });
                setConfirm(true);
              })
            }
          >
            投稿する
          </Button>
        </div>
      )}
    </fieldset>
  );
}
