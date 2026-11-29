import { Navigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import script from "../../public/widgets/enka.js?raw";

const modes = {
  today: "本日の出勤",
  availability: "本日の空き状況",
  weekly: "今週のシフト",
  monthly: "月間シフト",
  next: "翌月シフト",
  count: "月間出勤数",
  publish: "AI投稿アシスト",
};
export default function IPhoneWidgets() {
  const [mode, setMode] = useState("today");
  const [preview, setPreview] = useState("");
  const code = script.replace(
    'const defaultMode = "today"',
    'const defaultMode = "' + mode + '"',
  );
  const { user, loading, isAdmin } = useAuth();
  if (loading) return <p>読み込み中…</p>;
  if (!user)
    return (
      <Navigate
        replace
        to="/login?returnTo=%2Fsystem%2Fdashboard%3Ftab%3Dwidgets"
      />
    );
  if (!isAdmin) return <p>店舗管理権限が必要です。</p>;
  async function test() {
    setPreview("取得中…");
    try {
      const jp = new Date(Date.now() + 9 * 3600000);
      if (mode === "next") {
        jp.setUTCDate(1);
        jp.setUTCMonth(jp.getUTCMonth() + 1);
      }
      const path = ["monthly", "next", "count"].includes(mode)
        ? "monthly?month=" + jp.toISOString().slice(0, 7)
        : mode;
      const response = await fetch("/api/widgets/" + path);
      if (!response.ok) throw Error();
      const data = await response.json();
      if (mode === "count") {
        const counts = new Map<string, number>();
        for (const day of data.days)
          for (const s of day.shifts)
            counts.set(s.name, (counts.get(s.name) || 0) + 1);
        setPreview(
          [...counts].map(([n, v]) => n + "　" + v + "日").join("\n") ||
            "公開出勤なし",
        );
      } else
        setPreview(
          data.days
            ?.map(
              (d) =>
                d.date +
                "　" +
                (d.shifts
                  .map((s) => s.name + " " + s.start + "–" + s.end)
                  .join(" ／ ") || "公開出勤なし"),
            )
            .join("\n") ??
            (data.openings
              ?.map((s) => s.name + " " + s.time + "〜")
              .join("\n") ||
              (mode === "publish" ? "AI EDITOR を開く" : "ご案内可能枠なし")),
        );
    } catch {
      setPreview("取得できませんでした。再度テストしてください。");
    }
  }
  return (
    <section className="space-y-4">
      <h2 className="text-xl font-bold">iPhoneウィジェット</h2>
      <select
        className="rounded border bg-background p-2"
        value={mode}
        onChange={(e) => {
          setMode(e.target.value);
          setPreview("");
        }}
      >
        {Object.entries(modes).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <p>
        サイズ　
        {["weekly", "monthly", "next"].includes(mode)
          ? "大"
          : mode === "publish"
            ? "中・大"
            : "中"}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() =>
            navigator.clipboard.writeText(code).then(
              () => toast.success("コピーしました"),
              () => toast.error("コードを取得してコピーしてください"),
            )
          }
        >
          コードをコピー
        </Button>
        <a
          className="rounded border px-3 py-2"
          download={"艶華-" + mode + ".js"}
          href={
            "data:text/javascript;charset=utf-8," + encodeURIComponent(code)
          }
        >
          コードを取得
        </a>
        <Button variant="outline" onClick={test}>
          データ取得テスト・プレビュー
        </Button>
      </div>
      {preview && (
        <pre
          className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3"
          aria-live="polite"
        >
          {preview}
        </pre>
      )}
      <p>
        Scriptable
        の「＋」で新規スクリプトを作り、コピーしたコードを貼り付けて名前を付けます。▶︎
        で表示を確認してください。
      </p>
      <p>
        ホーム画面を長押しし、編集から Scriptable
        ウィジェットを追加します。配置後に長押しして「ウィジェットを編集」を開き、保存したスクリプトを選びます。
      </p>
      <p>
        集中モード専用のページに配置し、iPhoneの「設定」→「集中モード」で対象のホーム画面を選びます。
      </p>
    </section>
  );
}
