import { Navigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import script from "../../public/widgets/enka.js?raw";

import newsScript from "../../public/widgets/hp-news.js?raw";
import paymentScript from "../../public/widgets/payments.js?raw";
import promotionScript from "../../public/widgets/promotion.js?raw";
import { supabase } from "@/integrations/supabase/client";
import type { PromotionWidgetData } from "@/lib/promotionWidget";

const modes = {
  payments: "支払い日カレンダー",
  promotion: "今日の宣伝投稿",
  news: "HPニュース投稿",
  today: "本日の出勤",
  availability: "本日の空き状況",
  weekly: "今週のシフト",
  monthly: "月間シフト",
  next: "翌月シフト",
  count: "月間出勤数",
  publish: "AI投稿アシスト",
};
export default function IPhoneWidgets() {
  const [mode, setMode] = useState(() => {
    const requested = new URLSearchParams(location.search).get("widget") || "";
    return Object.prototype.hasOwnProperty.call(modes, requested) ? requested : "today";
  });
  const [preview, setPreview] = useState("");
  const [token, setToken] = useState("");
  const [preparing, setPreparing] = useState(false);
  // 支払い日カレンダー・今日の宣伝投稿は店長・オーナー専用のデータなので、専用コード（1年有効・共通）を入れる
  const private_ = mode === "payments" || mode === "promotion";
  const code = mode === "news" ? newsScript : mode === "payments" ? paymentScript.replace("__PAYMENT_TOKEN__", token)
    : mode === "promotion" ? promotionScript.replace("__WIDGET_TOKEN__", token) : script.replace(
    'const defaultMode = "today"',
    'const defaultMode = "' + mode + '"',
  );
  const { user, loading, isAdmin } = useAuth();
  if (loading) return <p>読み込み中…</p>;
  if (!user)
    return (
      <Navigate
        replace
        to={"/login?returnTo=" + encodeURIComponent("/system/dashboard?tab=widgets" + (mode === "news" ? "&widget=news" : ""))}
      />
    );
  if (!isAdmin) return <p>店舗管理権限が必要です。</p>;
  async function prepare() {
    setPreparing(true);
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session) throw Error();
      const response = await fetch("/api/widgets/payment-setup", { method: "POST",
        headers: { Authorization: "Bearer " + data.session.access_token } });
      if (!response.ok) throw Error();
      setToken((await response.json()).token);
    } catch {
      toast.error("専用コードを発行できませんでした。店舗の管理者でログインしてください。");
    } finally {
      setPreparing(false);
    }
  }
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
      const response = await fetch("/api/widgets/" + path, private_ ? { headers: { Authorization: "Bearer " + token } } : {});
      if (!response.ok) throw Error();
      const data = await response.json();
      if (mode === "promotion") {
        const promotion = data as PromotionWidgetData;
        setPreview([
          promotion.today + "　" + promotion.done + "/" + promotion.total + "件 済み",
          ...promotion.items.map((item) =>
            (item.done ? "✓ " : "○ ") + (item.label.includes(item.who) ? "" : item.who + "　") + item.label +
            (item.owner === "therapist" ? "　本人" + (item.participants ? ` ${item.reported}/${item.participants}` : "") : "")),
          ...(promotion.items.length ? [] : ["今日の投稿予定はありません"]),
          ...(promotion.overdue ? [`前日までの未完了 ${promotion.overdue}件`] : []),
        ].join("\n"));
      } else if (mode === "payments") {
        setPreview(data.entries.map((e: {day: number; title: string; label: string; amount: number}) =>
          e.day + "日　" + e.title + "　" + e.label + (e.amount ? "　" + e.amount.toLocaleString() + "円" : "")
        ).join("\n") || "今月の支払い予定はありません");
      } else if (mode === "count") {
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
      {mode === "news" ? <p>画像は「ファイル」→「iCloud Drive」→「Scriptable」→「艶華」に保存してください。フォルダは初回起動時に作成します。既存のフォルダを使う場合は、ScriptableのFile Bookmarksに「艶華」の名前で登録してください。</p> : <p>
        サイズ　
        {["weekly", "monthly", "next"].includes(mode)
          ? "大"
          : ["publish", "payments", "promotion"].includes(mode)
            ? "中・大"
            : "中"}
      </p>}
      <div className="flex flex-wrap gap-2">
        {mode === "availability" && <p className="w-full text-sm">ウィジェットを押すと予約表の新規予約が開きます。セラピストの行を押すと、その人と空いている時間が入った状態で開きます。</p>}
        {mode === "payments" && <p className="w-full text-sm">大サイズは月間カレンダー、中サイズは直近の予定を表示します。専用コードは本人用です。有効期間は1年です。</p>}
        {mode === "promotion" && <p className="w-full text-sm">有効な企画の、投稿日が今日（朝6時切り替え）の投稿タスクを、まだのもの → 済みの順に出します。本人の投稿は対象者の報告数（例：本人 1/2）も出します。行を押すとその企画、ほかの所を押すと企画スケジュールが開きます。専用コードは支払い日カレンダーと共通で、本人用・有効期間は1年です。</p>}
        {private_ && !token ? <Button disabled={preparing} onClick={prepare}>{preparing ? "発行中…" : "専用コードを発行"}</Button> : <>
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
        {mode !== "news" && <Button variant="outline" onClick={test}>
          データ取得テスト・プレビュー
        </Button>}
        </>}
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
