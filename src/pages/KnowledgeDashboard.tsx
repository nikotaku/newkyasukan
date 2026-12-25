import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import FacilitiesEquipment from "./FacilitiesEquipment";
import { AdminPageShell } from "@/components/AdminPageShell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { KnowledgeOverview } from "@/components/knowledge/KnowledgeOverview";
import { ContractHoldersPanel } from "@/components/knowledge/ContractHoldersPanel";
import { UtilityKnowledgeArticles } from "@/components/knowledge/UtilityKnowledgeArticles";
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

// 「契約・お金」の中の5つのサブタブ（2026-12-25 に 契約／固定費／銀行口座 の3つから再編）
const MONEY_SECTIONS = [
  { value: "realestate", label: "不動産" },
  { value: "utilities", label: "水道光熱費" },
  { value: "name", label: "名義" },
  { value: "ads", label: "広告" },
  { value: "accounts", label: "銀行口座" },
] as const;
type MoneySection = (typeof MONEY_SECTIONS)[number]["value"];

// 以前の ?section=contracts / fixed / accounts や ?tab=money からの遷移もエラーにせず開く
const MONEY_SECTION_ALIASES: Record<string, MoneySection> = {
  realestate: "realestate",
  utilities: "utilities",
  name: "name",
  holders: "name",
  ads: "ads",
  accounts: "accounts",
  contracts: "realestate",
  fixed: "realestate",
};

export default function KnowledgeDashboard() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const tab = requested === "money" ? "contracts" : requested === "templates" ? "knowledge" : TABS.some((item) => item.value === requested) ? requested! : "overview";

  const rawSection = params.has("account") ? "accounts" : params.get("section");
  const section: MoneySection = MONEY_SECTION_ALIASES[rawSection ?? ""] ?? "realestate";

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
            <Tabs value={section} onValueChange={(next) => { setParams({ tab: "contracts", section: next }); window.scrollTo({ top: 0 }); }}>
              <TabsList aria-label="契約・お金の分類" className="mb-4 flex h-auto w-full justify-start overflow-x-auto">
                {MONEY_SECTIONS.map((item) => (
                  <TabsTrigger key={item.value} value={item.value} className="shrink-0">{item.label}</TabsTrigger>
                ))}
              </TabsList>
              <TabsContent value="realestate">
                <div className="space-y-8">
                  <FacilitiesContracts
                    embedded
                    category="realestate"
                    presetTag="賃貸"
                    title="不動産の契約"
                    description="賃貸・物件の契約"
                    emptyMessage="不動産の契約はまだありません。「新規追加」で追加できます。"
                    includeOtherFallback
                  />
                  <BusinessFixedCosts
                    embedded
                    category="realestate"
                    title="不動産の固定費"
                    subtitle="家賃など、不動産にまつわる毎月の固定費"
                  />
                </div>
              </TabsContent>
              <TabsContent value="utilities">
                <div className="space-y-8">
                  <div>
                    <UtilityKnowledgeArticles onOpen={openTab} />
                    <FacilitiesContracts
                      embedded
                      category="utilities"
                      presetTag="光熱費"
                      title="水道光熱費の契約"
                      description="電気・ガス・水道の契約"
                      emptyMessage="水道光熱費の契約はまだありません。「新規追加」で追加できます。"
                      includeOtherFallback
                    />
                  </div>
                  <BusinessFixedCosts
                    embedded
                    category="utilities"
                    title="水道光熱費の固定費"
                    subtitle="電気・ガス・水道の毎月の支払い"
                  />
                </div>
              </TabsContent>
              <TabsContent value="name">
                <div className="space-y-8">
                  <ContractHoldersPanel />
                  <FacilitiesContracts
                    embedded
                    category="name"
                    presetTag="名義"
                    title="名義の契約"
                    description="契約タグ「名義」が付いた契約・名義変更の記録"
                    emptyMessage="名義タグの契約はまだありません。「新規追加」で追加できます。"
                  />
                </div>
              </TabsContent>
              <TabsContent value="ads">
                <div className="space-y-8">
                  <FacilitiesContracts
                    embedded
                    category="ads"
                    presetTag="掲載サイト"
                    title="広告の契約"
                    description="掲載サイト・広告の契約"
                    emptyMessage="広告（掲載サイト）の契約はまだありません。「新規追加」で追加できます。"
                    includeOtherFallback
                  />
                  <BusinessFixedCosts
                    embedded
                    category="ads"
                    title="広告の固定費"
                    subtitle="掲載サイト・広告の毎月の費用"
                  />
                </div>
              </TabsContent>
              <TabsContent value="accounts">
                <BusinessBankAccounts embedded />
              </TabsContent>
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
