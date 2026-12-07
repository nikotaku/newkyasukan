import { useCallback, useEffect, useState } from "react";
import { PublicNavigation } from "@/components/public/PublicNavigation";
import { PublicFooter } from "@/components/public/PublicFooter";
import { FixedBottomBar } from "@/components/public/FixedBottomBar";

type TodayShift = {
  name: string;
  start: string;
  end: string;
};

type TodayResponse = {
  today: string;
  updatedAt: string;
  days: Array<{ date: string; shifts: TodayShift[] }>;
};

function formatJapaneseDate(dateKey: string) {
  const date = new Date(`${dateKey}T00:00:00+09:00`);
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(date);
}

export default function Today() {
  const [data, setData] = useState<TodayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/cron/estama-availability?widget=today", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!response.ok) throw new Error("本日の出勤情報を取得できませんでした");
      const result = (await response.json()) as TodayResponse;
      setData(result);
      setError(null);
    } catch {
      setError("本日の出勤情報を読み込めませんでした。時間をおいて再度お試しください。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const shifts = data?.days.find((day) => day.date === data.today)?.shifts ?? [];

  return (
    <div className="min-h-screen pb-14 md:pb-0" style={{ backgroundColor: "var(--pub-bg,#0f0c09)" }}>
      <PublicNavigation />
      <main className="container mx-auto max-w-5xl px-4 py-8">
        <header className="mb-8 text-center">
          <p className="text-xs tracking-[0.3em] text-[var(--pub-accent,#c6a15b)]">TODAY'S THERAPISTS</p>
          <h1 className="mt-2 text-2xl font-light tracking-[0.2em] text-[var(--pub-text,#f0e6d2)] md:text-4xl">
            本日出勤のセラピスト
          </h1>
          {data?.today && (
            <p className="mt-2 text-sm text-[var(--pub-text-muted,#a3987f)]">
              {formatJapaneseDate(data.today)}
            </p>
          )}
        </header>

        {loading ? (
          <p className="py-12 text-center text-[var(--pub-text-muted,#a3987f)]">読み込み中...</p>
        ) : error ? (
          <p role="alert" className="py-12 text-center text-rose-300">{error}</p>
        ) : shifts.length === 0 ? (
          <p className="py-12 text-center text-[var(--pub-text-muted,#a3987f)]">本日の出勤予定はありません</p>
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {shifts.map((shift, index) => (
              <article
                key={`${shift.name}-${shift.start}-${index}`}
                className="overflow-hidden rounded border border-[var(--pub-border,#3a2f1c)] bg-[var(--pub-card,#1a150f)]"
              >
                <div className="space-y-2 p-4 text-center">
                  <h2 className="text-lg font-semibold text-[var(--pub-text,#f0e6d2)]">{shift.name}</h2>
                  <p className="text-sm text-[var(--pub-accent,#c6a15b)]">{shift.start}〜{shift.end}</p>
                </div>
              </article>
            ))}
          </div>
        )}
      </main>
      <PublicFooter />
      <FixedBottomBar />
    </div>
  );
}
