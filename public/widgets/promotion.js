// 艶華OS 今日の宣伝投稿（店長・オーナー用）
const token = "__WIDGET_TOKEN__";
const host = "https://enka-salon.jp";
const w = new ListWidget();
w.backgroundColor = new Color("#191718");
w.setPadding(12, 14, 10, 14);
w.url = host + "/promotion-schedule?tab=plans";
w.refreshAfterDate = new Date(Date.now() + 15 * 60000);
function label(parent, value, size = 13, color = "#faf4ed", bold = false) {
  const t = parent.addText(String(value));
  t.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size);
  t.textColor = new Color(color);
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.7;
  return t;
}
// 営業日（朝6時切り替え）。前日の分の保存データは出さない
const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const files = FileManager.local();
const cache = files.joinPath(files.documentsDirectory(), "enka-os-promotion.json");
let data,
  message = "",
  stale = false;
try {
  const request = new Request(host + "/api/widgets/promotion");
  request.headers = { Authorization: "Bearer " + token };
  request.timeoutInterval = 12;
  const raw = await request.loadString();
  const status = request.response.statusCode;
  if (status === 401 || status === 403)
    message = "設定画面からコードを再取得してください";
  else if (status !== 200) throw Error();
  else {
    data = JSON.parse(raw);
    if (!Array.isArray(data.items) || !data.updatedAt) throw Error();
    files.writeString(cache, raw);
  }
} catch {
  stale = true;
  data = undefined;
  if (files.fileExists(cache)) {
    const saved = JSON.parse(files.readString(cache));
    if (saved.today === today) data = saved;
  }
}
const large = !config.runsInWidget || config.widgetFamily === "large";
label(
  w,
  "今日の宣伝投稿" + (data && data.total ? "　" + data.done + "/" + data.total : ""),
  16,
  "#e6c79e",
  true,
);
w.addSpacer(5);
if (message) label(w, message, 12);
else if (!data) label(w, "宣伝投稿を取得できませんでした", 12);
else {
  if (!data.items.length) label(w, "今日の投稿予定はありません");
  const max = large ? 12 : 4;
  const visible = data.items.length > max ? max - 1 : max;
  for (const item of data.items.slice(0, visible)) {
    // 行を押すと、その企画を投稿宣伝スケジュールで開く（中・大サイズ）
    const row = w.addStack();
    if (typeof item.path === "string" && item.path[0] === "/")
      row.url = host + item.path;
    label(row, item.done ? "✓" : "○", 13, item.done ? "#a9dfa8" : "#edce88", true);
    row.addSpacer(5);
    // 見出しに名前が入っていれば名前は付けない
    const text = item.label.includes(item.who) ? item.label : item.who + "　" + item.label;
    label(row, text, 13, item.done ? "#8f857d" : "#faf4ed");
    if (item.owner === "therapist") {
      row.addSpacer(4);
      label(
        row,
        "本人" + (item.participants ? " " + item.reported + "/" + item.participants : ""),
        10,
        "#a4cefa",
      );
    }
  }
  if (data.items.length > visible)
    label(w, "ほか" + (data.items.length - visible) + "件", 11);
  if (data.overdue)
    label(w, "前日までの未完了 " + data.overdue + "件", 11, "#ffb2b2");
}
w.addSpacer();
if (data && Date.now() - Date.parse(data.updatedAt) > 20 * 60000) stale = true;
const stamp = data
  ? new Date(Date.parse(data.updatedAt) + 9 * 3600000)
      .toISOString()
      .slice(5, 16)
      .replace("T", " ")
  : "";
if (!message)
  label(
    w,
    (stale ? "更新未完了　" : "更新　") + stamp + (stamp ? " JST" : ""),
    10,
    stale ? "#ffb2b2" : "#c1b5ac",
  );
Script.setWidget(w);
if (!config.runsInWidget) await w.presentLarge();
Script.complete();
