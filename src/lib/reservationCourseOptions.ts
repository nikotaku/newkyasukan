// 予約フォーム・セラピストポータルのオプション選択を、コースの体系ごとに切り替えるための純粋関数。
// 艶華の Wセラピストコースは専用オプション（双艶・艶結）だけで、通常コースの桜・牡丹・極液・DR は付かない。
// 逆に通常コースには双艶・艶結（W用）を出さない。node --experimental-strip-types のテストから直接読むので
// この中からは @/ のエイリアスを使わず、拡張子付きの相対 import だけにする。
import { DOUBLE_COURSE_TYPE, DOUBLE_OPTION_NAMES } from "./doubleBookingMenu.ts";

/** コースごとの W 専用オプション（同名の option_rates の option_name と一致させる） */
export const W_COURSE_OPTION_NAMES: Record<string, string[]> = {
  [DOUBLE_COURSE_TYPE]: [...DOUBLE_OPTION_NAMES],
  "全力W": ["全力PKG1W", "全力PKG2W"],
};

/** W 用オプションの全部（通常コースの一覧から外すときに使う） */
const ALL_W_OPTION_NAMES: string[] = Array.from(
  new Set(Object.values(W_COURSE_OPTION_NAMES).flat()),
);

export function isWCourseType(courseType: string | null | undefined): boolean {
  const type = (courseType ?? "").trim();
  return Object.prototype.hasOwnProperty.call(W_COURSE_OPTION_NAMES, type);
}

export function isWOptionName(optionName: string): boolean {
  return ALL_W_OPTION_NAMES.includes(optionName);
}

/** そのコースで選べるオプション名（optionRates の並び順のまま） */
export function optionNamesForCourse(
  optionRates: { option_name: string }[],
  courseType: string | null | undefined,
): string[] {
  const type = (courseType ?? "").trim();
  const wNames = W_COURSE_OPTION_NAMES[type];
  return optionRates
    .filter((rate) =>
      wNames ? wNames.includes(rate.option_name) : !isWOptionName(rate.option_name),
    )
    .map((rate) => rate.option_name);
}

/** 選択から、そのコースでは選べないマスタ上のオプションを外した一覧を返す */
export function sanitizeOptionsForCourse(
  selected: string[] | null | undefined,
  optionRates: { option_name: string }[],
  courseType: string | null | undefined,
): string[] {
  const allowed = new Set(optionNamesForCourse(optionRates, courseType));
  return (selected ?? []).filter((name) => {
    const inMaster = optionRates.some((rate) => rate.option_name === name);
    return !inMaster || allowed.has(name);
  });
}

/** 選択のうち、そのコースでは選べないマスタ上のオプション名（画面の注意表示用） */
export function removedOptionsForCourse(
  selected: string[] | null | undefined,
  optionRates: { option_name: string }[],
  courseType: string | null | undefined,
): string[] {
  const allowed = new Set(optionNamesForCourse(optionRates, courseType));
  return (selected ?? []).filter(
    (name) =>
      !allowed.has(name) && optionRates.some((rate) => rate.option_name === name),
  );
}

/** コースを切り替えたときの時間：いまの時間が新コースにもあればそのまま、無ければ一番短い時間へ */
export function resolveDurationForCourse(
  backRates: { course_type: string; duration: number }[],
  courseType: string | null | undefined,
  currentDuration: number | null | undefined,
): number | null {
  const type = (courseType ?? "").trim();
  const durations = Array.from(
    new Set(
      backRates
        .filter((rate) => rate.course_type.trim() === type)
        .map((rate) => rate.duration),
    ),
  ).sort((a, b) => a - b);
  if (durations.length === 0) return currentDuration ?? null;
  if (currentDuration != null && durations.includes(currentDuration)) {
    return currentDuration;
  }
  return durations[0];
}
