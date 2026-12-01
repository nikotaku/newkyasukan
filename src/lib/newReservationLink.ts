// iPhoneの「本日の空き状況」ウィジェット → 予約表（/admin-schedule）の新規予約を開くリンク。
// /admin-schedule?new=1 で新規予約が開き、cast（セラピストID）・date（営業日 YYYY-MM-DD）・
// time（開始。深夜は 25:00 のように24時以降で書く）があればその内容を入れて開く。

export const NEW_RESERVATION_PATH = "/admin-schedule";
export const NEW_RESERVATION_PARAM = "new";

export interface NewReservationPrefill {
  castId: string | null;
  date: string | null;
  time: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
// 予約入力の時の選択肢と同じ 0〜29時
const TIME = /^([01]\d|2\d):[0-5]\d$/;

/** 分（深夜は 1440 以上）を 25:30 のような予約入力の書き方にする */
export function extendedClock(minutes: number) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** 新規予約を開くURL（入れられない値は付けない） */
export function newReservationUrl(prefill: Partial<NewReservationPrefill> = {}) {
  const params = new URLSearchParams({ [NEW_RESERVATION_PARAM]: "1" });
  if (prefill.castId && UUID.test(prefill.castId)) params.set("cast", prefill.castId);
  if (prefill.date && DATE.test(prefill.date)) params.set("date", prefill.date);
  if (prefill.time && TIME.test(prefill.time)) params.set("time", prefill.time);
  return `${NEW_RESERVATION_PATH}?${params}`;
}

/** 予約表のURLから新規予約の指定を取り出す（?new=1 でなければ null。形の違う値は null にする） */
export function newReservationFromSearch(search: string): NewReservationPrefill | null {
  const params = new URLSearchParams(search);
  if (params.get(NEW_RESERVATION_PARAM) !== "1") return null;
  const castId = params.get("cast");
  const date = params.get("date");
  const time = params.get("time");
  return {
    castId: castId && UUID.test(castId) ? castId : null,
    date: date && DATE.test(date) ? date : null,
    time: time && TIME.test(time) ? time : null,
  };
}

/** ログイン画面から戻してよい新規予約のURLか（?new=1 と cast・date・time だけ） */
export function isNewReservationUrl(value: string) {
  if (!value.startsWith(`${NEW_RESERVATION_PATH}?`)) return false;
  const search = value.slice(NEW_RESERVATION_PATH.length);
  const prefill = newReservationFromSearch(search);
  return prefill !== null && newReservationUrl(prefill) === value;
}
