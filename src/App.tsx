import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Component, ReactNode } from "react";
import { useGlobalHalfWidth } from "@/hooks/useGlobalHalfWidth";
import { StoreProvider } from "@/hooks/useStore";

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 32, fontFamily: "sans-serif" }}>
          <h1 style={{ color: "#c00" }}>アプリ読み込みエラー</h1>
          <pre style={{ background: "#f5f5f5", padding: 16, overflow: "auto", fontSize: 13 }}>
            {(this.state.error as Error).message}
            {"\n"}
            {(this.state.error as Error).stack}
          </pre>
          <button onClick={() => window.location.reload()} style={{ marginTop: 16, padding: "8px 16px" }}>
            再読み込み
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
import Staff from "./pages/Staff";
import Shift from "./pages/Shift";
import ShiftSubmission from "./pages/ShiftSubmission";
import Customers from "./pages/Customers";
import Report from "./pages/Report";
import Salary from "./pages/Salary";
import Settings from "./pages/Settings";
import Pricing from "./pages/PricingManagement";
import Auth from "./pages/Auth";
import NotFound from "./pages/NotFound";
import TherapistPortal from "./pages/TherapistPortal";
import TherapistShiftRedirect from "./pages/TherapistShiftRedirect";
import PublicSchedule from "./pages/public/Schedule";
import PublicToday from "./pages/public/Today";
import LiffBooking from "./pages/public/LiffBooking";
import StoreTop from "./pages/public/StoreTop";
import PublicCasts from "./pages/public/Casts";
import PublicCastDetail from "./pages/public/CastDetail";
import PublicCastDiary from "./pages/public/CastDiary";
import PublicPricing from "./pages/public/Pricing";
import PublicSystem from "./pages/public/System";
import PublicAccess from "./pages/public/Access";
import PublicLinks from "./pages/public/Links";
import ReservationGuide from "./pages/public/ReservationGuide";
import CastBannerRender from "./pages/public/CastBannerRender";
import BlogIndex from "./pages/public/BlogIndex";
import BlogArticle from "./pages/public/BlogArticle";
import PublicTimeline from "./pages/public/Timeline";
import NotionPageView from "./pages/NotionPageView";
import BookingReservation from "./pages/public/BookingReservation";
import Agreement from "./pages/Agreement";
import RoomSettings from "./pages/RoomSettings";
import SchedulePage from "./pages/Schedule";
import MonthlyShift from "./pages/MonthlyShift";
import SyncStatus from "./pages/SyncStatus";
import HpDashboard from "./pages/HpDashboard";
import HpKpiGoals from "./pages/HpKpiGoals";
import SalesCustomerInfo from "./pages/SalesCustomerInfo";
import SalesTherapistBreakdown from "./pages/SalesTherapistBreakdown";
import SalesAdvertisingCost from "./pages/SalesAdvertisingCost";
import TherapistDashboard from "./pages/TherapistDashboard";
import SettingsDashboard from "./pages/SettingsDashboard";
import SystemSMS from "./pages/SystemSMS";
import SystemSMSAuto from "./pages/SystemSMSAuto";
import TherapistCheckout from "./pages/TherapistCheckout";
import TherapistCleaningReport from "./pages/TherapistCleaningReport";
import TherapistDrainCheckRedirect from "./pages/TherapistDrainCheckRedirect";
import SNSDatabase from "./pages/SNSDatabase";
import TherapistMyPage from "./pages/TherapistMyPage";
import CustomerDatabase from "./pages/CustomerDatabase";
import FacilitiesRooms from "./pages/FacilitiesRooms";
import FacilitiesContractDetail from "./pages/FacilitiesContractDetail";
import FacilitiesEquipment from "./pages/FacilitiesEquipment";
import CastImport from "./pages/CastImport";
import ReservationImport from "./pages/ReservationImport";
import CustomerImport from "./pages/CustomerImport";
import SalesClosing from "./pages/SalesClosing";
import AnalyticsDashboard from "./pages/AnalyticsDashboard";
import KpiDashboard from "./pages/KpiDashboard";
import { AnalyticsTabRedirect } from "./components/marketing/AnalyticsTabRedirect";
import PromotionSchedule from "./pages/PromotionSchedule";
import Tasks from "./pages/Tasks";
import SmsInbox from "./pages/SmsInbox";
import LineInbox from "./pages/LineInbox";
import TherapistNotices from "./pages/TherapistNotices";
import KnowledgeDashboard from "./pages/KnowledgeDashboard";
import AdminNotices from "./pages/AdminNotices";
import TherapistManualAdmin from "./pages/TherapistManualAdmin";
import Bios from "./pages/Bios";
import CtiCalls from "./pages/CtiCalls";
import CustomerDetail from "./pages/CustomerDetail";
import CastPostManagement from "./pages/CastPostManagement";
import TherapistPostPage from "./pages/TherapistPostPage";
import SalesDashboard, { SalesTabRedirect } from "./pages/SalesDashboard";
import SalesData from "./pages/SalesData";
import ScheduleDashboard from "./pages/ScheduleDashboard";
import { ScheduleTabRedirect } from "./components/schedule/ScheduleTabRedirect";
import PanelPhotoManual from "./pages/PanelPhotoManual";
import CustomerServiceManual from "./pages/CustomerServiceManual";
import ZenryokuBookManual from "./pages/ZenryokuBookManual";
import RecruitmentCriteria from "./pages/RecruitmentCriteria";
import RecruitTalk from "./pages/RecruitTalk";
import RecruitScout from "./pages/RecruitScout";
import EstamaScout from "./pages/EstamaScout";
import ScoutInvitePage from "./pages/public/ScoutInvite";
import RecruitLpAnalytics from "./pages/RecruitLpAnalytics";
import InterviewGuide from "./pages/InterviewGuide";
import PaymentManagement from "./pages/PaymentManagement";
import Education from "./pages/Education";
import ProductLP from "./pages/public/ProductLP";
import Survey from "./pages/public/Survey";
import CustomerReview from "./pages/public/CustomerReview";
import Voice from "./pages/public/Voice";
import ReviewMaker from "./pages/public/ReviewMaker";
import CastBooking from "./pages/public/CastBooking";
import KeikaBooking from "./pages/public/KeikaBooking";
import SurveysAdmin from "./pages/SurveysAdmin";
import ReviewsAdmin from "./pages/ReviewsAdmin";
import Campaigns from "./pages/public/Campaigns";
import DispatchRegistration from "./pages/public/DispatchRegistration";
import CastContract from "./pages/CastContract";
import NewsletterUnsubscribe from "./pages/public/NewsletterUnsubscribe";
import DispatchRegistrationAdmin from "./pages/DispatchRegistrationAdmin";
import { PublicSeo } from "@/components/public/PublicSeo";
import { AvailabilityPopup } from "@/components/public/AvailabilityPopup";
import { BackendDownNotice } from "@/components/BackendDownNotice";

const queryClient = new QueryClient();

const App = () => {
  useGlobalHalfWidth();
  return (
  <ErrorBoundary>
  <QueryClientProvider client={queryClient}>
    <StoreProvider>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BackendDownNotice />
      <BrowserRouter>
        <Routes>
          {/* Public Pages */}
          <Route path="/" element={<StoreTop />} />
          <Route path="/schedule" element={<PublicSchedule />} />
          <Route path="/today" element={<PublicToday />} />
          <Route path="/liff/booking" element={<LiffBooking />} />
          <Route path="/casts" element={<PublicCasts />} />
          <Route path="/casts/:id" element={<PublicCastDetail />} />
          <Route path="/casts/:id/diary" element={<PublicCastDiary />} />
          <Route path="/campaigns" element={<Campaigns />} />
          <Route path="/timeline" element={<PublicTimeline />} />
          <Route path="/pricing" element={<PublicPricing />} />
          <Route path="/system" element={<PublicSystem />} />
          <Route path="/access" element={<PublicAccess />} />
          <Route path="/links" element={<PublicLinks />} />
          <Route path="/g/:token" element={<ReservationGuide />} />
          <Route path="/banner-render" element={<CastBannerRender />} />
          <Route path="/blog" element={<BlogIndex />} />
          <Route path="/blog/:slug" element={<BlogArticle />} />
          <Route path="/booking" element={<BookingReservation />} />
          <Route path="/page/:slug" element={<NotionPageView />} />
          <Route path="/lp" element={<ProductLP />} />
          <Route path="/survey" element={<Survey />} />
          <Route path="/review" element={<CustomerReview />} />
          <Route path="/review-maker" element={<ReviewMaker />} />
          <Route path="/book/keika" element={<KeikaBooking />} />
          <Route path="/book/:castId" element={<CastBooking />} />
          <Route path="/r/:castKey" element={<CastBooking />} />
          <Route path="/haru" element={<Navigate to="/r/4b2fc0c8" replace />} />
          {/* エステ魂の「公式ホームページ」欄用の短縮URL。vercel.json の /e リダイレクトが効かない経路
              （Cloudflareの中継が全ページを /api/spa に置き換えて呼ぶ）でも、店舗トップへタグ付きで送る */}
          <Route path="/e" element={<Navigate to="/?utm_source=estama&utm_medium=portal&utm_campaign=shop_profile" replace />} />
          <Route path="/voice" element={<Voice />} />
          <Route path="/newsletter/unsubscribe" element={<NewsletterUnsubscribe />} />
          <Route path="/dispatch-registration/:token" element={<DispatchRegistration />} />
          {/* 業務委託契約書の電子署名（キャスト用・未ログイン。UUIDトークンは Edge Function cast-contract で確かめる） */}
          <Route path="/cast-contract/:token" element={<CastContract />} />
          
          {/* Admin/Staff Pages */}
          <Route path="/login" element={<Auth />} />
          {/* 管理画面（OS）のトップはスケジュールダッシュボード。公開HPの / はそのまま（StoreTop） */}
          <Route path="/dashboard" element={<Navigate to="/schedule-dashboard" replace />} />
          <Route path="/schedule-dashboard" element={<ScheduleDashboard />} />
          <Route path="/admin-schedule" element={<SchedulePage />} />
          <Route path="/schedule/monthly-shift" element={<MonthlyShift />} />
          <Route path="/sync-status" element={<SyncStatus />} />
          {/* 以前のURLはスケジュールダッシュボードの該当タブへ（予約一覧は以前のWEB予約受付を引き継いだ） */}
          <Route path="/schedule/web-bookings" element={<ScheduleTabRedirect tab="reservations" />} />
          <Route path="/schedule/reservations-list" element={<ScheduleTabRedirect tab="reservations" source="staff" />} />
          <Route path="/schedule/estama-sync-history" element={<ScheduleTabRedirect tab="estama" />} />
          {/* 空き枠のタブは2026-12-11に削除したので、以前のURLは予約表（スケジュール）を開く */}
          <Route path="/schedule/available-slots" element={<Navigate to="/schedule-dashboard" replace />} />
          <Route path="/therapists/dashboard" element={<TherapistDashboard />} />
          <Route path="/staff" element={<Staff />} />
          <Route path="/staff/dispatch-registration" element={<DispatchRegistrationAdmin />} />
          <Route path="/shift" element={<Shift />} />
          <Route path="/shift/submission" element={<ShiftSubmission />} />
          <Route path="/reservations" element={<ScheduleTabRedirect tab="reservations" source="staff" />} />
          <Route path="/customers" element={<Customers />} />
          <Route path="/agreement" element={<Agreement />} />
          <Route path="/rooms" element={<RoomSettings />} />
          <Route path="/design" element={<Navigate to="/hp/dashboard?tab=banners" replace />} />
          <Route path="/hp/blog" element={<Navigate to="/hp/dashboard?tab=blog" replace />} />
          <Route path="/hp/dashboard" element={<HpDashboard />} />
          <Route path="/hp/article-creation" element={<Navigate to="/hp/dashboard?tab=news" replace />} />
          {/* 業務フローはナレッジダッシュボードの「業務フロー」タブへ移した（2026-12-11）。旧URLは転送する */}
          <Route path="/hp/business-flow" element={<Navigate to="/knowledge/dashboard?tab=flows" replace />} />
          <Route path="/business-flow" element={<Navigate to="/knowledge/dashboard?tab=flows" replace />} />
          <Route path="/hp/top-banners" element={<Navigate to="/hp/dashboard?tab=banners" replace />} />
          <Route path="/hp/kpi-goals" element={<Navigate to="/kpi/dashboard?tab=goals" replace />} />
          <Route path="/hp/store-info" element={<Navigate to="/hp/dashboard?tab=store" replace />} />
          <Route path="/hp/sns-links" element={<Navigate to="/hp/dashboard?tab=sns" replace />} />
          {/* X運用表は媒体攻略の「X運用」タブへ移した（2026-12-11）。旧URLは転送する */}
          <Route path="/hp/x-operations" element={<Navigate to="/analytics/dashboard?tab=x" replace />} />
          <Route path="/x-operations" element={<Navigate to="/analytics/dashboard?tab=x" replace />} />
          <Route path="/hp/recommended-menu" element={<Navigate to="/hp/dashboard?tab=banners" replace />} />
          <Route path="/report" element={<Report />} />
          <Route path="/salary" element={<Salary />} />
          <Route path="/pricing-management" element={<Pricing />} />
          <Route path="/shop" element={<Settings />} />
          <Route path="/expenses" element={<SalesTabRedirect tab="expense-list" />} />
          <Route path="/board" element={<Navigate to="/hp/dashboard" replace />} />
          <Route path="/admin-notices" element={<AdminNotices />} />
          <Route path="/knowledge/dashboard" element={<KnowledgeDashboard />} />
          <Route path="/knowledge" element={<Navigate to="/knowledge/dashboard?tab=knowledge" replace />} />
          <Route path="/knowledge/passwords" element={<Navigate to="/knowledge/dashboard?tab=passwords" replace />} />
          <Route path="/templates" element={<Navigate to="/knowledge/dashboard?tab=templates" replace />} />
          <Route path="/image-stock" element={<Navigate to="/knowledge/dashboard?tab=images" replace />} />
          {/* 媒体攻略・問い合わせ集計は「アナリティクスダッシュボード」にまとめた（2026-12-11）。旧URLは各タブへ転送する */}
          <Route path="/analytics/dashboard" element={<AnalyticsDashboard />} />
          <Route path="/marketing/media" element={<AnalyticsTabRedirect tab="media" />} />
          <Route path="/media-strategy" element={<AnalyticsTabRedirect tab="media" />} />
          <Route path="/marketing/o2" element={<Navigate to="/education?tab=media" replace />} />
          <Route path="/promotion-schedule" element={<PromotionSchedule />} />
          <Route path="/inquiry-stats" element={<AnalyticsTabRedirect tab="inquiry" />} />
          <Route path="/cti-calls" element={<CtiCalls />} />
          <Route path="/sales" element={<SalesDashboard />} />
          {/* KPI・目標（重要KPI・KPI目標・売上目標）は「KPI管理」のタブにまとめた（2026-12-12） */}
          <Route path="/kpi/dashboard" element={<KpiDashboard />} />
          <Route path="/sales/data" element={<SalesData />} />
          <Route path="/sales/customer-info" element={<SalesCustomerInfo />} />
          <Route path="/sales/closing" element={<SalesClosing />} />
          <Route path="/sales/therapist-breakdown" element={<SalesTherapistBreakdown />} />
          <Route path="/sales/price-analysis" element={<SalesTabRedirect tab="price" />} />
          <Route path="/sales/monthly-sales" element={<SalesTabRedirect tab="monthly" />} />
          <Route path="/sales/daily-sales" element={<SalesTabRedirect tab="daily" />} />
          <Route path="/sales/monthly-closing" element={<SalesTabRedirect tab="closing" />} />
          <Route path="/sales/pending-reports" element={<SalesTabRedirect tab="pending" />} />
          <Route path="/sales/deduction-summary" element={<SalesTabRedirect tab="deduction" />} />
          <Route path="/sales/card-sales" element={<SalesTabRedirect tab="card" />} />
          <Route path="/sales/paypay-sales" element={<SalesTabRedirect tab="paypay" />} />
          <Route path="/sales/advertising-cost" element={<SalesAdvertisingCost />} />
          <Route path="/sales/referral-fees" element={<SalesTabRedirect tab="referral" />} />
          <Route path="/sales/monthly-target" element={<Navigate to="/kpi/dashboard?tab=monthly-target" replace />} />
          <Route path="/sales/daily-target" element={<Navigate to="/kpi/dashboard?tab=daily-target" replace />} />
          <Route path="/sales/expense-input" element={<SalesTabRedirect tab="expense-input" />} />
          {/* システムの設定は設定ダッシュボード（/system/dashboard?tab=…）にまとめた。以前のURLは該当のタブへ */}
          <Route path="/system/dashboard" element={<SettingsDashboard />} />
          <Route path="/system/rate-master" element={<Navigate to="/system/dashboard?tab=all" replace />} />
          <Route path="/system/courses" element={<Navigate to="/system/dashboard?tab=course" replace />} />
          <Route path="/system/options" element={<Navigate to="/system/dashboard?tab=option" replace />} />
          <Route path="/system/discounts" element={<Navigate to="/system/dashboard?tab=discount" replace />} />
          <Route path="/system/payment-methods" element={<Navigate to="/system/dashboard?tab=payment" replace />} />
          <Route path="/system/deductions" element={<Navigate to="/system/dashboard?tab=deduction" replace />} />
          <Route path="/system/allowances" element={<Navigate to="/system/dashboard?tab=allowance" replace />} />
          <Route path="/system/referral-rewards" element={<Navigate to="/system/dashboard?tab=referral" replace />} />
          <Route path="/system/sms" element={<SystemSMS />} />
          <Route path="/system/sms-auto" element={<SystemSMSAuto />} />
          <Route path="/system/page-content" element={<Navigate to="/system/dashboard?tab=page" replace />} />
          <Route path="/database/knowledge/sns" element={<SNSDatabase />} />
          <Route path="/database/therapist/mypage" element={<TherapistMyPage />} />
          <Route path="/database/customers" element={<CustomerDatabase />} />
          <Route path="/database/customers/:id" element={<CustomerDetail />} />
          <Route path="/database/surveys" element={<SurveysAdmin />} />
          <Route path="/database/reviews" element={<ReviewsAdmin />} />
          <Route path="/facilities/rooms" element={<FacilitiesRooms />} />
          <Route path="/facilities/contracts" element={<Navigate to="/knowledge/dashboard?tab=contracts" replace />} />
          <Route path="/facilities/contracts/:id" element={<FacilitiesContractDetail />} />
          <Route path="/facilities/equipment" element={<FacilitiesEquipment />} />
          <Route path="/admin/import-casts" element={<CastImport />} />
          <Route path="/admin/import-reservations" element={<ReservationImport />} />
          <Route path="/admin/import-customers" element={<CustomerImport />} />
          
          {/* Therapist Portal - Token-based access */}
          <Route path="/therapist/:token" element={<TherapistPortal />} />
          <Route path="/therapist/:token/shift" element={<TherapistShiftRedirect />} />
          <Route path="/therapist/:token/checkout" element={<TherapistCheckout />} />
          <Route path="/therapist/:token/cleaning-report" element={<TherapistCleaningReport />} />
          <Route path="/therapist/:token/drain-check" element={<TherapistDrainCheckRedirect />} />
          <Route path="/therapist/:token/posts" element={<TherapistPostPage />} />
          <Route path="/post-management" element={<CastPostManagement />} />
          <Route path="/tasks" element={<Tasks />} />
          <Route path="/sms" element={<SmsInbox />} />
          <Route path="/line-inbox" element={<LineInbox />} />
          <Route path="/settings/notifications" element={<Navigate to="/system/dashboard?tab=notifications" replace />} />
          <Route path="/settings/phone" element={<Navigate to="/system/dashboard?tab=phone" replace />} />
          <Route path="/bios" element={<Bios />} />
          <Route path="/panel-manual" element={<PanelPhotoManual />} />
          <Route path="/service-manual" element={<CustomerServiceManual />} />
          <Route path="/zenryoku-book" element={<ZenryokuBookManual />} />
          <Route path="/recruitment-criteria" element={<RecruitmentCriteria />} />
          <Route path="/recruit-talk" element={<RecruitTalk />} />
          <Route path="/recruit-scout" element={<RecruitScout />} />
          <Route path="/recruit/estama-scout" element={<EstamaScout />} />
          <Route path="/invite" element={<ScoutInvitePage />} />
          <Route path="/marketing/recruit-lp" element={<RecruitLpAnalytics />} />
          <Route path="/interview" element={<InterviewGuide />} />
          <Route path="/education" element={<Education />} />
          <Route path="/therapist-notices" element={<TherapistNotices />} />
          <Route path="/therapist-manual" element={<TherapistManualAdmin />} />

          {/* 以前の「引き継ぎセンター」はナレッジダッシュボードのタブへ */}
          <Route path="/business-continuity" element={<Navigate to="/knowledge/dashboard" replace />} />
          <Route path="/business-continuity/vendors" element={<Navigate to="/knowledge/dashboard?tab=contracts" replace />} />
          <Route path="/business-continuity/logins" element={<Navigate to="/knowledge/dashboard?tab=passwords" replace />} />
          <Route path="/business-continuity/fixed-costs" element={<Navigate to="/knowledge/dashboard?tab=contracts&section=fixed" replace />} />
          <Route path="/business-continuity/bank-accounts" element={<Navigate to="/knowledge/dashboard?tab=contracts&section=accounts" replace />} />
          <Route path="/payments" element={<SalesTabRedirect tab="payments" />} />
          <Route path="/business-continuity/contracts" element={<Navigate to="/knowledge/dashboard?tab=contracts" replace />} />
          <Route path="/purchase-orders" element={<Navigate to="/knowledge/dashboard?tab=orders" replace />} />

          {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
          <Route path="*" element={<NotFound />} />
        </Routes>
        <AvailabilityPopup />
        <PublicSeo />
      </BrowserRouter>
    </TooltipProvider>
    </StoreProvider>
  </QueryClientProvider>
  </ErrorBoundary>
  );
};

export default App;
