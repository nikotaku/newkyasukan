import { createContext, useContext, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";

export type ContractProperty = { id: string; label: string; value: string };
export const PropertyLayout = createContext({ editing: false, hidden: [] as string[], hide: (_label: string) => {} });

export function OptionalField({ label, children }: { label: string; children: ReactNode }) {
  const layout = useContext(PropertyLayout);
  if (layout.hidden.includes(label)) return null;
  return <div>{layout.editing && <Button className="float-right" variant="ghost" size="sm" onClick={() => layout.hide(label)} aria-label={label + "を外す"}>外す</Button>}{children}</div>;
}

export function ContractProperties({ rows, change, editing, setEditing, hidden, restore }: {
  rows: ContractProperty[]; change: (next: ContractProperty[]) => void;
  editing: boolean; setEditing: (next: boolean) => void; hidden: string[]; restore: (key: string) => void;
}) {
  function update(id: string, patch: Partial<ContractProperty>) {
    change(rows.map(row => row.id === id ? { ...row, ...patch } : row));
  }
  return <Card><CardHeader className="flex flex-row items-center justify-between"><CardTitle className="text-base">契約の項目</CardTitle>
    <Button size="sm" variant="outline" onClick={() => setEditing(!editing)}>{editing ? "編集を閉じる" : "項目を編集"}</Button></CardHeader>
    <CardContent className="space-y-3">
      {rows.map(row => <div key={row.id} className="space-y-1">
        {editing ? <div className="flex gap-2"><Input aria-label="項目名" placeholder="項目名" value={row.label} onChange={e => update(row.id, { label: e.target.value })} />
          <Button variant="ghost" onClick={() => change(rows.filter(item => item.id !== row.id))}>削除</Button></div> : <label htmlFor={row.id}>{row.label}</label>}
        <Textarea id={row.id} aria-label={row.label || "内容"} rows={2} placeholder="内容" value={row.value} onChange={e => update(row.id, { value: e.target.value })} />
      </div>)}
      <Button variant="outline" onClick={() => { setEditing(true); change([...rows, { id: crypto.randomUUID(), label: "", value: "" }]); }}>＋ 項目を追加</Button>
      {editing && hidden.map(label => <Button key={label} variant="outline" onClick={() => restore(label)}>{label}を戻す</Button>)}
    </CardContent></Card>;
}
