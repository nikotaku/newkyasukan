import type { LucideIcon } from "lucide-react";
import { Banknote, CheckCircle2, Landmark, Plane, Receipt, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";

// マイページ「精算の流れ」：施術ごとの入力から、売上確定・お店の承認・お給料の受け取り・清掃報告までを順に説明する。
// 画面のボタン名・入力項目は実際のマイページ（本日の予約・TherapistSalesPanel・TherapistSettlementNotice・
// TherapistCleaningStatus・交通費申請）に合わせる。中身を変えたらここも直す。

type Step = {
  title: string;
  body: string;
  points?: string[];
  action?: { label: string; icon: LucideIcon; onClick: () => void };
};

export function TherapistSettlementGuide({ onOpenMenu, onOpenTransport, onOpenCleaning }: {
  onOpenMenu: () => void;
  onOpenTransport: () => void;
  onOpenCleaning: () => void;
}) {
  const steps: Step[] = [
    {
      title: "施術ごとに売上の中身を合わせる",
      body: "マイページの「本日の予約」から、担当したお客様の「オプション入力」を押します。",
      points: [
        "コース・時間・DR（ディープリンパ）・追加オプション・指名・割引を、実際に行った内容に合わせる",
        "「お支払い方法」で現金・カード・PayPayを選ぶ。1件で分けて払ったときは「支払いを分ける」",
        "「変更を保存」を押す（保存していない予約が残っていると、売上を確定できません）",
      ],
      action: { label: "本日の予約を開く", icon: Receipt, onClick: onOpenMenu },
    },
    {
      title: "交通費があるときは申請する",
      body: "交通費は、使った日のうちに「交通費申請」から出します。",
      points: [
        "日付・金額（円）・経路・備考を入れる",
        "領収書の写真を「写真を撮る・選ぶ」から付けて「申請する」",
        "領収書はあとから履歴の「領収書を付ける」でも付けられます（お店が承認したあとは付けられません）",
        "「申請中」→お店が確認して「承認済」または「却下」になります",
      ],
      action: { label: "交通費申請を開く", icon: Plane, onClick: onOpenTransport },
    },
    {
      title: "営業が終わったら「本日の売上を確定」",
      body: "「本日の予約」の下にある「本日の売上を確定」を押し、現金・カード・PayPayの合計と「現金預かり額」を確かめて送信します。",
      points: [
        "差額やチップがあるときは「手動調整額（差額・チップ等）」に入れる",
        "伝えておきたいことがあれば「備考」に書く",
        "「本日の売上を確定する」を押すとお店に届きます（清掃の前でも送れます）",
        "送信後も、お店が承認するまでは直して「本日の売上を再確定する」で送り直せます",
      ],
      action: { label: "本日の予約・売上を開く", icon: CheckCircle2, onClick: onOpenMenu },
    },
    {
      title: "お店が明細を確認して承認する",
      body: "送った売上をお店が見て「金額を承認」すると、精算が確定します。スマホに「精算が承認されました」と届き、マイページの上にもカードが出ます。",
      points: [
        "明細には「お給料」「現金預かり」「投函する現金」（または「不足分」）が出ます",
        "内容を見たら「確認しました」を押すとカードが消えます",
        "承認されたあとは売上を直せません。間違えたときはお店に連絡してください",
      ],
      action: { label: "承認された精算を見る", icon: Receipt, onClick: onOpenMenu },
    },
    {
      title: "現金を預ける・不足分の受け取り方を選ぶ",
      body: "明細の金額に合わせて精算します。カードやPayPayが多くて現金預かりがお給料に足りない日は「不足分」になります。",
      points: [
        "不足分がない日は、明細の「投函する現金」の額をお店の決まりどおりに預ける",
        "不足分がある日は、「振込で受け取る」か「次回出勤日に相殺」を選ぶ",
        "振込を選んだら「振込先入力はこちら」から銀行名・支店名・種類・口座番号・口座名義（カタカナ）を入れる",
        "「次回出勤日に相殺」は、次の出勤日の精算に「前回の不足分」として自動で足されます",
        "黄色い「受け取り方を選ぶ」カードは、選ぶまで消えません",
      ],
      action: { label: "承認された精算を見る", icon: Landmark, onClick: onOpenMenu },
    },
    {
      title: "退室までに排水口チェック・清掃報告を送る",
      body: "掃除が終わったら、お風呂の排水ネットを交換して、マイページの「退勤前 排水口チェック」から排水口の写真を1枚送ります。そのあと「精算と清掃報告」から「清掃が終わったら報告する」を押して報告します。",
      points: [
        "精算は先に送っておいて、排水口チェック・清掃報告は掃除が終わってからで大丈夫です",
        "排水口の写真を送るまで、清掃完了報告（退勤完了）はできません",
        "「精算送信済み／清掃未報告」のように、その日の状態がここに出ます",
        "清掃報告は退室するまでに送ってください",
      ],
      action: { label: "清掃報告を開く", icon: Sparkles, onClick: onOpenCleaning },
    },
  ];

  return (
    <div className="space-y-6">
      <p className="flex items-start gap-2 rounded-xl bg-muted/50 p-3 text-xs text-muted-foreground">
        <Banknote size={14} className="mt-0.5 shrink-0" />
        1日の終わりの精算の流れです。上から順に進めると、お給料の受け取りまで終わります。精算は清掃の前でも送れます。
      </p>

      <ol className="space-y-3">
        {steps.map((step, index) => {
          const ActionIcon = step.action?.icon;
          return (
            <li key={step.title}>
              <article className="overflow-hidden rounded-xl border bg-card">
                <div className="flex items-center gap-2 border-b px-4 py-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                    {index + 1}
                  </span>
                  <h3 className="font-bold leading-snug">{step.title}</h3>
                </div>
                <div className="space-y-3 px-4 py-3">
                  <p className="text-sm leading-relaxed">{step.body}</p>
                  {step.points && (
                    <ul className="space-y-1.5 text-sm leading-relaxed">
                      {step.points.map((point) => (
                        <li key={point} className="flex gap-2">
                          <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                          <span className="min-w-0">{point}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {step.action && ActionIcon && (
                    <Button variant="outline" size="sm" onClick={step.action.onClick}>
                      <ActionIcon size={14} className="mr-1" />
                      {step.action.label}
                    </Button>
                  )}
                </div>
              </article>
            </li>
          );
        })}
      </ol>

      <section className="space-y-2 rounded-xl border border-amber-300/60 bg-amber-50/60 p-4 dark:bg-amber-950/20">
        <h2 className="text-sm font-bold">うまくいかないとき</h2>
        <ul className="space-y-1.5 text-sm leading-relaxed">
          <li>「本日の売上を確定する」が押せない → 変更中の予約が残っています。先に「変更を保存」を押してください。</li>
          <li>送信した内容を間違えた → お店が承認する前なら直して「本日の売上を再確定する」。承認後はお店に連絡してください。</li>
          <li>黄色い「受け取り方を選ぶ」が消えない → 「振込で受け取る」か「次回出勤日に相殺」を選んでください。振込は振込先の入力まで終えると消えます。</li>
          <li>領収書を付け忘れた → お店が承認する前なら、交通費申請の履歴から「領収書を付ける」で付けられます。</li>
        </ul>
      </section>
    </div>
  );
}
