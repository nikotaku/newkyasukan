// 艶華OS / Scriptable。各ウィジェットのパラメータで表示を切り替えます。
const defaultMode = "today";
const mode = (args.widgetParameter || defaultMode).trim();
const labels = {
  today: "本日の出勤",
  availability: "本日の空き状況",
  weekly: "今週のシフト",
  monthly: "月間シフト",
  next: "翌月シフト",
  count: "月間出勤数",
  publish: "AI投稿アシスト",
};
if (!labels[mode]) throw new Error("パラメータを確認してください");
const host = "https://enka-salon.jp";
const jp = new Date(Date.now() + 9 * 3600000);
if (mode === "next") {
  jp.setUTCDate(1);
  jp.setUTCMonth(jp.getUTCMonth() + 1);
}
const period = jp.toISOString().slice(0, 7);
const calendar = ["monthly", "next", "count"].includes(mode);
const endpoint = calendar ? "monthly?month=" + period : mode;
const files = FileManager.local();
const cache = files.joinPath(
  files.documentsDirectory(),
  "enka-os-" + mode + ".json",
);
let data,
  stale = false;
try {
  const request = new Request(host + "/api/widgets/" + endpoint);
  request.timeoutInterval = 10;
  const response = await request.loadJSON();
  if (
    request.response.statusCode !== 200 ||
    !response.updatedAt ||
    !response.path
  )
    throw Error();
  data = response;
  files.writeString(cache, JSON.stringify(data));
} catch {
  stale = true;
  if (!data && files.fileExists(cache))
    data = JSON.parse(files.readString(cache));
}
const w = new ListWidget();
w.backgroundColor = new Color("#191718");
w.setPadding(12, 14, 10, 14);
w.refreshAfterDate = new Date(Date.now() + 15 * 60000);
w.url =
  host +
  (data?.path ||
    (mode === "publish"
      ? "/hp/dashboard?tab=editor"
      : mode === "availability"
        ? "/admin-schedule?new=1"
        : calendar
          ? "/schedule/monthly-shift?month=" + period
          : "/schedule"));
function line(parent, value, size = 13, color = "#faf4ed", bold = false) {
  const t = parent.addText(String(value));
  t.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size);
  t.textColor = new Color(color);
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.7;
  return t;
}
const colors = [
  "#ffb2b2",
  "#edce88",
  "#a4cefa",
  "#a9dfa8",
  "#d2b0ef",
  "#febc89",
  "#9de6de",
  "#fcb7db",
];
function color(name) {
  let hash = 0;
  for (const c of name) hash = (31 * hash + c.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length];
}
line(
  w,
  labels[mode] + (calendar && data ? "　" + data.days[0].date.slice(0, 7) : ""),
  16,
  "#e6c79e",
  true,
);
w.addSpacer(5);
if (mode === "publish") {
  line(w, "AI EDITOR を開く", 19);
  line(w, "テーマ選び・下書き・投稿", 12);
} else if (!data) line(w, "公開情報を取得できませんでした");
else if (["monthly", "next"].includes(mode)) {
  const offset = new Date(data.days[0].date + "T00:00:00Z").getUTCDay();
  function cell(row) {
    const c = row.addStack();
    c.layoutVertically();
    c.size = new Size(39, 0);
    return c;
  }
  const week = w.addStack();
  for (const dow of "日月火水木金土") line(cell(week), dow, 11, "#cabdaf");
  let row;
  for (let i = 0; i < offset + data.days.length; i++) {
    if (i % 7 === 0) {
      w.addSpacer(3);
      row = w.addStack();
    }
    const c = cell(row),
      day = data.days[i - offset];
    if (!day) continue;
    if (
      day.date === new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)
    ) {
      c.backgroundColor = new Color("#695039");
      c.cornerRadius = 4;
    }
    line(c, Number(day.date.slice(-2)), 12);
    const marks = c.addStack();
    for (const s of day.shifts.slice(0, 4)) line(marks, "●", 8, color(s.name));
    if (day.shifts.length > 4) line(marks, "+", 8);
    if (!day.shifts.length) line(marks, " ", 8);
  }
  const names = [
    ...new Set(data.days.flatMap((d) => d.shifts.map((s) => s.name))),
  ];
  for (let i = 0; i < Math.min(names.length, 12); i += 4) {
    const legend = w.addStack();
    for (const n of names.slice(i, i + 4)) {
      line(legend, n, 9, color(n));
      legend.addSpacer(5);
    }
  }
} else if (mode === "weekly") {
  for (const day of data.days) {
    line(
      w,
      day.date.slice(5) +
        "　" +
        "日月火水木金土"[new Date(day.date + "T00:00:00Z").getUTCDay()],
      12,
      "#e6c79e",
      true,
    );
    line(
      w,
      day.shifts
        .map((s) => s.name + " " + s.start + "–" + s.end)
        .join(" ／ ") || "公開出勤なし",
      12,
    );
    w.addSpacer(2);
  }
} else {
  let lines = [],
    links = [];
  if (mode === "availability") {
    lines = data.openings.map((s) => s.name + "　" + s.time + "〜");
    // 行を押すと、そのセラピスト・時刻で予約表の新規予約を開く（中・大サイズ）
    links = data.openings.map((s) => s.path);
  }
  if (mode === "today")
    lines = data.days[0].shifts.map(
      (s) => s.name + "　" + s.start + "–" + s.end,
    );
  if (mode === "count") {
    const counts = {};
    for (const day of data.days)
      for (const s of day.shifts) counts[s.name] = (counts[s.name] || 0) + 1;
    lines = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([n, v]) => n + "　" + v + "日");
  }
  if (!lines.length)
    line(w, mode === "availability" ? "ご案内可能枠なし" : "公開出勤なし");
  const visible = lines.length > 5 ? 4 : 5;
  lines.slice(0, visible).forEach((value, i) => {
    if (typeof links[i] !== "string" || links[i][0] !== "/")
      return line(w, value);
    const row = w.addStack();
    row.url = host + links[i];
    line(row, value);
    row.addSpacer();
    line(row, "予約 ›", 11, "#e6c79e");
  });
  if (lines.length > visible)
    line(w, "ほか" + (lines.length - visible) + "件", 11);
}
w.addSpacer();
if (data && Date.now() - Date.parse(data.updatedAt) > 20 * 60000) stale = true;
const stamp = data
  ? new Date(Date.parse(data.updatedAt) + 9 * 3600000)
      .toISOString()
      .slice(5, 16)
      .replace("T", " ")
  : "";
line(
  w,
  (stale ? "更新未完了　" : "更新　") + stamp + " JST",
  10,
  stale ? "#ffb2b2" : "#c1b5ac",
);
Script.setWidget(w);
if (!config.runsInWidget) {
  if (["weekly", "monthly", "next"].includes(mode)) await w.presentLarge();
  else await w.presentMedium();
}
Script.complete();
