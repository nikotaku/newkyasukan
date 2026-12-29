// 当日の延長（option_rates.extension_minutes > 0 のオプション）の正本計算。
// 延長の名称・料金・分数はすべて option_rates（設定ダッシュボードの「料金・割引・決済（正本）」）から読み、
// ここでは「どのオプションが延長か」「何分延びるか」「何時に終わるか」だけを計算する。
// 管理画面の予約表（Schedule.tsx）・セラピストポータル（TherapistSalesPanel / TherapistCheckout）で同じ数え方を使う。
// node --experimental-strip-types のテストから直接読むので、この中からは相対 import だけにする。

export interface ExtensionRateLike {
  option_name: string;
  customer_price: number;
  extension_minutes?: number | null;
}

export function isExtensionRate(rate: { extension_minutes?: number | null }): boolean {
  return (Number(rate.extension_minutes ?? 0) || 0) > 0;
}

/** 延長オプションの一覧（延びる分数の短い順） */
export function extensionRates<T extends ExtensionRateLike>(optionRates: T[]): T[] {
  return optionRates
    .filter(isExtensionRate)
    .slice()
    .sort(
      (a, b) =>
        (Number(a.extension_minutes ?? 0) || 0) - (Number(b.extension_minutes ?? 0) || 0),
    );
}

export function isExtensionOptionName(
  name: string,
  optionRates: { option_name: string; extension_minutes?: number | null }[],
): boolean {
  const rate = optionRates.find((r) => r.option_name === name);
  return Boolean(rate && isExtensionRate(rate));
}

/** 選択中の延長オプションの合計分数（延長が無ければ 0） */
export function extensionMinutesFor(
  options: string[] | null | undefined,
  optionRates: { option_name: string; extension_minutes?: number | null }[],
): number {
  if (!options || options.length === 0) return 0;
  return options.reduce((sum, name) => {
    const rate = optionRates.find((r) => r.option_name === name);
    return sum + (rate && isExtensionRate(rate) ? Number(rate.extension_minutes ?? 0) : 0);
  }, 0);
}

/** 画面で選んでいる延長（1つだけ）。無ければ null */
export function selectedExtensionName(
  options: string[] | null | undefined,
  optionRates: { option_name: string; extension_minutes?: number | null }[],
): string | null {
  return (options ?? []).find((name) => isExtensionOptionName(name, optionRates)) ?? null;
}

/** 延長を選び直す：今の延長を外してから、選んだもの（null なら延長なし）を足す */
export function withExtensionOption(
  options: string[] | null | undefined,
  optionName: string | null,
  optionRates: { option_name: string; extension_minutes?: number | null }[],
): string[] {
  const base = (options ?? []).filter((name) => !isExtensionOptionName(name, optionRates));
  if (!optionName) return base;
  return [...base, optionName];
}

/** 延長が複数入っていたら最初の1つだけ残す（古いデータの整理） */
export function normalizeExtensionOptions(
  options: string[] | null | undefined,
  optionRates: { option_name: string; extension_minutes?: number | null }[],
): string[] {
  let seen = false;
  return (options ?? []).filter((name) => {
    if (!isExtensionOptionName(name, optionRates)) return true;
    if (seen) return false;
    seen = true;
    return true;
  });
}

/**
 * 実施時間（分）＝コースの時間＋延長オプション＋無料サービス（分）。
 * 管理画面の予約表（Schedule.tsx）の予約枠の高さ・終了時刻と同じ数え方。
 */
export function effectiveDurationMinutes(
  duration: number | null | undefined,
  options: string[] | null | undefined,
  optionRates: { option_name: string; extension_minutes?: number | null }[],
  freeServiceMinutes?: number | null,
): number {
  return (
    Math.max(0, Number(duration ?? 0) || 0) +
    extensionMinutesFor(options, optionRates) +
    Math.max(0, Number(freeServiceMinutes ?? 0) || 0)
  );
}

/** 表示用の分数ラベル（例：80分＋延長20分＋🎁10分） */
export function durationLabel(
  duration: number | null | undefined,
  options: string[] | null | undefined,
  optionRates: { option_name: string; extension_minutes?: number | null }[],
  freeServiceMinutes?: number | null,
): string {
  const ext = extensionMinutesFor(options, optionRates);
  const free = Math.max(0, Number(freeServiceMinutes ?? 0) || 0);
  return `${Number(duration ?? 0)}分${ext > 0 ? `＋延長${ext}分` : ""}${free > 0 ? `＋🎁${free}分` : ""}`;
}

/**
 * 開始時刻（保存形 HH:MM / HH:MM:SS。06:00 未満は翌日扱い）に実施時間を足した終了時刻を
 * 「HH:MM」（24時超表記）で返す。例：23:30 開始・100分 → 25:10
 */
export function addMinutesToDisplayTime(startTime: string, minutes: number): string {
  const [h, m] = startTime.slice(0, 5).split(":").map(Number);
  const start = ((h < 6 ? h + 24 : h) * 60) + (Number.isFinite(m) ? m : 0);
  const end = start + Math.max(0, Number(minutes ?? 0) || 0);
  const eh = Math.floor(end / 60);
  const em = end % 60;
  return `${String(eh).padStart(2, "0")}:${String(em).padStart(2, "0")}`;
}
