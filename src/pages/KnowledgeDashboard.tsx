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
import BusinessFlow from "./BusinessFlow";
import ImageStock from "./ImageStock";

// ナレッジダッシュボード（/knowledge/dashboard）：以前の「引き継ぎセンター」を1ページのタブにまとめた（設定・HPダッシュボードと同じ作り）。
// 中身は今までの各ページを embedded で入れている。以前のURLは App.tsx で該当のタブへ転送する。
const TABS = [
  { value: "overview", label: "概要" },
  // 画像ストック（以前の /image-stock）もナレッジのタブにまとめた（2026-12-12）。よく使うので概要の隣に置く
  { value: "images", label: "画像ストック" },
  { value: "knowledge", label: "ナレッジ・テンプレート" },
  { value: "passwords", label: "ID・パスワード" },
  { value: "contracts", label: "契約・お金" },
  { value: "flows", label: "業務フロー" },
  { value: "rooms", label: "ルーム・備品" },
  { value: "orders", label: "発注" },
];

export default function KnowledgeDashboard() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const tab = requested === "money" ? "contracts" : requested === "templates" ? "knowledge" : TABS.some((item) => item.value === requested) ? requested! : "overview";

  const section = params.has("account") || params.get("section") === "accounts" ? "accounts"
    : requested === "money" || params.get("section") === "fixed" ? "fixed" : "contracts";

  const openTab = useCallback((next: string, extra?: Record<string, string>) => {
    setParams({ tab: next, ...(extra ?? {}) });
    window.scrollTo({ top: 0 });
  }, [setParams]);

  return (
    // p-3 sm:p-6 だと sm 以上で padding-top が上書きされて固定ヘッダーにタブが隠れるので、上下左右を別々に指定する
    <AdminPageShell mainClassName="pt-[60px] px-3 pb-3 sm:px-6 sm:pb-6">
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
          <TabsContent value="passwords">{tab === "passwords" && <PasswordDatabase key={params.get("entry") ?? ""} embedded initialQuery={params.get("q") ?? ""} initialEntryId={params.get("entry") ?? ""} />}</TabsContent>
          <TabsContent value="contracts">
            <Tabs value={section} onValueChange={section => setParams({ tab: "contracts", section })}>
              <TabsList aria-label="契約・お金の分類">
                <TabsTrigger value="contracts">契約</TabsTrigger>
                <TabsTrigger value="fixed">固定費</TabsTrigger>
                <TabsTrigger value="accounts">銀行口座</TabsTrigger>
              </TabsList>
              <TabsContent value="contracts"><FacilitiesContracts embedded /></TabsContent>
              <TabsContent value="fixed"><BusinessFixedCosts embedded /></TabsContent>
              <TabsContent value="accounts"><BusinessBankAccounts embedded /></TabsContent>
            </Tabs>
          </TabsContent>
          {/* 業務フロー：以前の /hp/business-flow。業務の手順をナレッジの中で確認する */}
          <TabsContent value="flows">{tab === "flows" && <BusinessFlow embedded />}</TabsContent>
          <TabsContent value="rooms"><FacilitiesEquipment embedded /></TabsContent>
          <TabsContent value="orders"><PurchaseOrders embedded /></TabsContent>
          <TabsContent value="images">{tab === "images" && <ImageStock embedded />}</TabsContent>
        </Tabs>
      </div>
    </AdminPageShell>
  );
}
