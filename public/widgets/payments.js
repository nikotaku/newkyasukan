// 艶華OS 支払い日カレンダー（個人用）
const token = "__PAYMENT_TOKEN__";
const host = "https://enka-salon.jp";
const w = new ListWidget();
w.backgroundColor = new Color("#191718");
w.setPadding(12, 12, 12, 12);
w.url = host + "/schedule/monthly-shift?tab=payments";
w.refreshAfterDate = new Date(Date.now() + 15 * 60000);
function label(parent, value, size, color = "#faf4ed") {
  const text = parent.addText(value);
  text.font = Font.mediumSystemFont(size);
  text.textColor = new Color(color);
  text.lineLimit = 1;
  return text;
}
try {
  const req = new Request(host + "/api/widgets/payments");
  req.headers = { Authorization: "Bearer " + token };
  req.timeoutInterval = 12;
  const raw = await req.loadString();
  if ([401, 403].includes(req.response.statusCode)) throw Error("設定画面からコードを再取得してください");
  if (req.response.statusCode !== 200) throw Error();
  const { month, today, entries } = JSON.parse(raw);
  const day = Number(today.slice(-2));
  label(w, Number(month.slice(5)) + "月の支払い", 16, "#e6c79e");
  w.addSpacer(6);
  const large = !config.runsInWidget || config.widgetFamily === "large";
  if (large) {
    const start = new Date(month + "-01T00:00:00Z");
    const offset = start.getUTCDay();
    start.setUTCMonth(start.getUTCMonth() + 1, 0);
    const end = start.getUTCDate();
    function cell(row, value, color) {
      const c = row.addStack();
      c.size = new Size(37, 0);
      label(c, value, 13, color);
    }
    const header = w.addStack();
    for (const name of "日月火水木金土") cell(header, name, "#c3b7ab");
    let row;
    for (let i = 0; i < offset + end; i++) {
      if (i % 7 === 0) { w.addSpacer(3); row = w.addStack(); }
      const n = i - offset + 1;
      const due = entries.some(e => e.day === n && e.label !== "支払済み");
      cell(row, n < 1 ? " " : String(n) + (due ? "●" : ""), n === day ? "#ffc76d" : "#faf4ed");
    }
    w.addSpacer(5);
    label(w, "● 支払い予定", 10, "#c3b7ab");
    w.addSpacer(4);
  }
  const upcoming = entries.filter(e => e.day >= day && e.label !== "支払済み");
  for (const e of upcoming.slice(0, large ? 4 : 3)) {
    const amount = e.label === "リマインド" && !e.amount ? "" : "　" + Number(e.amount).toLocaleString("ja-JP") + "円";
    label(w, e.day + "日　" + e.title + amount, 13);
  }
  if (!upcoming.length) label(w, "今月の残りの支払い予定はありません", 12);
} catch (err) {
  label(w, "支払い日カレンダー", 16, "#e6c79e");
  w.addSpacer(5);
  label(w, err.message?.startsWith("設定画面") ? err.message : "支払い予定を取得できませんでした", 12);
}
Script.setWidget(w);
if (!config.runsInWidget) await w.presentLarge();
Script.complete();
