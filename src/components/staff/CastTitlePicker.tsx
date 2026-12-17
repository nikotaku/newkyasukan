import { useState } from "react";
import { Check, Copy, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { copyText } from "@/lib/copyText";
import {
  MAX_TITLE_LENGTH,
  MAX_TITLE_PICKS,
  TITLE_IDEA_CATEGORIES,
  TITLE_IDEA_GROUP_LABELS,
  countPicksInCategory,
  customTitlePicks,
  normalizeTitle,
  titleGroupOf,
  titlePicksText,
  toggleTitlePick,
  type TitleIdeaGroup,
} from "@/lib/castTitleIdeas";

interface Props {
  value: string[];
  onChange: (next: string[]) => void;
}

const GROUPS: TitleIdeaGroup[] = ["occupation", "character"];

/** 肩書ネタ集：カテゴリーを選んで、プロフィールに使いたい肩書の候補にチェックを付ける。 */
export function CastTitlePicker({ value, onChange }: Props) {
  const { toast } = useToast();
  const [categoryKey, setCategoryKey] = useState(TITLE_IDEA_CATEGORIES[0].key);
  const [draft, setDraft] = useState("");
  const category = TITLE_IDEA_CATEGORIES.find((c) => c.key === categoryKey) ?? TITLE_IDEA_CATEGORIES[0];
  const custom = customTitlePicks(value);
  const full = value.length >= MAX_TITLE_PICKS;

  const toggle = (title: string) => {
    const next = toggleTitlePick(value, title);
    if (next === value && !value.includes(title)) {
      toast({ title: `肩書は${MAX_TITLE_PICKS}件まで選べます`, variant: "destructive" });
      return;
    }
    onChange(next);
  };

  const addDraft = () => {
    const t = normalizeTitle(draft);
    if (!t) return;
    if (value.includes(t)) {
      setDraft("");
      return;
    }
    toggle(t);
    setDraft("");
  };

  const copy = async () => {
    const ok = await copyText(titlePicksText(value));
    toast({ title: ok ? "選んだ肩書をコピーしました" : "コピーできませんでした", variant: ok ? undefined : "destructive" });
  };

  return (
    <div className="rounded-xl border bg-card p-4 space-y-3">
      <div>
        <p className="font-semibold">肩書ネタ集・選択ツール</p>
        <p className="mt-1 text-xs text-muted-foreground">
          カテゴリーを選択して、プロフィールに使いたい候補をチェックできます。実際の職業と、演出用のキャッチーな肩書（キャラクター）は分けて並べています。
        </p>
      </div>

      <Select value={category.key} onValueChange={setCategoryKey}>
        <SelectTrigger className="h-11 rounded-full px-4" aria-label="肩書のカテゴリー">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {GROUPS.map((group, i) => (
            <SelectGroup key={group}>
              {i > 0 && <SelectSeparator />}
              <SelectLabel className="text-xs text-muted-foreground">{TITLE_IDEA_GROUP_LABELS[group]}</SelectLabel>
              {TITLE_IDEA_CATEGORIES.filter((c) => c.group === group).map((c) => {
                const n = countPicksInCategory(c, value);
                return (
                  <SelectItem key={c.key} value={c.key}>
                    {c.label}
                    {n > 0 ? `（${n}）` : ""}
                  </SelectItem>
                );
              })}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>

      <div className="border-t pt-1">
        <p className="pt-1 text-[11px] text-muted-foreground">{TITLE_IDEA_GROUP_LABELS[category.group]}の肩書</p>
        <ul>
          {category.items.map((item) => {
            const checked = value.includes(item);
            return (
              <li key={item}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  disabled={!checked && full}
                  onClick={() => toggle(item)}
                  className="flex w-full items-center gap-3 rounded-md py-2 text-left text-sm hover:bg-muted/50 disabled:opacity-50"
                >
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                      checked ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40"
                    }`}
                  >
                    {checked && <Check className="h-3 w-3" strokeWidth={3} />}
                  </span>
                  <span className={checked ? "font-medium" : undefined}>{item}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="flex gap-2 border-t pt-3">
        <Input
          value={draft}
          maxLength={MAX_TITLE_LENGTH}
          placeholder="候補にない肩書を足す"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              addDraft();
            }
          }}
        />
        <Button type="button" variant="outline" size="icon" className="shrink-0" onClick={addDraft} disabled={!normalizeTitle(draft) || full} aria-label="肩書を足す">
          <Plus className="h-4 w-4" />
        </Button>
      </div>

      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((t) => {
            const group = titleGroupOf(t);
            const tone =
              group === "occupation"
                ? "border-sky-200 bg-sky-50 text-sky-800"
                : group === "character"
                  ? "border-pink-200 bg-pink-50 text-pink-800"
                  : "border-amber-200 bg-amber-50 text-amber-800";
            return (
              <span key={t} className={`inline-flex items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1 text-xs ${tone}`}>
                {t}
                <button type="button" onClick={() => onChange(value.filter((v) => v !== t))} className="rounded-full p-0.5 hover:bg-black/10" aria-label={`${t}を外す`}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })}
        </div>
      )}
      {custom.length > 0 && <p className="text-[11px] text-muted-foreground">黄色は自分で足した肩書です。</p>}

      <div className="flex items-center justify-between border-t pt-3">
        <span className="text-sm font-semibold">選択中：{value.length}件</span>
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={copy} disabled={value.length === 0}>
            <Copy className="mr-1 h-3.5 w-3.5" />コピー
          </Button>
          <Button type="button" variant="ghost" size="sm" className="h-8 text-xs text-muted-foreground" onClick={() => onChange([])} disabled={value.length === 0}>
            クリア
          </Button>
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">下の「保存する」で保存します（HPにはまだ出しません）。</p>
    </div>
  );
}
