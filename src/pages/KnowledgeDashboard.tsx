import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import FacilitiesEquipment from "./FacilitiesEquipment";
import { AdminPageShell } from "@/components/AdminPageShell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { KnowledgeOverview } from "@/components/knowledge/KnowledgeOverview";
import Knowledge from "./Knowledge";
import TextTemplates from "./TextTemplates";
import PasswordDatabase from "./PasswordDatabase";
import FacilitiesContracts from "./FacilitiesContracts";
import BusinessFixedCosts from "./BusinessFixedCosts";
import BusinessBankAccounts from "./BusinessBankAccounts";
import PurchaseOrders from "./PurchaseOrders";

// ナレッジダッシュボード（/knowledge/dashboard）：以前の「引き継ぎセンター」を1ページのタブにまとめた（設定・HPダッシュボードと同じ作り）。
// 中身は今までの各ページを embedded で入れている。以前のURLは App.tsx で該当のタブへ転送する。
const TABS = [
  { value: "overview", label: "概要" },
  { value: "knowledge", label: "ナレッジ・テンプレート" },
  { value: "passwords", label: "ID・パスワード" },
  { value: "contracts", label: "契約" },
  { value: "money", label: "お金" },
  { value: "rooms", label: "ルーム・備品" },
  { value: "orders", label: "発注" },
];

export default function KnowledgeDashboard() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const tab = requested === "templates" ? "knowledge" : TABS.some((item) => item.value === requested) ? requested! : "overview";

  const openTab = useCallback((next: string, extra?: Record<string, string>) => {
    setParams({ tab: next, ...(extra ?? {}) });
    window.scrollTo({ top: 0 });
  }, [setParams]);

  return (
    <AdminPageShell mainClassName="p-3 sm:p-6">
      <div className="mx-auto max-w-5xl">
        <h1 className="mb-4 text-2xl font-bold">ナレッジダッシュボード</h1>
        <Tabs value={tab} onValueChange={(value) => setParams({ tab: value }, { replace: true })}>
          <TabsList className="mb-4 flex h-auto w-full justify-start overflow-x-auto">
            {TABS.map((item) => <TabsTrigger key={item.value} value={item.value} className="shrink-0">{item.label}</TabsTrigger>)}
          </TabsList>
          <TabsContent value="overview"><KnowledgeOverview onOpen={openTab} /></TabsContent>
          <TabsContent value="knowledge">
            {requested === "templates" ? <>
              <button className="mb-3 text-sm text-primary" onClick={() => openTab("knowledge")}>← 一覧へ戻る</button>
              <TextTemplates embedded />
            </> : <Knowledge embedded initialArticleId={params.get("article")} />}
          </TabsContent>
          <TabsContent value="passwords">{tab === "passwords" && <PasswordDatabase embedded initialQuery={params.get("q") ?? ""} />}</TabsContent>
          <TabsContent value="contracts"><FacilitiesContracts embedded /></TabsContent>
          <TabsContent value="money" className="space-y-8">
            <BusinessFixedCosts embedded />
            <BusinessBankAccounts embedded />
          </TabsContent>
          <TabsContent value="rooms"><FacilitiesEquipment embedded /></TabsContent>
          <TabsContent value="orders"><PurchaseOrders embedded /></TabsContent>
        </Tabs>
      </div>
    </AdminPageShell>
  );
}
