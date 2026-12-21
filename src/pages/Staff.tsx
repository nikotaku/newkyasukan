import { r2Storage } from "@/lib/r2Storage";
import { useState, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { addMonths, format } from "date-fns";
import { monthActual, type GoalReservation } from "@/lib/castGoals";
import { castSalaryForMonth, unclearedCompletedCount, type CastClearanceRow } from "@/lib/castSalary";
import { Plus, Edit, Trash2, Search, Filter, Camera, Clock, TrendingUp, Sparkles, Loader2, Link as LinkIcon, Copy, Eye, EyeOff, GripVertical, FileUp, X, ChevronDown, ChevronRight, ExternalLink, Bot, AlertTriangle, Archive, ArchiveRestore } from "lucide-react";
import { driveImgUrl } from "@/lib/drive";
import { StorageImage } from "@/components/StorageImage";
import { uploadImageWithVariants } from "@/lib/castPhotoUpload";
import { ImportModal } from "@/components/ImportModal";
import { EstamaImportModal, type EstamaProfileData } from "@/components/EstamaImportModal";
import { EstamaAutomationModal } from "@/components/EstamaAutomationModal";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Sidebar } from "@/components/Sidebar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { PhotoEditorDialog } from "@/components/staff/PhotoEditorDialog";
import { CastPhotoReviewPanel } from "@/components/staff/CastPhotoReviewPanel";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { useAdminStore } from "@/hooks/useAdminStore";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { getEstamaJobStatus, runEstamaCastAutomation, startEstamaCastAutomation, startEstamaProfileSync, type EstamaJobStatus } from "@/lib/estamaAutomation";
import { getCastBookingUrl, getCustomDomainBaseUrl } from "@/lib/bookingUrl";
import O2Management from "@/pages/O2Management";
import { CastBannerAssetsEditor } from "@/components/CastBannerAssetsEditor";
import { CastPromotionPhotosButton, CastPromotionPhotosDialog, CastPromotionPhotosPanel, type PromotionPhotoCast } from "@/components/staff/CastPromotionPhotos";
import { promotionPhotoCount } from "@/lib/castPromotionPhotos";
import { CAST_PROFILE_ITEMS, castAdminLabel, castProfileCompletion, isStageNamePending, PENDING_STAGE_NAME } from "@/lib/castProfileCompletion";
import { estamaFingerprint, estamaProfileCompletion, type EstamaConfirmation, type EstamaFingerprint } from "@/lib/estamaProfileCompletion";
import { ENKA_ROOMS } from "@/lib/storeRooms";
import { CastMissingFields } from "@/components/staff/CastMissingFields";
import { CastProfileSubmissions } from "@/components/staff/CastProfileSubmissions";
import { CastPhotoSubmissions } from "@/components/staff/CastPhotoSubmissions";
import { CastContractsPanel } from "@/components/staff/CastContractsPanel";
import { PHOTO_SUBMISSIONS_QUERY_KEY, usePendingPhotoSubmissions } from "@/hooks/usePendingPhotoSubmissions";
import { CastTitlePicker } from "@/components/staff/CastTitlePicker";
import { CAST_TITLE_PICKS_KEY, readTitlePicks, withTitlePicks } from "@/lib/castTitleIdeas";
import { AI_GENERATION_ENABLED } from "@/lib/aiFeatures";

const THERAPIST_FEATURES = [
  "新人", "経験豊富", "業界未経験", "施術上手", "上品", "甘えん坊", "おとなしい", "おっとり",
  "明るい", "優しい", "努力家", "礼儀正しい", "清楚系", "天然系", "セクシー系", "お姉様系",
  "お嬢様系", "ギャル系", "美人系", "熟女系", "かわいい系", "アイドル系", "癒し系", "妹系",
  "モデル体型", "小柄", "色白肌",
];

const MAX_FEATURES = 4;

// エステ魂の「特徴」チェックボックス: ラベル → value(id) マップ
const ESTAMA_FEATURE_MAP: Record<string, string> = {
  "新人": "1", "経験豊富": "2", "業界未経験": "3", "施術上手": "28", "上品": "25",
  "甘えん坊": "4", "おとなしい": "5", "おっとり": "7", "明るい": "8", "優しい": "32",
  "努力家": "30", "礼儀正しい": "27", "清楚系": "9", "天然系": "10", "セクシー系": "11",
  "お姉様系": "12", "お嬢様系": "29", "ギャル系": "19", "美人系": "20", "熟女系": "21",
  "かわいい系": "22", "アイドル系": "24", "癒し系": "23", "妹系": "26",
  "モデル体型": "16", "小柄": "31", "色白肌": "18",
};

// 一度だけブックマークバーに登録する固定ブックマークレット。
// クリップボードのキャストデータ(JSON)を読み取り、エステ魂のフォームへ自動入力する。
const ESTAMA_BOOKMARKLET = `javascript:(function(){function go(D){function fire(el){el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));el.dispatchEvent(new Event('keyup',{bubbles:true}));}function setSel(sel,val){if(val==null||val==='')return;var el=document.querySelector(sel);if(el){el.value=val;fire(el);}}setSel('#Name',D.name);setSel('#Description',D.description);setSel('#CastPr',D.cast_pr);setSel('[name=experience]',D.experience);setSel('[name=age]',D.age);setSel('[name=tall]',D.tall);setSel('[name=size_w]',D.size_w);setSel('[name=size_h]',D.size_h);setSel('[name=blood]',D.blood);setSel('#ForteProcedure',D.forte_procedure);setSel('#Food',D.food);setSel('#ManLikeType',D.man_like_type);setSel('#LikeTalent',D.like_talent);setSel('#Holiday',D.holiday);setSel('#Vogue',D.vogue);setSel('#Blog',D.blog);setSel('#Twitter',D.twitter);setSel('#Instagram',D.instagram);setSel('[name=size_b]',D.size_b);setTimeout(function(){setSel('[name=size_cup]',D.size_cup);},500);(D.types||[]).forEach(function(v){var c=document.getElementById('type_'+v);if(c&&!c.checked){c.checked=true;fire(c);}});var photos=D.photos||[];var fi=[].slice.call(document.querySelectorAll('input[type=file]'));var done=0,fail=0;function rep(){if(done+fail<photos.length)return;alert('エスたま:「'+D.name+'」入力完了。写真'+done+'/'+photos.length+'枚。内容を確認して保存を押してください。');}if(!photos.length)rep();photos.forEach(function(u,i){var input=fi[i];if(!input){fail++;rep();return;}fetch(u).then(function(r){return r.blob();}).then(function(b){var ext=(b.type&&b.type.indexOf('png')>=0)?'png':'jpg';var f=new File([b],'photo'+(i+1)+'.'+ext,{type:b.type||'image/jpeg'});var dt=new DataTransfer();dt.items.add(f);input.files=dt.files;fire(input);done++;rep();}).catch(function(){fail++;rep();});});}if(location.hostname.indexOf('estama')<0){alert('エステ魂のセラピスト登録ページ(estama.jp/admin/cast_edit/)を開いてからクリックしてください。');return;}navigator.clipboard.readText().then(function(t){var D;try{D=JSON.parse(t);}catch(e){alert('クリップボードにデータがありません。先にキャスト管理で「エスたま」ボタンを押してください。');return;}if(!D||!D.__estama){alert('エスたまデータが見つかりません。先にキャスト管理で「エスたま」ボタンを押してください。');return;}go(D);}).catch(function(e){alert('クリップボードの読取りに失敗しました。ブラウザの許可ダイアログで「許可」を押してから、もう一度クリックしてください。');});})();`;

const CATEGORY_TAGS = ["ノーステータス", "入店手続き---面談予定", "入店手続き---講習予定", "在籍", "出稼ぎ"] as const;
const CATEGORY_TAB_TAGS = ["ノーステータス", "在籍", "出稼ぎ"] as const;
type CategoryTag = typeof CATEGORY_TAGS[number];

const CATEGORY_LABELS: Record<CategoryTag, { main: string; sub?: string }> = {
  "ノーステータス": { main: "ノーステータス" },
  "入店手続き---面談予定": { main: "入店手続き", sub: "面談予定" },
  "入店手続き---講習予定": { main: "入店手続き", sub: "講習予定" },
  "在籍": { main: "在籍" },
  "出稼ぎ": { main: "出稼ぎ" },
};

const LEVEL_TAGS = ["ビギナーズ", "スタンダード", "ソルジャー", "マスター"] as const;
type LevelTag = typeof LEVEL_TAGS[number];

const LEVEL_BADGES: Record<LevelTag, { icon: string; className: string }> = {
  "ビギナーズ": { icon: "🌱", className: "bg-emerald-100 text-emerald-700 border border-emerald-300" },
  "スタンダード": { icon: "🎖️", className: "bg-blue-100 text-blue-700 border border-blue-300" },
  "ソルジャー": { icon: "🔥", className: "bg-orange-100 text-orange-700 border border-orange-300" },
  "マスター": { icon: "👑", className: "bg-gradient-to-r from-amber-400 to-yellow-500 text-white shadow-sm" },
};

const ALL_SYSTEM_TAGS = [...CATEGORY_TAGS, ...LEVEL_TAGS] as readonly string[];

const THERAPIST_EXPERIENCE_OPTIONS = ["1年未満", "1〜3年", "3〜5年", "5年以上"];
const BLOOD_TYPES = ["A", "B", "O", "AB"];
const BUST_SIZES = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];

interface Cast {
  estamaConfirmation?: EstamaConfirmation | null;
  estamaFingerprint?: EstamaFingerprint | null;
  id: string;
  store_id: string;
  name: string;
  name_kana: string | null;
  real_name: string | null;
  name_en: string | null;
  type: string;
  status: string;
  photo: string | null;
  photos: string[] | null;
  profile: string | null;
  room: string | null;
  execution_date_start: string | null;
  execution_date_end: string | null;
  hp_notice: string | null;
  upload_check: string | null;
  x_account: string | null;
  message: string | null;
  line_url: string | null;
  litlink_url: string | null;
  o2_url: string | null;
  o2_login_url?: string | null;
  o2_login_email?: string | null;
  o2_login_id?: string | null;
  join_date: string;
  access_token?: string | null;
  therapist_years: number | null;
  therapist_experience: string | null;
  favorite_techniques: string | null;
  favorite_food: string | null;
  ideal_type: string | null;
  celebrity_lookalike: string | null;
  day_off_activities: string | null;
  hobbies: string | null;
  ideal_partner: string | null;
  follow_list: string | null;
  media_registration: string[] | null;
  marks: string[] | null;
  features: string[] | null;
  files: string[] | null;
  registration_sheet: string | null;
  format_type: string | null;
  recent_dispatch_details: string | null;
  memo: string | null;
  dispatch_status: string | null;
  repeat_scheduled: boolean | null;
  is_active: boolean;
  is_visible: boolean;
  estama_listed?: boolean | null;
  esuran_listed?: boolean | null;
  o2_created?: boolean | null;
  o2_linkage_requested?: boolean | null;
  x_created?: boolean | null;
  x_list_added?: boolean | null;
  x_ff_completed?: boolean | null;
  self_intro_tweeted?: boolean | null;
  display_order?: number;
  blood_type: string | null;
  height: number | null;
  weight: number | null;
  new_customer_max_minutes?: number | null;
  banner_images?: string[] | null;
  banner_copy?: string | null;
  banner_text?: unknown;
  bannerDraftDirty?: boolean;
  banner_enabled?: boolean | null;
  bust_size: string | null;
  shop_comment: string | null;
  therapist_comment: string | null;
  age: number | null;
  bust?: number | null;
  waist?: number | null;
  hip?: number | null;
  cup_size?: string | null;
  hometown: string | null;
  birth_date: string | null;
  body_size: string | null;
  enrollment_period: string | null;
  hobby: string | null;
  celebrity_like: string | null;
  uses_sns: boolean | null;
  blog_url: string | null;
  estama_profile_url?: string | null;
  skebiy_url: string | null;
  instagram_url: string | null;
  custom_fields: Record<string, string> | null;
  tags: string[] | null;
  customer_base_memo: string | null;
  referral_route: string | null;
  interview_sheet_url: string | null;
  referral_reward_id: string | null;
  profile_format: string | null;
  management_photos: string[] | null;
  promotion_photos?: string[] | null;
}

interface ReferralReward {
  id: string;
  name: string;
  amount: number;
}

export default function Staff() {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [casts, setCasts] = useState<Cast[]>([]);
  const [referralRewards, setReferralRewards] = useState<ReferralReward[]>([]);
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isEstamaImportOpen, setIsEstamaImportOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [editingCast, setEditingCast] = useState<Cast | null>(null);
  const [bannerBusy, setBannerBusy] = useState(false);
  // 一覧から開く宣伝用写真フォルダ（カードの中ではなく、一覧の外に1つ出す）
  const [promotionPhotoCast, setPromotionPhotoCast] = useState<PromotionPhotoCast | null>(null);
  const [mgmtProps, setMgmtProps] = useState<{ key: string; value: string }[]>([]);
  const [categoryTab, setCategoryTab] = useState<CategoryTag>("ノーステータス");
  const [archiveView, setArchiveView] = useState<"active" | "archived">("active");
  const [archiveUpdatingId, setArchiveUpdatingId] = useState<string | null>(null);
  const [showProfileDetail, setShowProfileDetail] = useState(true);
  // 編集画面のタブ（カードの「プロフィール ◯%」から開いたときは「未入力」）
  const [editTab, setEditTab] = useState("basic");
  const [showProfileDetailAdd, setShowProfileDetailAdd] = useState(true);
  const [loading, setLoading] = useState(true);
  const [generatingContent, setGeneratingContent] = useState(false);
  const [generatingShopComment, setGeneratingShopComment] = useState(false);
  const [customTagInput, setCustomTagInput] = useState("");
  const [blogIconUrl, setBlogIconUrl] = useState("");
  const [skebiyIconUrl, setSkebiyIconUrl] = useState("");
  
  const emptyForm = {
    name: "",
    name_kana: "",
    real_name: "",
    name_en: "",
    type: "インルーム",
    room: "艶月",
    status: "offline",
    profile: "",
    photo: "",
    photos: [] as string[],
    blood_type: "",
    height: "" as string | number,
    weight: "" as string | number,
    bust_size: "",
    shop_comment: "",
    therapist_comment: "",
    features: [] as string[],
    therapist_experience: "",
    favorite_techniques: "",
    age: "" as string | number,
    hometown: "",
    birth_date: "",
    body_size: "",
    enrollment_period: "",
    favorite_food: "",
    ideal_type: "",
    celebrity_lookalike: "",
    day_off_activities: "",
    hobbies: "",
    ideal_partner: "",
    celebrity_like: "",
    uses_sns: false,
    hobby: "",
    blog_url: "",
    x_account: "",
    skebiy_url: "",
    instagram_url: "",
    estama_profile_url: "",
    estama_auto_register: true,
    therapist_years: 0,
    follow_list: "",
    media_registration: [] as string[],
    marks: [] as string[],
    files: [] as string[],
    registration_sheet: "",
    format_type: "",
    recent_dispatch_details: "",
    memo: "",
    dispatch_status: "none",
    repeat_scheduled: false,
    join_date: new Date().toLocaleDateString("sv-SE"),
  };
  // フォーム用の状態
  const [formData, setFormData] = useState({ ...emptyForm });
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [estamaDialogOpen, setEstamaDialogOpen] = useState(false);
  const [estamaScript, setEstamaScript] = useState("");
  const [estamaData, setEstamaData] = useState("");
  const [estamaCastName, setEstamaCastName] = useState("");
  const [estamaCopied, setEstamaCopied] = useState(false);
  const [estamaShowConsole, setEstamaShowConsole] = useState(false);
  const [estamaAutomationOpen, setEstamaAutomationOpen] = useState(false);
  // スマホ通知「エステ魂のログインが切れています」から開いたときは、エスたま自動化の画面を開く
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get("estama") !== "login") return;
    setEstamaAutomationOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete("estama");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  const [estamaRegisteringCastId, setEstamaRegisteringCastId] = useState<string | null>(null);
  const [addingCast, setAddingCast] = useState(false);
  const [newPhotoUrl, setNewPhotoUrl] = useState("");
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  // AIメモ登録
  const [memoText, setMemoText] = useState("");
  const [parsingMemo, setParsingMemo] = useState(false);
  const [memoMode, setMemoMode] = useState<"new" | "existing">("new");
  // AIメモ登録は普段は隠し、「⋯」のメニューから開く
  const [aiMemoOpen, setAiMemoOpen] = useState(false);
  const [memoTargetCastId, setMemoTargetCastId] = useState("");
  const castsFetchSequence = useRef(0);
  const dragCastId = useRef<string | null>(null);
  const dragPhotoIdxRef = useRef<number | null>(null);
  const addPhotoInputRef = useRef<HTMLInputElement>(null);
  const editPhotoInputRef = useRef<HTMLInputElement>(null);
  const interviewSheetInputRef = useRef<HTMLInputElement>(null);
  const managementPhotoInputRef = useRef<HTMLInputElement>(null);
  
  const { toast } = useToast();
  const { user, loading: authLoading, isAdmin } = useAuth();
  const { storeId, loading: storeLoading } = useAdminStore();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // マイページから届いた写真（ベル・お知らせと同じ）。編集ダイアログの写真タブでも確認済みにできる
  const { data: pendingPhotoSubmissions = [] } = usePendingPhotoSubmissions(storeId ?? undefined);
  const [reviewingCastPhotos, setReviewingCastPhotos] = useState(false);

  // 認証チェック
  useEffect(() => {
    if (!authLoading && !user) {
      navigate("/auth");
    }
  }, [user, authLoading, navigate]);

  // キャストデータを取得
  useEffect(() => {
    if (storeLoading || !user?.id) return;

    setLoading(true);
    fetchCasts();
    fetchReferralRewards();

    // リアルタイム更新を購読
    const channel = supabase
      .channel(`casts-changes-${storeId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'casts',
          filter: `store_id=eq.${storeId}`,
        },
        () => {
          fetchCasts();
        }
      )
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'external_cast_profiles', filter: `store_id=eq.${storeId}`,
      }, () => { void fetchCasts(); })
      .subscribe();

    // 同期の終了時にcasts自体が変わらない場合や、リアルタイム接続の切断中も更新する。
    const refresh = () => { if (document.visibilityState === "visible") void fetchCasts(); };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      castsFetchSequence.current += 1;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      supabase.removeChannel(channel);
    };
  }, [storeId, storeLoading, user?.id]);

  // 称号バッジマスタ（HP写真右上のバッジ）
  const [titleBadges, setTitleBadges] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    supabase.from("cast_title_badges" as any).select("id, label").eq("is_active", true)
      .order("display_order").then(({ data }) => setTitleBadges((data || []) as any));
  }, []);

  const fetchCasts = async () => {
    const sequence = ++castsFetchSequence.current;
    try {
      const [{ data, error }, tokensResult, profilesResult] = await Promise.all([
        supabase
          .from('casts_admin_safe')
          .select('*')
          .eq('store_id', storeId)
          .order('display_order', { ascending: true })
          .order('created_at', { ascending: false }),
        supabase.rpc('get_cast_access_tokens'),
        supabase.from("external_cast_profiles")
          .select("cast_id,sync_status,last_profile_hash,last_photo_hash,last_profile_sync_at,last_error")
          .eq("store_id", storeId).eq("provider", "estama"),
      ]);

      if (error) throw error;
      if (tokensResult.error) throw tokensResult.error;

      const tokenMap = new Map(
        (tokensResult.data || []).map((row) => [row.cast_id, row.access_token]),
      );
      // 確認結果を読めなかった場合も入力率だけで100%にはしない。
      if (profilesResult.error) console.error("Error fetching Estama confirmation:", profilesResult.error);
      const profiles = new Map((profilesResult.data || []).map((row) => [row.cast_id, row]));
      const nextCasts = await Promise.all((data || []).map(async (cast: Cast) => ({
        ...cast,
        access_token: tokenMap.get(cast.id) || null,
        estamaConfirmation: profiles.get(cast.id) || null,
        estamaFingerprint: await estamaFingerprint(cast).catch(() => null),
      }))) as Cast[];
      if (sequence !== castsFetchSequence.current) return;
      setCasts(nextCasts);
      setMemoTargetCastId((current) => current && !nextCasts.some((cast) => cast.id === current && cast.is_active)
        ? ""
        : current);
    } catch (error) {
      if (sequence !== castsFetchSequence.current) return;
      console.error('Error fetching casts:', error);
      toast({
        title: "エラー",
        description: "キャスト情報の取得に失敗しました",
        variant: "destructive",
      });
    } finally {
      if (sequence === castsFetchSequence.current) setLoading(false);
    }
  };

  const fetchReferralRewards = async () => {
    const { data } = await supabase
      .from('referral_rewards')
      .select('id, name, amount')
      .eq('store_id', storeId)
      .eq('is_active', true)
      .order('name');
    setReferralRewards((data || []) as ReferralReward[]);
  };

  const getCastCategory = (cast: Cast): CategoryTag => {
    if (!cast.tags || cast.tags.length === 0) return "ノーステータス";
    for (const tag of CATEGORY_TAGS) {
      if (cast.tags.includes(tag)) return tag;
    }
    return "ノーステータス";
  };

  const getCastLevel = (cast: Cast): LevelTag | null => {
    if (!cast.tags) return null;
    for (const tag of LEVEL_TAGS) {
      if (cast.tags.includes(tag)) return tag;
    }
    return null;
  };

  const isSbLinked = (cast: Cast) => Boolean(cast.referral_reward_id);

  const handleSetLevelTag = async (castId: string, level: LevelTag | "") => {
    const cast = casts.find(c => c.id === castId);
    if (!cast) return;
    const otherTags = (cast.tags || []).filter(t => !LEVEL_TAGS.includes(t as LevelTag));
    const newTags = level ? [...otherTags, level] : otherTags;
    setCasts(prev => prev.map(c => c.id === castId ? { ...c, tags: newTags } : c));
    setEditingCast(prev => prev && prev.id === castId ? { ...prev, tags: newTags } : prev);
    const { error } = await supabase.from('casts').update({ tags: newTags }).eq('id', castId);
    if (error) {
      toast({ title: "エラー", description: "レベルの更新に失敗しました", variant: "destructive" });
      fetchCasts();
    }
  };

  const activeCasts = casts.filter((cast) => cast.is_active);
  const statusCasts = casts.filter((cast) => cast.is_active === (archiveView === "active"));
  

  const categoryFilteredCasts = archiveView === "archived" ? statusCasts : activeCasts.filter(cast => getCastCategory(cast) === categoryTab);
  const missingSbCasts = archiveView === "active" ? categoryFilteredCasts.filter(cast => !isSbLinked(cast)) : [];

  const changeArchiveView = (view: "active" | "archived") => {
    setArchiveView(view);
    setDeleteConfirmId(null);
    setEditingCast(null);
    setIsEditDialogOpen(false);
  };

  const handleArchiveCast = async (cast: Cast) => {
    if (!isAdmin || archiveUpdatingId) return;
    const nextActive = !cast.is_active;
    const confirmation = nextActive
      ? `${cast.name}を在籍中に戻しますか？\n\n公開設定がオンの場合、公開ページ・予約候補にも再び表示されます。`
      : `${cast.name}をアーカイブしますか？\n\n新しい予約・シフト・投稿などの選択肢と公開ページには表示されなくなります。過去の予約・売上データは残ります。`;
    if (!window.confirm(confirmation)) return;

    setArchiveUpdatingId(cast.id);
    const { data, error } = await supabase
      .from("casts")
      .update({ is_active: nextActive })
      .eq("id", cast.id)
      .eq("store_id", cast.store_id)
      .select("id,is_active")
      .maybeSingle();
    setArchiveUpdatingId(null);

    if (error || !data || data.is_active !== nextActive) {
      toast({
        title: nextActive ? "在籍中に戻せませんでした" : "アーカイブできませんでした",
        variant: "destructive",
      });
      return;
    }

    setCasts((current) => current.map((item) => item.id === cast.id ? { ...item, is_active: nextActive } : item));
    if (!nextActive && memoTargetCastId === cast.id) setMemoTargetCastId("");
    setDeleteConfirmId(null);
    setEditingCast(null);
    setIsEditDialogOpen(false);
    setArchiveView(nextActive ? "active" : "archived");
    toast({ title: nextActive ? "在籍中に戻しました" : "アーカイブしました" });
  };

  // continueEditing: 仮登録のあと、そのまま「未入力」タブで続きを入れる
  const handleAddCast = async (continueEditing = false) => {
    if (!isAdmin) {
      toast({
        title: "権限エラー",
        description: "管理者のみキャストを追加できます",
        variant: "destructive",
      });
      return;
    }

    if (storeLoading) {
      toast({
        title: "店舗情報を確認中です",
        description: "少し待ってからもう一度登録してください",
      });
      return;
    }

    const stageName = formData.name.trim();
    if (!stageName && !formData.real_name.trim()) {
      toast({ title: "源氏名か本名を入れてください", description: "源氏名が決まっていなければ本名だけで登録できます", variant: "destructive" });
      return;
    }
    // 源氏名が未定の間はHPに出さない（DBトリガーでもそろえる）。エステ魂には「新人A」などの仮の名前で登録してIDで紐付ける
    const stageNamePending = isStageNamePending(stageName);
    const autoRegisterEstama = formData.estama_auto_register;

    setAddingCast(true);
    try {
      // Step 1: insert base fields
      const { data: inserted, error } = await supabase
        .from('casts')
        .insert([{
          store_id: storeId,
          name: stageNamePending ? PENDING_STAGE_NAME : stageName,
          join_date: formData.join_date || undefined,
          ...(stageNamePending ? { is_visible: false } : {}),
          type: formData.type,
          room: formData.room,
          status: formData.status,
          profile: formData.therapist_comment || formData.profile || null,
          photo: formData.photos[0] || null,
          photos: formData.photos.length > 0 ? formData.photos : null,
          x_account: formData.x_account || null,
          therapist_years: formData.therapist_years || null,
          favorite_techniques: formData.favorite_techniques || null,
          favorite_food: formData.favorite_food || null,
          ideal_partner: formData.ideal_partner || null,
          follow_list: formData.follow_list || null,
          media_registration: formData.media_registration.length > 0 ? formData.media_registration : null,
          marks: formData.marks.length > 0 ? formData.marks : null,
          files: formData.files.length > 0 ? formData.files : null,
          registration_sheet: formData.registration_sheet || null,
          format_type: formData.format_type || null,
          recent_dispatch_details: formData.recent_dispatch_details || null,
          memo: formData.memo || null,
          dispatch_status: formData.dispatch_status || 'none',
          repeat_scheduled: formData.repeat_scheduled || false,
          estama_auto_register: autoRegisterEstama,
        } as never])
        .select('id, store_id')
        .single();

      if (error) throw error;

      // Step 2: update new profile fields (silent fail if migration not run)
      if (inserted?.id) {
        const { error: profileError } = await supabase.from('casts').update({
          name_kana: formData.name_kana || null,
          real_name: formData.real_name || null,
          name_en: formData.name_en || null,
          blood_type: formData.blood_type || null,
          height: formData.height !== "" ? Number(formData.height) : null,
          weight: formData.weight !== "" ? Number(formData.weight) : null,
          bust_size: formData.bust_size || null,
          shop_comment: formData.shop_comment || null,
          therapist_comment: formData.therapist_comment || null,
          features: formData.features.length > 0 ? formData.features : null,
          therapist_experience: formData.therapist_experience || null,
          age: formData.age !== "" ? Number(formData.age) : null,
          hometown: formData.hometown || null,
          birth_date: formData.birth_date || null,
          body_size: formData.body_size || null,
          enrollment_period: formData.enrollment_period || null,
          favorite_food: formData.favorite_food || null,
          ideal_type: formData.ideal_type || null,
          celebrity_lookalike: formData.celebrity_lookalike || null,
          day_off_activities: formData.day_off_activities || null,
          hobbies: formData.hobbies || null,
          hobby: formData.hobby || null,
          celebrity_like: formData.celebrity_like || null,
          uses_sns: formData.uses_sns || false,
          blog_url: formData.blog_url || null,
          skebiy_url: formData.skebiy_url || null,
          instagram_url: formData.instagram_url || null,
          estama_profile_url: formData.estama_profile_url || null,
        }).eq('id', inserted.id);
        if (profileError) throw profileError;
      }

      // Realtime通知の有無に関係なく、登録結果を一覧へ確実に反映する。
      await fetchCasts();
      setArchiveView("active");
      setCategoryTab("ノーステータス");
      toast({
        title: "追加しました",
        description: stageNamePending
          ? "源氏名が決まったら名前を入れて、HPの表示とエスたま自動登録をオンにしてください"
          : "新しいセラピストが登録されました",
      });
      setIsAddDialogOpen(false);
      if (inserted?.id && continueEditing) {
        const { data: tokenRows } = await supabase.rpc('get_cast_access_tokens');
        const accessToken = (tokenRows || []).find((row) => row.cast_id === inserted.id)?.access_token ?? null;
        void handleEditCast({ id: inserted.id, access_token: accessToken } as Cast, "missing");
      }
      if (inserted?.id && autoRegisterEstama) {
        try {
          const result = await runEstamaCastAutomation({
            storeId: inserted.store_id,
            castId: inserted.id,
          });
          const completed = (result.results || []).some((item) => item.status === "completed");
          if (completed) toast({ title: "エスたまへ自動登録しました" });
          else if (result.queued) toast({ title: "エスたまへの自動登録を始めました", description: "数分で反映します（エスたま自動化履歴で確認できます）" });
          else toast({ title: "エスたま登録を待機中です", description: (result.results || [])[0]?.error || "自動化設定を確認してください" });
        } catch (automationError) {
          toast({
            title: "キャスカンへの追加は完了しました",
            description: `エスたま登録は待機中です：${automationError instanceof Error ? automationError.message : String(automationError)}`,
          });
        }
      }
      setFormData({ ...emptyForm });
    } catch (error: unknown) {
      console.error('Error adding cast:', error);
      toast({
        title: "エラー",
        description: error instanceof Error ? error.message : "キャストの追加に失敗しました",
        variant: "destructive",
      });
    } finally {
      setAddingCast(false);
    }
  };

  const handleEstamaProfileImported = (profile: EstamaProfileData) => {
    const photos = (profile.photos || []).filter(Boolean).slice(0, 6);
    const features = (profile.features || [])
      .filter((feature) => THERAPIST_FEATURES.includes(feature))
      .slice(0, MAX_FEATURES);
    const therapistExperience = THERAPIST_EXPERIENCE_OPTIONS.includes(profile.therapist_experience)
      ? profile.therapist_experience
      : "";

    setFormData({
      ...emptyForm,
      name: profile.name || "",
      age: profile.age ?? "",
      height: profile.height ?? "",
      body_size: profile.body_size || "",
      hometown: profile.hometown || "",
      bust_size: profile.cup_size || "",
      blood_type: profile.blood_type || "",
      therapist_experience: therapistExperience,
      favorite_techniques: profile.favorite_techniques || "",
      favorite_food: profile.favorite_food || "",
      ideal_type: profile.ideal_type || "",
      celebrity_lookalike: profile.celebrity_lookalike || "",
      day_off_activities: profile.day_off_activities || "",
      hobbies: profile.hobbies || "",
      therapist_comment: profile.therapist_comment || "",
      profile: profile.therapist_comment || "",
      shop_comment: profile.shop_comment || "",
      features,
      photos,
      photo: photos[0] || "",
      x_account: profile.x_account || "",
      instagram_url: profile.instagram_url || "",
      blog_url: profile.blog_url || "",
      estama_profile_url: profile.source_url || "",
      estama_auto_register: false,
    });
    setShowProfileDetailAdd(true);
    setIsAddDialogOpen(true);
    toast({
      title: "エスたまから情報を取り込みました",
      description: "内容を確認・修正してから登録してください",
    });
  };

  // 宣伝用写真フォルダを置いた・消したとき：一覧のカードと編集画面の両方の枚数をそろえる
  const applyPromotionPhotos = (castId: string, next: string[]) => {
    setCasts((current) => current.map((cast) => (cast.id === castId ? { ...cast, promotion_photos: next } : cast)));
    setEditingCast((current) => (current && current.id === castId ? { ...current, promotion_photos: next } : current));
    setPromotionPhotoCast((current) => (current && current.castId === castId ? { ...current, photos: next } : current));
  };

  const handleEditCast = async (cast: Cast, tab = "basic") => {
    setDeleteConfirmId(null);
    setEditTab(tab);
    setShowProfileDetail(true);
    
    // 最新のデータを取得してから編集ダイアログを開く
    try {
      const { data, error } = await supabase
        .from('casts_admin_safe')
        .select('*')
        .eq('id', cast.id)
        .single();
      
      if (error) throw error;

      const latestCast = { ...(data as Cast), access_token: cast.access_token };
      setEditingCast(latestCast);
      const cf = (data as Cast).custom_fields || {};
      setBlogIconUrl(cf.blog_icon || "");
      setSkebiyIconUrl(cf.skebiy_icon || "");
      setCustomTagInput("");
      setMgmtProps(Object.entries(cf).filter(([k]) => !['blog_icon','skebiy_icon',CAST_TITLE_PICKS_KEY].includes(k)).map(([key, value]) => ({ key, value: String(value) })));
      setIsEditDialogOpen(true);
    } catch (error) {
      console.error('Error fetching latest cast data:', error);
      const cf = cast.custom_fields || {};
      setBlogIconUrl(cf.blog_icon || "");
      setSkebiyIconUrl(cf.skebiy_icon || "");
      setCustomTagInput("");
      setEditingCast(cast);
      setMgmtProps(Object.entries(cf).filter(([k]) => !['blog_icon','skebiy_icon',CAST_TITLE_PICKS_KEY].includes(k)).map(([key, value]) => ({ key, value: String(value) })));
      setIsEditDialogOpen(true);
    }
  };

  const addMgmtProp = () => setMgmtProps((p) => [...p, { key: "", value: "" }]);

  // ヘッダーのお知らせ（ベル）の「セラピストから届いた写真」から来たとき（?photos=1&cast=<id>）
  // そのキャストの編集ダイアログを写真タブで開く
  const photoDeepLinkRef = useRef(false);
  useEffect(() => {
    if (photoDeepLinkRef.current || loading || casts.length === 0) return;
    if (searchParams.get("photos") !== "1") return;
    const castId = searchParams.get("cast");
    photoDeepLinkRef.current = true;
    if (castId) {
      const target = casts.find((cast) => cast.id === castId);
      if (target) void handleEditCast(target, "photos");
    }
    const next = new URLSearchParams(searchParams);
    next.delete("photos");
    next.delete("cast");
    setSearchParams(next, { replace: true });
  }, [loading, casts, searchParams, setSearchParams]);

  const openCastPhotos = (castId: string) => {
    const target = casts.find((cast) => cast.id === castId);
    if (target) void handleEditCast(target, "photos");
  };

  const pendingPhotosForEditingCast = editingCast
    ? pendingPhotoSubmissions.filter((item) => item.castId === editingCast.id)
    : [];

  const markEditingCastPhotosReviewed = async () => {
    if (!storeId || !editingCast || pendingPhotosForEditingCast.length === 0) return;
    setReviewingCastPhotos(true);
    const { error } = await supabase
      .from("cast_photo_submissions" as never)
      .update({ status: "reviewed", reviewed_at: new Date().toISOString() } as never)
      .eq("store_id", storeId)
      .in("id", pendingPhotosForEditingCast.map((item) => item.id))
      .eq("status", "pending");
    setReviewingCastPhotos(false);
    if (error) {
      toast({ title: "確認済みにできませんでした", description: "もう一度お試しください", variant: "destructive" });
      return;
    }
    toast({ title: "届いた写真を確認済みにしました" });
    await queryClient.invalidateQueries({ queryKey: [PHOTO_SUBMISSIONS_QUERY_KEY] });
  };
  const updateMgmtProp = (i: number, field: "key" | "value", val: string) =>
    setMgmtProps((p) => p.map((x, idx) => (idx === i ? { ...x, [field]: val } : x)));
  const removeMgmtProp = (i: number) => setMgmtProps((p) => p.filter((_, idx) => idx !== i));

  const handleUpdateCast = async () => {
    if (!isAdmin || !editingCast) {
      toast({
        title: "権限エラー",
        description: "管理者のみキャストを更新できます",
        variant: "destructive",
      });
      return;
    }

    try {
      const photos = editingCast.photos || [];

      // Step 1: update base fields (always exist in DB)
      const basePayload: Record<string, any> = {
        // 源氏名が空なら「源氏名未定」（DBトリガーも同じにそろえる）
        name: isStageNamePending(editingCast.name) ? PENDING_STAGE_NAME : editingCast.name.trim(),
        type: editingCast.type,
        room: editingCast.room,
        status: editingCast.status,
        profile: editingCast.therapist_comment || editingCast.profile || null,
        photo: photos.length > 0 ? photos[0] : null,
        photos: photos.length > 0 ? photos : null,
        message: editingCast.message || null,
        line_url: editingCast.line_url || null,
        litlink_url: editingCast.litlink_url || null,
        hp_notice: editingCast.hp_notice || null,
        therapist_years: editingCast.therapist_years || null,
        new_customer_max_minutes: editingCast.new_customer_max_minutes || null,
        ...(editingCast.bannerDraftDirty ? {
          banner_images: editingCast.banner_images ?? [],
          banner_copy: editingCast.banner_copy?.trim() || null,
          banner_enabled: editingCast.banner_enabled !== false,
          banner_text: editingCast.banner_text ?? {},
        } : {}),
        favorite_techniques: editingCast.favorite_techniques || null,
        favorite_food: editingCast.favorite_food || null,
        ideal_partner: editingCast.ideal_partner || null,
        follow_list: editingCast.follow_list || null,
        media_registration: editingCast.media_registration || null,
        marks: editingCast.marks || null,
        files: editingCast.files || null,
        registration_sheet: editingCast.registration_sheet || null,
        format_type: editingCast.format_type || null,
        recent_dispatch_details: editingCast.recent_dispatch_details || null,
        memo: editingCast.memo || null,
        dispatch_status: editingCast.dispatch_status || 'none',
        repeat_scheduled: editingCast.repeat_scheduled || false,
        customer_base_memo: editingCast.customer_base_memo || null,
        referral_route: editingCast.referral_route || null,
        interview_sheet_url: editingCast.interview_sheet_url || null,
        referral_reward_id: editingCast.referral_reward_id || null,
        management_photos: editingCast.management_photos || [],
        is_visible: editingCast.is_visible,
        title_badge_id: (editingCast as any).title_badge_id || null,
        tags: editingCast.tags || [],
        custom_fields: {
          ...Object.fromEntries(
            mgmtProps.filter((p) => p.key.trim()).map((p) => [p.key.trim(), p.value])
          ),
          ...(blogIconUrl ? { blog_icon: blogIconUrl } : {}),
          ...(skebiyIconUrl ? { skebiy_icon: skebiyIconUrl } : {}),
          // 肩書ネタ集で選んだ肩書（インタビュータブ）
          ...withTitlePicks(null, readTitlePicks(editingCast.custom_fields)),
        },
      };
      // 公開プロフィールに使う項目も同じ更新にまとめ、エスたま同期を1回だけ起動する。
      const profilePayload: Record<string, any> = {
        name_kana: editingCast.name_kana || null,
        real_name: editingCast.real_name || null,
        name_en: editingCast.name_en || null,
        blood_type: editingCast.blood_type || null,
        height: editingCast.height || null,
        weight: editingCast.weight || null,
        bust: editingCast.bust || null,
        waist: editingCast.waist || null,
        hip: editingCast.hip || null,
        cup_size: editingCast.cup_size || null,
        bust_size: editingCast.bust_size || null,
        shop_comment: editingCast.shop_comment || null,
        therapist_comment: editingCast.therapist_comment || null,
        features: editingCast.features || null,
        therapist_experience: editingCast.therapist_experience || null,
        age: editingCast.age || null,
        hometown: editingCast.hometown || null,
        birth_date: editingCast.birth_date || null,
        body_size: editingCast.body_size || null,
        enrollment_period: editingCast.enrollment_period || null,
        favorite_food: editingCast.favorite_food || null,
        ideal_type: editingCast.ideal_type || null,
        celebrity_lookalike: editingCast.celebrity_lookalike || null,
        day_off_activities: editingCast.day_off_activities || null,
        hobbies: editingCast.hobbies || null,
        hobby: editingCast.hobby || null,
        celebrity_like: editingCast.celebrity_like || null,
        uses_sns: editingCast.uses_sns || false,
        blog_url: editingCast.blog_url || null,
        skebiy_url: editingCast.skebiy_url || null,
        instagram_url: editingCast.instagram_url || null,
        profile_format: editingCast.profile_format || null,
      };
      const expectedName = basePayload.name as string;
      const { data: updatedCast, error: updateError } = await supabase.from('casts')
        .update({ ...basePayload, ...profilePayload })
        .eq('id', editingCast.id)
        .select('id, name')
        .single();
      if (updateError) throw updateError;
      if (!updatedCast || updatedCast.name !== expectedName) {
        throw new Error("名前の更新結果を確認できませんでした");
      }

      // 画面を即時更新した上でDBから再取得し、古い名前が残らないようにする。
      setCasts((previous) => previous.map((cast) => (
        cast.id === editingCast.id
          ? { ...cast, ...basePayload, ...profilePayload }
          : cast
      )));
      await fetchCasts();

      toast({ title: "保存しました", description: "セラピスト情報を更新しました" });

      if (editingCast.estama_listed || editingCast.estama_profile_url) {
        const syncTarget = { storeId: editingCast.store_id, castId: editingCast.id };
        // サーバー側のバックグラウンドで反映する（画面を閉じても続く）。進み具合と結果は左下のお知らせに出る
        void startEstamaProfileSync(syncTarget).then((result) => {
          if (result.skipped) return;
          toast(result.queued
            ? { title: "エスたまへの反映を始めました", description: "1〜2分かかります。画面を閉じても続きます" }
            : { title: "エスたまへの反映を予約しました", description: "毎時40分の空き枠更新が終わったら自動で反映します" });
        }).catch((syncError) => {
          toast({
            title: "エスたま同期は再試行待ちです",
            description: syncError instanceof Error ? syncError.message : String(syncError),
          });
        });
      }

      setIsEditDialogOpen(false);
      setDeleteConfirmId(null);
      setEditingCast(null);
    } catch (error: any) {
      console.error('Error updating cast:', error);
      toast({
        title: "エラー",
        description: error?.message || "キャストの更新に失敗しました",
        variant: "destructive",
      });
    }
  };

  // メモをAI解析してJSONを返す共通処理
  const parseMemoToFields = async (): Promise<Record<string, any>> => {
    const { data, error } = await supabase.functions.invoke('generate-cast-content', {
      body: { type: 'parse_memo', memo: memoText.trim() },
    });
    if (error) throw error;
    let raw = (data?.content ?? "").trim();
    raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    const jsonStart = raw.indexOf("{");
    const jsonEnd = raw.lastIndexOf("}");
    if (jsonStart === -1 || jsonEnd === -1) throw new Error("解析結果が不正です");
    return JSON.parse(raw.slice(jsonStart, jsonEnd + 1));
  };

  // ① 新規登録: メモから新規追加ダイアログを下書き済みで開く
  const handleMemoNew = async () => {
    if (!memoText.trim()) { toast({ title: "メモを入力してください", variant: "destructive" }); return; }
    setParsingMemo(true);
    try {
      const parsed = await parseMemoToFields();
      const next: any = { ...emptyForm };
      for (const [k, v] of Object.entries(parsed)) {
        if (v === null || v === undefined || v === "") continue;
        if (k in next) next[k] = v as any;
      }
      setFormData(next);
      setShowProfileDetailAdd(true);
      setMemoText("");
      setIsAddDialogOpen(true);
      toast({ title: "AIが新規登録を下書きしました", description: "内容を確認して登録してください" });
    } catch (e: any) {
      console.error(e);
      toast({ title: "解析に失敗しました", description: e?.message ?? "もう一度お試しください", variant: "destructive" });
    } finally {
      setParsingMemo(false);
    }
  };

  // ② 既存に追加: 選択したセラピストの空き項目をメモの内容で補完し、編集ダイアログを開く
  const handleMemoExisting = async () => {
    if (!memoText.trim()) { toast({ title: "メモを入力してください", variant: "destructive" }); return; }
    if (!memoTargetCastId) { toast({ title: "追加先のセラピストを選んでください", variant: "destructive" }); return; }
    const targetCast = activeCasts.find((cast) => cast.id === memoTargetCastId && cast.store_id === storeId);
    if (!targetCast) {
      setMemoTargetCastId("");
      toast({ title: "在籍中のセラピストを選び直してください", variant: "destructive" });
      return;
    }
    setParsingMemo(true);
    try {
      const parsed = await parseMemoToFields();
      const { data: cast, error: fetchErr } = await supabase
        .from("casts_admin_safe")
        .select("*")
        .eq("id", memoTargetCastId)
        .eq("store_id", storeId)
        .eq("is_active", true)
        .single();
      if (fetchErr) throw fetchErr;
      // 既存が空の項目のみメモの値で補完（既存の情報は上書きしない）
      const merged: any = {
        ...(cast as any),
        access_token: casts.find((item) => item.id === memoTargetCastId)?.access_token || null,
      };
      for (const [k, v] of Object.entries(parsed)) {
        if (v === null || v === undefined || v === "") continue;
        const cur = merged[k];
        if (cur === null || cur === undefined || cur === "" || (Array.isArray(cur) && cur.length === 0)) {
          merged[k] = v as any;
        }
      }
      setEditingCast(merged as Cast);
      const cf = (cast as any).custom_fields || {};
      setBlogIconUrl(cf.blog_icon || "");
      setSkebiyIconUrl(cf.skebiy_icon || "");
      setCustomTagInput("");
      setMgmtProps(Object.entries(cf).filter(([k]) => !['blog_icon','skebiy_icon',CAST_TITLE_PICKS_KEY].includes(k)).map(([key, value]) => ({ key, value: String(value) })));
      setShowProfileDetail(true);
      setMemoText("");
      setDeleteConfirmId(null);
      setIsEditDialogOpen(true);
      toast({ title: "既存セラピストに反映しました", description: "空き項目を補完しました。確認して保存してください" });
    } catch (e: any) {
      console.error(e);
      toast({ title: "反映に失敗しました", description: e?.message ?? "もう一度お試しください", variant: "destructive" });
    } finally {
      setParsingMemo(false);
    }
  };

  const handleGenerateShopComment = async (mode: 'add' | 'edit') => {
    const castName = mode === 'add' ? formData.name : editingCast?.name;
    const castType = mode === 'add' ? formData.type : editingCast?.type;
    const existingProfile = mode === 'add' ? formData.profile : editingCast?.profile;
    const features = mode === 'add' ? formData.features : editingCast?.features;
    if (!castName) {
      toast({ title: "エラー", description: "名前を先に入力してください", variant: "destructive" });
      return;
    }
    setGeneratingShopComment(true);
    try {
      const { data, error } = await supabase.functions.invoke('generate-cast-content', {
        body: { type: 'shop_comment', castName, castType, existingProfile, features: (features || []).join('、') }
      });
      if (error) throw error;
      if (data?.content) {
        if (mode === 'add') {
          setFormData((prev) => ({ ...prev, shop_comment: data.content }));
        } else if (editingCast) {
          setEditingCast({ ...editingCast, shop_comment: data.content });
        }
        toast({ title: "AI生成完了", description: "ショップコメントを生成しました" });
      }
    } catch {
      toast({ title: "エラー", description: "ショップコメントの生成に失敗しました", variant: "destructive" });
    } finally {
      setGeneratingShopComment(false);
    }
  };

  const handleGenerateContent = async (type: 'profile' | 'announcement' | 'catchphrase') => {
    if (!editingCast) return;
    
    setGeneratingContent(true);
    try {
      const { data, error } = await supabase.functions.invoke('generate-cast-content', {
        body: {
          type,
          castName: editingCast.name,
          castType: editingCast.type,
          existingProfile: type === 'profile' ? editingCast.profile : null
        }
      });

      if (error) throw error;

      if (data?.content) {
        if (type === 'profile') {
          setEditingCast({ ...editingCast, profile: data.content });
        } else if (type === 'announcement') {
          setEditingCast({ ...editingCast, hp_notice: data.content });
        }
        
        toast({
          title: "AI生成完了",
          description: `${type === 'profile' ? 'プロフィール' : type === 'announcement' ? 'お知らせ' : 'キャッチコピー'}を生成しました`,
        });
      }
    } catch (error) {
      console.error('Error generating content:', error);
      toast({
        title: "エラー",
        description: "コンテンツの生成に失敗しました",
        variant: "destructive",
      });
    } finally {
      setGeneratingContent(false);
    }
  };

  const handleDeleteCast = async (id: string) => {
    if (!isAdmin) {
      toast({
        title: "権限エラー",
        description: "管理者のみキャストを削除できます",
        variant: "destructive",
      });
      return;
    }

    try {
      const { data: deletedIds, error } = await supabase
        .rpc('delete_cast_with_w_groups', { p_cast_id: id });

      if (error) throw error;

      const { data: remainingCast, error: remainingCastError } = await supabase
        .from('casts_admin_safe')
        .select('id, is_active, is_visible, status')
        .eq('id', id)
        .eq('store_id', storeId)
        .maybeSingle();

      if (remainingCastError) throw remainingCastError;

      const archivedForWGroup = Boolean(remainingCast && !remainingCast.is_active);
      const deletedIdSet = new Set(deletedIds ?? [id]);
      setCasts(prevCasts => archivedForWGroup
        ? prevCasts.map(cast => cast.id === id
          ? {
              ...cast,
              is_active: false,
              is_visible: false,
              status: 'offline',
            }
          : cast)
        : prevCasts.filter(cast => !deletedIdSet.has(cast.id)));

      toast({
        title: archivedForWGroup ? "キャストをアーカイブ" : "キャスト削除",
        description: archivedForWGroup
          ? "Wセラピスト枠と過去の売上を残して、個人枠をアーカイブしました"
          : "キャストが削除されました",
      });

      setDeleteConfirmId(null);
      setIsEditDialogOpen(false);
      setEditingCast(null);
    } catch (error) {
      console.error('Error deleting cast:', error);
      toast({
        title: "エラー",
        description: "キャストの削除に失敗しました",
        variant: "destructive",
      });
    }
  };

  const handleDropCast = async (targetId: string) => {
    if (!isAdmin || !dragCastId.current || dragCastId.current === targetId) return;
    const fromIdx = casts.findIndex(c => c.id === dragCastId.current);
    const toIdx = casts.findIndex(c => c.id === targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const reordered = [...casts];
    const [moved] = reordered.splice(fromIdx, 1);
    reordered.splice(toIdx, 0, moved);
    setCasts(reordered);
    dragCastId.current = null;
    try {
      await Promise.all(
        reordered.map((c, i) =>
          supabase.from('casts').update({ display_order: i + 1 }).eq('id', c.id)
        )
      );
    } catch (e) {
      console.error('reorder failed', e);
      toast({ title: '並び替えに失敗しました', variant: 'destructive' });
      fetchCasts();
    }
  };

  const handleSetCategoryTag = async (castId: string, category: CategoryTag) => {
    const cast = casts.find(c => c.id === castId);
    if (!cast) return;
    const otherTags = (cast.tags || []).filter(t => !CATEGORY_TAGS.includes(t as CategoryTag));
    const newTags = [...otherTags, category];
    setCasts(prev => prev.map(c => c.id === castId ? { ...c, tags: newTags } : c));
    setEditingCast(prev => prev && prev.id === castId ? { ...prev, tags: newTags } : prev);
    const { error } = await supabase.from('casts').update({ tags: newTags }).eq('id', castId);
    if (error) {
      toast({ title: "エラー", description: "タグの更新に失敗しました", variant: "destructive" });
      fetchCasts();
    }
  };

  const generateAccessToken = async (castId: string) => {
    if (!isAdmin) {
      toast({
        title: "権限エラー",
        description: "管理者のみトークンを生成できます",
        variant: "destructive",
      });
      return;
    }

    try {
      const token = crypto.randomUUID();
      const { error } = await supabase.rpc('set_cast_access_token', {
        p_cast_id: castId,
        p_token: token,
      });

      if (error) throw error;

      setEditingCast(prev => prev && prev.id === castId ? { ...prev, access_token: token } : prev);
      toast({
        title: "トークン生成完了",
        description: "専用リンクが生成されました",
      });
      fetchCasts();
    } catch (error) {
      console.error('Error generating token:', error);
      toast({
        title: "エラー",
        description: "トークンの生成に失敗しました",
        variant: "destructive",
      });
    }
  };

  const copyPortalLink = async (token: string) => {
    try {
      // Preview/deployment URLs change. Always prefer the cast's stable store domain.
      const castStoreId = editingCast?.store_id || storeId;
      if (!castStoreId) throw new Error("店舗が選択されていません");
      const { data: storeData, error } = await supabase
        .from("stores")
        .select("custom_domain")
        .eq("id", castStoreId)
        .maybeSingle();
      if (error) throw error;
      const baseUrl = getCustomDomainBaseUrl(storeData?.custom_domain)
        || import.meta.env.VITE_PUBLIC_SITE_URL
        || window.location.origin;
      const link = `${baseUrl.replace(/\/+$/, "")}/therapist/${encodeURIComponent(token)}`;
      await navigator.clipboard.writeText(link);
      toast({
        title: "リンクをコピーしました",
        description: "店舗の固定URLをコピーしました",
      });
    } catch (error) {
      console.error("Failed to copy therapist portal URL:", error);
      toast({
        title: "コピーに失敗しました",
        description: "ポータルURLを取得できませんでした",
        variant: "destructive",
      });
    }
  };

  // キャスト情報をエステ魂フォームの各フィールド値へマッピング
  const buildEstamaData = (cast: Cast) => {
    // バストサイズ "85B" / "B85" → cm + cup
    let sizeB = "", sizeCup = "";
    if (cast.bust_size) {
      const bs = String(cast.bust_size).trim();
      const m1 = bs.match(/^(\d+)\s*([A-La-l])$/);
      const m2 = bs.match(/^([A-La-l])\s*(\d+)$/);
      if (m1) { sizeB = m1[1]; sizeCup = m1[2].toUpperCase(); }
      else if (m2) { sizeCup = m2[1].toUpperCase(); sizeB = m2[2]; }
      else if (/^[A-La-l]$/.test(bs)) { sizeCup = bs.toUpperCase(); }
      else sizeB = bs.replace(/[^0-9]/g, "").slice(0, 3);
    }
    // ボディサイズ "58-85" → ウエスト / ヒップ
    let sizeW = "", sizeH = "";
    if (cast.body_size) {
      const parts = String(cast.body_size).split(/[-–/／]/);
      if (parts.length >= 2) { sizeW = parts[0].replace(/[^0-9]/g, ""); sizeH = parts[1].replace(/[^0-9]/g, ""); }
    }
    // 特徴 → type id（最大4つ）
    const types: string[] = [];
    if (Array.isArray(cast.features)) {
      for (const f of cast.features) {
        const id = ESTAMA_FEATURE_MAP[f];
        if (id && types.length < MAX_FEATURES) types.push(id);
      }
    }
    const cut = (v: string | number | null | undefined, max: number) => String(v ?? "").slice(0, max);
    // 写真（最大6枚）。Drive等を直URLに正規化し、CORS用に image-proxy 経由にする
    const proxyBase = `${import.meta.env.VITE_SUPABASE_URL || ""}/functions/v1/image-proxy?url=`;
    const rawPhotos = (cast.photos && cast.photos.length > 0 ? cast.photos : (cast.photo ? [cast.photo] : []))
      .filter(Boolean)
      .slice(0, 6)
      .map((p) => proxyBase + encodeURIComponent(driveImgUrl(p, 800)));
    return {
      name: cut(cast.name, 10),
      description: cut(cast.shop_comment, 500),
      cast_pr: cut(cast.therapist_comment, 500),
      experience: String(cast.therapist_years ?? "").replace(/[^0-9]/g, "").slice(0, 2),
      age: cut(cast.age, 2),
      tall: cut(cast.height, 3),
      size_b: sizeB.slice(0, 3),
      size_cup: sizeCup,
      size_w: sizeW.slice(0, 3),
      size_h: sizeH.slice(0, 3),
      blood: cast.blood_type && BLOOD_TYPES.includes(cast.blood_type) ? cast.blood_type : "",
      forte_procedure: cut(cast.favorite_techniques, 20),
      food: cut(cast.favorite_food, 20),
      man_like_type: cut(cast.ideal_type, 20),
      like_talent: cut(cast.celebrity_lookalike ?? cast.celebrity_like, 20),
      holiday: cut(cast.day_off_activities, 20),
      vogue: cut(cast.hobby ?? cast.hobbies, 20),
      blog: cut(cast.blog_url, 255),
      twitter: cut(cast.x_account, 255),
      instagram: cut(cast.instagram_url, 255),
      types,
      photos: rawPhotos,
    };
  };

  // エステ魂 cast_edit ページ上で実行する自動入力スクリプトを生成
  const buildEstamaScript = (cast: Cast): string => {
    const D = buildEstamaData(cast);
    return `(function(){
  var D = ${JSON.stringify(D)};
  function fire(el){el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));el.dispatchEvent(new Event('keyup',{bubbles:true}));}
  function setSel(sel,val){if(val==null||val==='')return;var el=document.querySelector(sel);if(el){el.value=val;fire(el);}}
  setSel('#Name',D.name);setSel('#Description',D.description);setSel('#CastPr',D.cast_pr);
  setSel('[name="experience"]',D.experience);setSel('[name="age"]',D.age);setSel('[name="tall"]',D.tall);
  setSel('[name="size_w"]',D.size_w);setSel('[name="size_h"]',D.size_h);
  setSel('[name="blood"]',D.blood);
  setSel('#ForteProcedure',D.forte_procedure);setSel('#Food',D.food);setSel('#ManLikeType',D.man_like_type);
  setSel('#LikeTalent',D.like_talent);setSel('#Holiday',D.holiday);setSel('#Vogue',D.vogue);
  setSel('#Blog',D.blog);setSel('#Twitter',D.twitter);setSel('#Instagram',D.instagram);
  // バストcm入力後にカップ数セレクトが出るため遅延設定
  setSel('[name="size_b"]',D.size_b);
  setTimeout(function(){setSel('[name="size_cup"]',D.size_cup);},500);
  // 特徴チェックボックス（最大4つ）
  (D.types||[]).forEach(function(v){var c=document.getElementById('type_'+v);if(c&&!c.checked){c.checked=true;fire(c);}});
  // 写真（最大6枚）を image-proxy 経由で取得し file input に割当て
  var photos = D.photos||[];
  var fileInputs = Array.prototype.slice.call(document.querySelectorAll('input[type=file]'));
  var done = 0, fail = 0;
  function report(){
    if(done+fail < photos.length) return;
    var msg = 'エスたま転記:「'+D.name+'」テキスト入力完了。';
    if(photos.length){ msg += '\\n写真: '+done+'/'+photos.length+'枚を設定'+(fail?'（'+fail+'枚は失敗）':'')+'。'; }
    msg += '\\n内容を確認して「保存する」を押してください。';
    alert(msg);
  }
  if(!photos.length){ report(); }
  photos.forEach(function(u,i){
    var input = fileInputs[i];
    if(!input){ fail++; report(); return; }
    fetch(u).then(function(r){ if(!r.ok) throw new Error('http '+r.status); return r.blob(); }).then(function(b){
      var ext = (b.type&&b.type.indexOf('png')>=0)?'png':'jpg';
      var file = new File([b], 'photo'+(i+1)+'.'+ext, {type: b.type||'image/jpeg'});
      var dt = new DataTransfer(); dt.items.add(file);
      input.files = dt.files; fire(input);
      done++; report();
    }).catch(function(e){ console.error('photo '+(i+1)+' failed', e); fail++; report(); });
  });
})();`;
  };

  const handleSyncEstama = async (cast: Cast) => {
    const data = buildEstamaData(cast);
    if (!data.name) {
      toast({ title: "転記できません", description: "キャスト名が未設定です", variant: "destructive" });
      return;
    }
    setEstamaScript(buildEstamaScript(cast));
    setEstamaData(JSON.stringify({ __estama: true, ...data }));
    setEstamaCastName(data.name);
    setEstamaDialogOpen(true);
    // ブックマークレット方式用にキャストデータ(JSON)をクリップボードへコピー
    try {
      await navigator.clipboard.writeText(JSON.stringify({ __estama: true, ...data }));
      toast({ title: `「${data.name}」のデータをコピーしました`, description: "エステ魂を開いてブックマークレットをクリックしてください" });
    } catch { /* ダイアログ内ボタンから再コピー可 */ }
  };

  const handleRegisterEstama = async (cast: Cast) => {
    if (!cast.store_id) {
      toast({ title: "店舗情報が見つかりません", variant: "destructive" });
      return;
    }
    const storeId = cast.store_id;
    setEstamaRegisteringCastId(cast.id);
    try {
      // サーバー側で最後まで処理する。画面を閉じても・通信が切れても続く
      const jobId = await startEstamaCastAutomation({ storeId, castId: cast.id });
      toast({
        title: "エスたま登録・連携を開始しました",
        description: "バックグラウンドで続きます。画面を閉じても大丈夫です（完了まで1〜3分）",
      });

      // 完了・失敗・（一度実行されたあとの）再試行待ちになるまで状態を見る
      const deadline = Date.now() + 6 * 60 * 1000;
      let job: EstamaJobStatus | null = null;
      let sawRunning = false;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        job = await getEstamaJobStatus(storeId, jobId).catch(() => null);
        if (!job) continue;
        if (job.status === "running") sawRunning = true;
        if (["completed", "failed", "waiting_for_login"].includes(job.status)) break;
        if (sawRunning && job.status === "queued") break;
      }

      const { data: latest } = await supabase
        .from("casts_admin_safe")
        .select("*")
        .eq("id", cast.id)
        .single();
      if (latest) setEditingCast((current) => current?.id === cast.id ? { ...(latest as Cast), access_token: cast.access_token } : current);
      await fetchCasts();

      if (job?.status === "completed") {
        toast({ title: "エスたま登録・連携が完了しました", description: "エステ魂のプロフィールを同じ内容に更新しました" });
      } else if (job && (job.status === "failed" || job.status === "waiting_for_login" || (sawRunning && job.status === "queued"))) {
        toast({
          title: "エスたま登録・連携に失敗しました",
          description: job.error_message || (job.status === "waiting_for_login" ? "エステ魂のログイン設定を確認してください" : "エスたま自動化設定を確認してください"),
          variant: "destructive",
        });
      } else {
        toast({ title: "エスたま登録・連携はまだ処理中です", description: "バックグラウンドで続いています。しばらくしてから確認してください" });
      }
    } catch (error) {
      toast({
        title: "エスたま登録・連携を開始できませんでした",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setEstamaRegisteringCastId(null);
    }
  };

  const copyBookingFormLink = async (cast: Cast) => {
    try {
      let baseUrl = import.meta.env.VITE_PUBLIC_SITE_URL || window.location.origin;
      const { data: storeData, error } = await supabase
        .from("stores")
        .select("custom_domain")
        .eq("id", cast.store_id)
        .maybeSingle();

      if (error) throw error;

      const customBaseUrl = getCustomDomainBaseUrl(storeData?.custom_domain);
      if (customBaseUrl) baseUrl = customBaseUrl;

      await navigator.clipboard.writeText(getCastBookingUrl(baseUrl, cast.id));
      toast({
        title: "予約フォームURLをコピーしました",
        description: "お客様への案内やSNSに使用できます",
      });
    } catch (error) {
      console.error("Failed to copy booking form URL:", error);
      toast({
        title: "コピーに失敗しました",
        description: "予約フォームURLを取得できませんでした",
        variant: "destructive",
      });
    }
  };

  const addPhotoUrl = (url: string, isEdit: boolean) => {
    const trimmed = url.trim();
    if (!trimmed) return;
    if (isEdit && editingCast) {
      const updated = [...(editingCast.photos || []), trimmed];
      setEditingCast({ ...editingCast, photos: updated, photo: updated[0] });
    } else {
      const updated = [...formData.photos, trimmed];
      setFormData({ ...formData, photos: updated, photo: updated[0] });
    }
    setNewPhotoUrl("");
  };

  const handlePhotoFileUpload = async (e: React.ChangeEvent<HTMLInputElement>, isEdit: boolean) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setUploadingPhoto(true);
    try {
      const uploadedUrls: string[] = [];
      for (const file of Array.from(files)) {
        const fileExt = file.name.split(".").pop();
        const fileName = `${crypto.randomUUID()}.${fileExt}`;
        try {
          // 大きい写真は軽くして、表示用の派生画像（thumb / detail）も一緒に置く
          const uploaded = await uploadImageWithVariants("cast-photos", file, fileName);
          uploadedUrls.push(uploaded.publicUrl);
        } catch (uploadError) {
          console.error("Upload error:", uploadError);
          toast({
            title: "エラー",
            description: `${file.name}のアップロードに失敗しました`,
            variant: "destructive",
          });
          continue;
        }
      }

      if (uploadedUrls.length > 0) {
        if (isEdit && editingCast) {
          const updated = [...(editingCast.photos || []), ...uploadedUrls];
          setEditingCast({ ...editingCast, photos: updated, photo: updated[0] });
        } else {
          const updated = [...formData.photos, ...uploadedUrls];
          setFormData({ ...formData, photos: updated, photo: updated[0] });
        }
        toast({
          title: "アップロード完了",
          description: `${uploadedUrls.length}枚の写真をアップロードしました`,
        });
      }
    } catch (error) {
      console.error("Error uploading photos:", error);
      toast({
        title: "エラー",
        description: "写真のアップロードに失敗しました",
        variant: "destructive",
      });
    } finally {
      setUploadingPhoto(false);
      if (isEdit) {
        if (editPhotoInputRef.current) editPhotoInputRef.current.value = "";
      } else {
        if (addPhotoInputRef.current) addPhotoInputRef.current.value = "";
      }
    }
  };

  const handleInterviewSheetUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !editingCast) return;
    setUploadingPhoto(true);
    try {
      const fileExt = file.name.split(".").pop();
      const fileName = `interview-sheets/${crypto.randomUUID()}.${fileExt}`;
      const { error: uploadError } = await r2Storage.from("cast-photos").upload(fileName, file);
      if (uploadError) throw uploadError;
      const { data: { publicUrl } } = r2Storage.from("cast-photos").getPublicUrl(fileName);
      setEditingCast({ ...editingCast, interview_sheet_url: publicUrl });
      toast({ title: "アップロード完了", description: "面談シートをアップロードしました" });
    } catch (error: any) {
      console.error("Error uploading interview sheet:", error);
      toast({ title: "エラー", description: "面談シートのアップロードに失敗しました", variant: "destructive" });
    } finally {
      setUploadingPhoto(false);
      if (interviewSheetInputRef.current) interviewSheetInputRef.current.value = "";
    }
  };

  const handleManagementPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !editingCast) return;
    setUploadingPhoto(true);
    try {
      const uploaded: string[] = [];
      for (const file of Array.from(files)) {
        const fileExt = file.name.split(".").pop();
        const fileName = `management-photos/${crypto.randomUUID()}.${fileExt}`;
        const image = await uploadImageWithVariants("cast-photos", file, fileName);
        uploaded.push(image.publicUrl);
      }
      // 写真は1か所にまとめて入れる。HPに出す写真がまだ無ければ1枚目だけHP表示にし、残りは非公開（トグルで切り替え）
      setEditingCast((current) => {
        if (!current) return current;
        const shown = current.photos || [];
        const toShow = shown.length === 0 ? uploaded.slice(0, 1) : [];
        const photos = [...shown, ...toShow];
        return {
          ...current,
          photos,
          photo: photos[0] || null,
          management_photos: [...(current.management_photos || []), ...uploaded.slice(toShow.length)],
        };
      });
      toast({ title: "アップロード完了", description: `${uploaded.length}枚追加しました。HPに出す写真は「HP表示」で選んでください` });
    } catch (error: any) {
      console.error("Error uploading management photo:", error);
      toast({ title: "エラー", description: "写真のアップロードに失敗しました", variant: "destructive" });
    } finally {
      setUploadingPhoto(false);
      if (managementPhotoInputRef.current) managementPhotoInputRef.current.value = "";
    }
  };

  const handleRemoveManagementPhoto = (index: number) => {
    if (!editingCast) return;
    const updated = (editingCast.management_photos || []).filter((_, i) => i !== index);
    setEditingCast({ ...editingCast, management_photos: updated });
  };

  // 編集の写真欄：HP表示のオン・オフで photos（HPに出す・順番あり）と management_photos（非公開）の間を移す
  const MAX_SHOWN_PHOTOS = 6;
  const setPhotoShown = (url: string, show: boolean) => {
    if (!editingCast) return;
    const shown = editingCast.photos || [];
    const stock = editingCast.management_photos || [];
    if (show) {
      if (shown.length >= MAX_SHOWN_PHOTOS) {
        toast({ title: `HPに出せる写真は${MAX_SHOWN_PHOTOS}枚までです`, description: "どれかをオフにしてから選んでください", variant: "destructive" });
        return;
      }
      const photos = [...shown, url];
      setEditingCast({ ...editingCast, photos, photo: photos[0], management_photos: stock.filter((u) => u !== url) });
    } else {
      const photos = shown.filter((u) => u !== url);
      setEditingCast({ ...editingCast, photos, photo: photos[0] || null, management_photos: [url, ...stock.filter((u) => u !== url)] });
    }
  };

  // 写真タブの「加工」：加工した写真を新しいファイルで保存し、同じ場所（HP表示の順番もそのまま）に差し替える。元のファイルは消さない
  const [photoEditUrl, setPhotoEditUrl] = useState<string | null>(null);
  const saveEditedPhoto = async (blob: Blob) => {
    if (!editingCast || !photoEditUrl) return;
    const fileName = `management-photos/${crypto.randomUUID()}.jpg`;
    const saved = await uploadImageWithVariants("cast-photos", blob, fileName, { contentType: "image/jpeg" });
    const publicUrl = saved.publicUrl;
    const replace = (list: string[] | null | undefined) => (list || []).map((u) => (u === photoEditUrl ? publicUrl : u));
    setEditingCast((current) => {
      if (!current) return current;
      const photos = replace(current.photos);
      return { ...current, photos, photo: photos[0] || null, management_photos: replace(current.management_photos) };
    });
    toast({ title: "加工した写真に差し替えました", description: "下の「保存する」で確定します" });
  };

  const makeMainPhoto = (url: string) => {
    if (!editingCast) return;
    const photos = [url, ...(editingCast.photos || []).filter((u) => u !== url)];
    setEditingCast({ ...editingCast, photos, photo: url });
  };

  const handleRemovePhoto = (index: number, isEdit: boolean = false) => {
    if (isEdit && editingCast) {
      const updatedPhotos = (editingCast.photos || []).filter((_, i) => i !== index);
      setEditingCast({
        ...editingCast,
        photos: updatedPhotos,
        photo: updatedPhotos[0] || null
      });
    } else {
      const updatedPhotos = formData.photos.filter((_, i) => i !== index);
      setFormData({
        ...formData,
        photos: updatedPhotos,
        photo: updatedPhotos[0] || ""
      });
    }
    
    toast({
      title: "写真削除",
      description: "写真を削除しました",
    });
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-lg">読み込み中...</div>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  return (
    <div className="min-h-screen bg-background">
      <DashboardHeader onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)} />
      
      <div className="flex pt-[60px]">
        <Sidebar isOpen={isSidebarOpen} onClose={() => setIsSidebarOpen(false)} />
        
        <main className="flex-1 p-4 md:p-6 md:ml-[240px] overflow-x-hidden">
          <div className="max-w-7xl mx-auto">
            {AI_GENERATION_ENABLED && isAdmin && aiMemoOpen && (
              <div className="mb-6 rounded-xl border-2 border-pink-200 bg-gradient-to-br from-pink-50 to-rose-50 p-4">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-lg">🤖</span>
                  <p className="font-bold text-rose-600">AIメモ登録</p>
                  <span className="text-xs text-muted-foreground">メモを貼るだけでAIが下書きします</span>
                  <button
                    type="button"
                    className="ml-auto rounded p-1 text-muted-foreground hover:bg-white/60"
                    aria-label="AIメモ登録を閉じる"
                    onClick={() => setAiMemoOpen(false)}
                  >
                    <X size={16} />
                  </button>
                </div>

                {/* モード切替 */}
                <div className="flex gap-2 mb-2">
                  <button
                    type="button"
                    onClick={() => setMemoMode("new")}
                    className={`flex-1 py-2 rounded-lg text-sm font-bold border-2 transition-colors ${
                      memoMode === "new" ? "bg-rose-500 text-white border-rose-500" : "bg-white text-rose-500 border-pink-200 hover:bg-pink-100"
                    }`}
                  >
                    新規登録
                  </button>
                  <button
                    type="button"
                    onClick={() => setMemoMode("existing")}
                    className={`flex-1 py-2 rounded-lg text-sm font-bold border-2 transition-colors ${
                      memoMode === "existing" ? "bg-rose-500 text-white border-rose-500" : "bg-white text-rose-500 border-pink-200 hover:bg-pink-100"
                    }`}
                  >
                    既存のセラピストに追加
                  </button>
                </div>

                {/* 既存モード時は追加先を選択 */}
                {memoMode === "existing" && (
                  <div className="mb-2">
                    <Select value={memoTargetCastId} onValueChange={setMemoTargetCastId}>
                      <SelectTrigger className="bg-white/80 border-pink-200">
                        <SelectValue placeholder="追加先のセラピストを選択" />
                      </SelectTrigger>
                      <SelectContent>
                        {[...activeCasts].sort((a, b) => (a.name || "").localeCompare(b.name || "")).map((c) => (
                          <SelectItem key={c.id} value={c.id}>{castAdminLabel(c)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <Textarea
                  value={memoText}
                  onChange={(e) => setMemoText(e.target.value)}
                  rows={3}
                  placeholder={memoMode === "new"
                    ? "例）さくら 25歳 158cm B84W58H84 Dカップ 出身宮城 趣味カフェ巡り アロマ得意 X:@sakura ..."
                    : "追加・更新したい情報を入力（例）SNS追加 X:@sakura / 得意な施術：リンパ / 好きな食べ物：抹茶 ..."}
                  className="bg-white/80 border-pink-200"
                />
                <div className="flex justify-end mt-2">
                  {memoMode === "new" ? (
                    <Button onClick={handleMemoNew} disabled={parsingMemo || !memoText.trim()} className="bg-rose-500 hover:bg-rose-600">
                      {parsingMemo ? "AI解析中..." : "AIで新規登録を下書き"}
                    </Button>
                  ) : (
                    <Button onClick={handleMemoExisting} disabled={parsingMemo || !memoText.trim() || !memoTargetCastId} className="bg-rose-500 hover:bg-rose-600">
                      {parsingMemo ? "AI解析中..." : "AIで既存に追加"}
                    </Button>
                  )}
                </div>
                {memoMode === "existing" && (
                  <p className="text-[11px] text-muted-foreground mt-1">※ 既存の情報は上書きせず、空いている項目だけをメモの内容で補完します。</p>
                )}
              </div>
            )}
            <Tabs defaultValue="management" className="w-full">
              {isAdmin && <TabsList className="mb-3 grid w-full grid-cols-3"><TabsTrigger value="management">セラピスト一覧</TabsTrigger><TabsTrigger value="performance">成績</TabsTrigger><TabsTrigger value="contracts">業務委託契約書</TabsTrigger></TabsList>}
              {isAdmin && <TabsContent value="performance"><CastPerformance casts={casts} activeIds={new Set(activeCasts.map(c => c.id))} storeId={storeId} /></TabsContent>}
              {isAdmin && <TabsContent value="contracts"><CastContractsPanel storeId={storeId} casts={casts} /></TabsContent>}
                  {isAdmin && (
                    <Dialog open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
                      <DialogTrigger asChild>
                        <Button size="icon" aria-label="キャストを新規追加" className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-4 z-30 h-12 w-12 rounded-full shadow-lg">
                          <Plus size={22} />
                        </Button>
                      </DialogTrigger>
                  <DialogContent className="max-w-md">
                    <DialogHeader>
                      <DialogTitle>セラピストを仮登録</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-3">
                      <p className="text-xs text-muted-foreground">
                        本名だけで登録できます。プロフィールや写真はあとから「未入力」タブで入れるか、本人にマイページで入力してもらえます
                      </p>
                      <div>
                        <Label htmlFor="add-real-name">本名 {!formData.name.trim() && <span className="text-destructive">*</span>}</Label>
                        <Input id="add-real-name" autoFocus placeholder="例：佐藤 花子" value={formData.real_name} onChange={(e) => setFormData({ ...formData, real_name: e.target.value })} />
                        <p className="text-[10px] text-muted-foreground mt-0.5">お店の中だけで使います（HPには出ません）</p>
                      </div>
                      <div>
                        <Label htmlFor="add-name">源氏名（決まっていれば）</Label>
                        <Input id="add-name" placeholder="例：さくら" value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} />
                        {!formData.name.trim() && (
                          <p className="text-[10px] text-muted-foreground mt-0.5">空なら「源氏名未定」で登録し、決まるまでHPに出さず、エスたまにも登録しません</p>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label htmlFor="add-join-date">入店日</Label>
                          <Input id="add-join-date" type="date" value={formData.join_date} onChange={(e) => setFormData({ ...formData, join_date: e.target.value })} />
                        </div>
                        <div>
                          <Label>ルーム</Label>
                          <div className="mt-1 flex gap-1.5">
                            {ENKA_ROOMS.map((room) => (
                              <button
                                key={room}
                                type="button"
                                onClick={() => setFormData({ ...formData, room })}
                                className={`h-10 flex-1 rounded-md border text-sm font-semibold ${formData.room === room ? "border-primary bg-primary/10 text-primary" : "bg-background text-muted-foreground"}`}
                              >
                                {room}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                      {(() => {
                        // AIメモ・エスたまからの取り込みで入っている項目（仮登録でも一緒に保存される）
                        const filled = CAST_PROFILE_ITEMS
                          .filter((item) => !["name", "real_name"].includes(item.key))
                          .filter((item) => item.done({
                            ...formData,
                            photo: formData.photos[0] || null,
                            age: Number(formData.age) || null,
                            height: Number(formData.height) || null,
                          }))
                          .map((item) => item.label);
                        return filled.length > 0 ? (
                          <p className="rounded-md bg-muted/50 p-2 text-[11px] text-muted-foreground">
                            ほかに入っている項目（一緒に保存します）：{filled.join("・")}
                          </p>
                        ) : null;
                      })()}
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <Button variant="outline" onClick={() => void handleAddCast()} disabled={addingCast}>
                          {addingCast && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                          仮登録する
                        </Button>
                        <Button onClick={() => void handleAddCast(true)} disabled={addingCast}>
                          登録して続きを入力
                        </Button>
                      </div>
                    </div>
                    <details className="text-sm"><summary className="cursor-pointer">その他の登録・設定</summary>
                      <div className="grid">
                    {AI_GENERATION_ENABLED && (
                      <button type="button" className="flex items-center py-2 text-left" onClick={() => { setIsAddDialogOpen(false); setAiMemoOpen(true); }}>
                        <span className="mr-2">🤖</span>AIメモで登録・追記
                      </button>
                    )}
                    <button type="button" className="flex items-center py-2 text-left" onClick={() => { setIsAddDialogOpen(false); setIsEstamaImportOpen(true); }}>
                      <ExternalLink size={14} className="mr-2" />エスたまからインポート
                    </button>
                    <button type="button" className="flex items-center py-2 text-left" onClick={() => { setIsAddDialogOpen(false); setIsImportOpen(true); }}>
                      <FileUp size={14} className="mr-2" />CSVインポート
                    </button>
                    <button type="button" className="flex items-center py-2 text-left" onClick={() => { setIsAddDialogOpen(false); navigate("/staff/dispatch-registration"); }}>
                      <LinkIcon size={14} className="mr-2" />派遣登録フォーム
                    </button>

                    <button type="button" className="flex items-center py-2 text-left" onClick={() => { setIsAddDialogOpen(false); setEstamaAutomationOpen(true); }}>
                      <Bot size={14} className="mr-2" />エスたま自動化の設定
                    </button>

                      </div>
                    </details>
                  </DialogContent>
                </Dialog>
              )}
            {/* Edit Dialog */}
            {editingCast && (
              <Dialog
                open={isEditDialogOpen}
                onOpenChange={(open) => {
                  setIsEditDialogOpen(open);
                  if (!open) setDeleteConfirmId(null);
                }}
              >
                <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle className="flex items-center gap-2 flex-wrap">
                      セラピスト編集
                      <span className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border font-semibold ${
                        isSbLinked(editingCast)
                          ? "bg-emerald-50 text-emerald-700 border-emerald-300"
                          : "bg-rose-50 text-rose-700 border-rose-300"
                      }`}>
                        {isSbLinked(editingCast) ? <LinkIcon size={11} /> : <AlertTriangle size={11} />}
                        {isSbLinked(editingCast) ? "SB紐付け済み" : "SB未紐付け"}
                      </span>
                    </DialogTitle>
                  </DialogHeader>

                  <Tabs value={editTab} onValueChange={setEditTab} className="w-full">
                    <TabsList className="mb-2 flex h-auto w-full flex-wrap justify-start gap-1">
                      {(() => {
                        const missingCount = castProfileCompletion(editingCast).missing.length;
                        return (
                          <TabsTrigger value="missing" className="flex-1">
                            未入力{missingCount > 0 && <span className="ml-1 rounded-full bg-rose-500 px-1.5 text-[10px] text-white">{missingCount}</span>}
                          </TabsTrigger>
                        );
                      })()}
                      <TabsTrigger value="basic" className="flex-1">基本</TabsTrigger>
                      <TabsTrigger value="interview" className="flex-1">インタビュー</TabsTrigger>
                      <TabsTrigger value="photos" className="flex-1">写真</TabsTrigger>
                      <TabsTrigger value="comments" className="flex-1">コメント</TabsTrigger>
                      <TabsTrigger value="sns" className="flex-1">02・X・魂セラピスト</TabsTrigger>
                      <TabsTrigger value="mgmt" className="flex-1">管理</TabsTrigger>
                    </TabsList>

                    <TabsContent value="missing" className="pb-4">
                      <CastMissingFields
                        key={editingCast.id}
                        cast={editingCast}
                        onChange={(patch) => setEditingCast({ ...editingCast, ...patch } as Cast)}
                        onGoToTab={setEditTab}
                      />
                    </TabsContent>

                    <TabsContent value="basic" className="space-y-5 pb-4">
                      {/* 基本情報 */}
                      <div className="border rounded-lg p-4 space-y-3">
                        <Label className="font-semibold">基本情報</Label>
                        <div>
                          <Label htmlFor="e-name">源氏名</Label>
                          <Input
                            id="e-name"
                            placeholder="例：さくら"
                            value={isStageNamePending(editingCast.name) ? "" : editingCast.name}
                            onChange={(e) => setEditingCast({...editingCast, name: e.target.value})}
                          />
                          {isStageNamePending(editingCast.name) && (
                            <p className="text-[10px] text-amber-700 mt-0.5">源氏名未定です。決まったら入れて保存し、HPの表示・エスたま自動登録をオンにしてください</p>
                          )}
                        </div>
                        <div>
                          <Label htmlFor="e-name-kana">フリガナ</Label>
                          <Input id="e-name-kana" value={editingCast.name_kana || ""} onChange={(e) => setEditingCast({...editingCast, name_kana: e.target.value})} />
                        </div>
                        <div>
                          <Label htmlFor="e-real-name">本名</Label>
                          <Input id="e-real-name" placeholder="例：佐藤 花子" value={editingCast.real_name || ""} onChange={(e) => setEditingCast({...editingCast, real_name: e.target.value})} />
                          <p className="text-[10px] text-muted-foreground mt-0.5">紹介費明細などの内部書類に使用（公開されません）</p>
                        </div>
                        <div>
                          <Label htmlFor="e-age">年齢</Label>
                          <Input id="e-age" type="number" value={editingCast.age || ""} onChange={(e) => setEditingCast({...editingCast, age: parseInt(e.target.value) || null})} />
                        </div>
                        <div>
                          <Label htmlFor="e-height">身長 (cm)</Label>
                          <Input id="e-height" type="number" value={editingCast.height || ""} onChange={(e) => setEditingCast({...editingCast, height: parseInt(e.target.value) || null})} />
                        </div>
                        <div>
                          <Label htmlFor="e-new-customer-max">新規のお客様のコース上限（分）</Label>
                          <Input id="e-new-customer-max" type="number" min={1} step={10} placeholder="制限なし" value={editingCast.new_customer_max_minutes || ""} onChange={(e) => setEditingCast({...editingCast, new_customer_max_minutes: parseInt(e.target.value) || null})} />
                          <p className="text-[10px] text-muted-foreground mt-0.5">新規のお客様がこれより長いコースで予約したら知らせます（予約は止めません）。公開されません</p>
                        </div>
                        <div>
                          <Label htmlFor="e-body-size">3サイズ (B/W/H)</Label>
                          <Input id="e-body-size" placeholder="84/58/84" value={editingCast.body_size || ""} onChange={(e) => setEditingCast({...editingCast, body_size: e.target.value})} />
                        </div>
                        <div>
                          <Label>バストのカップ数</Label>
                          <Select value={editingCast.bust_size || ""} onValueChange={(v) => setEditingCast({...editingCast, bust_size: v})}>
                            <SelectTrigger><SelectValue placeholder="選択" /></SelectTrigger>
                            <SelectContent>{BUST_SIZES.map(b => <SelectItem key={b} value={b}>{b}カップ</SelectItem>)}</SelectContent>
                          </Select>
                        </div>
                      </div>

                      {/* エステ歴 */}
                      <div>
                        <Label className="font-semibold">エステ歴</Label>
                        <Select value={editingCast.therapist_experience || ""} onValueChange={(v) => setEditingCast({...editingCast, therapist_experience: v})}>
                          <SelectTrigger className="mt-1"><SelectValue placeholder="選択" /></SelectTrigger>
                          <SelectContent>{THERAPIST_EXPERIENCE_OPTIONS.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>

                      {/* 称号バッジ（HPの写真右上に表示） */}
                      <div className="border rounded-lg p-4 space-y-2">
                        <Label className="font-semibold">称号バッジ</Label>
                        <p className="text-xs text-muted-foreground">
                          HPの出勤情報・セラピスト一覧の写真右上に表示されます（電撃入店⚡️など）
                        </p>
                        <Select
                          value={(editingCast as any).title_badge_id ?? "none"}
                          onValueChange={(v) => setEditingCast({ ...(editingCast as any), title_badge_id: v === "none" ? null : v })}
                        >
                          <SelectTrigger><SelectValue placeholder="なし" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">なし</SelectItem>
                            {titleBadges.map((b) => (
                              <SelectItem key={b.id} value={b.id}>{b.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>


                      {/* 02・X・魂セラピストは同じ詳細画面の専用タブで設定する */}
                    </TabsContent>

                    <TabsContent value="interview" className="space-y-5 pb-4">
                      {/* セラピストインタビュー（トグル） */}
                      <div className="border rounded-lg">
                        <button type="button" className="w-full flex items-center justify-between p-4" onClick={() => setShowProfileDetail(v => !v)}>
                          <span className="font-semibold">セラピストインタビュー</span>
                          {showProfileDetail ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </button>
                        {showProfileDetail && (
                          <div className="px-4 pb-4 space-y-3">
                            <div>
                              <Label htmlFor="e-techniques">得意な施術</Label>
                              <Textarea id="e-techniques" rows={2} className="mt-1" value={editingCast.favorite_techniques || ""} onChange={(e) => setEditingCast({...editingCast, favorite_techniques: e.target.value})} />
                            </div>
                            <div>
                              <Label htmlFor="e-favfood">好きな食べ物</Label>
                              <Input id="e-favfood" className="mt-1" value={editingCast.favorite_food || ""} onChange={(e) => setEditingCast({...editingCast, favorite_food: e.target.value})} />
                            </div>
                            <div>
                              <Label htmlFor="e-idealtype">好きな男性のタイプ</Label>
                              <Input id="e-idealtype" className="mt-1" value={editingCast.ideal_type || ""} onChange={(e) => setEditingCast({...editingCast, ideal_type: e.target.value})} />
                            </div>
                            <div>
                              <Label htmlFor="e-celeb">似ている芸能人</Label>
                              <Input id="e-celeb" className="mt-1" value={editingCast.celebrity_lookalike || ""} onChange={(e) => setEditingCast({...editingCast, celebrity_lookalike: e.target.value})} />
                            </div>
                            <div>
                              <Label htmlFor="e-dayoff">休みの日は何してる？</Label>
                              <Textarea id="e-dayoff" rows={2} className="mt-1" value={editingCast.day_off_activities || ""} onChange={(e) => setEditingCast({...editingCast, day_off_activities: e.target.value})} />
                            </div>
                            <div>
                              <Label htmlFor="e-hobbies">趣味・特技</Label>
                              <Textarea id="e-hobbies" rows={2} className="mt-1" value={editingCast.hobbies || ""} onChange={(e) => setEditingCast({...editingCast, hobbies: e.target.value})} />
                            </div>
                          </div>
                        )}
                      </div>

                      {/* セラピストの特徴 */}
                      <div>
                        <Label className="font-semibold">セラピストの特徴（4つまで）</Label>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {THERAPIST_FEATURES.map((f) => {
                            const cur = editingCast.features || [];
                            const checked = cur.includes(f);
                            return (
                              <button key={f} type="button"
                                className={`px-2 py-1 text-xs rounded-full border transition-colors ${checked ? "bg-primary text-primary-foreground border-primary" : "border-muted-foreground/30 text-muted-foreground hover:border-primary"}`}
                                onClick={() => {
                                  if (checked) { setEditingCast({...editingCast, features: cur.filter(x => x !== f)}); }
                                  else if (cur.length >= MAX_FEATURES) { toast({ title: "特徴は4つまで選択できます", variant: "destructive" }); }
                                  else { setEditingCast({...editingCast, features: [...cur, f]}); }
                                }}>
                                {f}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* 肩書ネタ集：プロフィールに使う肩書の候補（custom_fields.title_picks） */}
                      <CastTitlePicker
                        value={readTitlePicks(editingCast.custom_fields)}
                        onChange={(picks) => setEditingCast({ ...editingCast, custom_fields: withTitlePicks(editingCast.custom_fields, picks) as Cast["custom_fields"] })}
                      />
                    </TabsContent>

                    <TabsContent value="photos" className="space-y-5 pb-4">
                      {/* 宣伝用写真フォルダ（女の子ごと。HPに出す写真とは別に、宣伝用の写真を何枚でもためる） */}
                      {editingCast.id && (
                        <div className="space-y-2 rounded-lg border p-3">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <Label className="font-semibold">📁 宣伝用写真</Label>
                              <p className="mt-0.5 text-xs text-muted-foreground">
                                バナー・SNSなど宣伝に使う写真を、この子のフォルダにまとめて置けます。置いた写真はHPには出ません（HPに出す写真は下の「HP表示」）。下の写真の欄とは別で、置いた・消したはすぐ保存されます。
                              </p>
                            </div>
                            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                              {promotionPhotoCount(editingCast.promotion_photos)}枚
                            </span>
                          </div>
                          <CastPromotionPhotosPanel
                            castId={editingCast.id}
                            castName={castAdminLabel(editingCast)}
                            photos={editingCast.promotion_photos ?? []}
                            onSaved={(next) => applyPromotionPhotos(editingCast.id, next)}
                          />
                        </div>
                      )}

                      {/* マイページから届いた写真の未確認分（この子の編集を開いて確認するときの案内） */}
                      {pendingPhotosForEditingCast.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-xs text-sky-900">
                          <span>
                            📷 マイページから届いた写真が{pendingPhotosForEditingCast.length}枚あります（下の一覧の「HP表示」で選んで保存してください）
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled={reviewingCastPhotos}
                            onClick={() => void markEditingCastPhotosReviewed()}
                          >
                            {reviewingCastPhotos ? "確認済みにしています…" : "確認済みにする"}
                          </Button>
                        </div>
                      )}

                      {/* 写真（アップロードは1か所。HP表示のオン・オフで、HPに出す写真を選ぶ） */}
                      <div className="space-y-2">
                        {(() => {
                          const shown = editingCast.photos || [];
                          const stock = editingCast.management_photos || [];
                          const items = [
                            ...shown.map((url, i) => ({ url, shownIndex: i })),
                            ...stock.filter((url) => !shown.includes(url)).map((url) => ({ url, shownIndex: -1 })),
                          ];
                          return (
                            <>
                              <div className="flex items-center justify-between">
                                <Label className="font-semibold">
                                  写真
                                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                                    全{items.length}枚・HP表示 {shown.length}/{MAX_SHOWN_PHOTOS}
                                  </span>
                                </Label>
                                <Button type="button" variant="outline" size="sm" onClick={() => managementPhotoInputRef.current?.click()} disabled={uploadingPhoto}>
                                  <Camera className="h-4 w-4 mr-1.5" />
                                  {uploadingPhoto ? "アップロード中..." : "写真を追加"}
                                </Button>
                              </div>
                              <input ref={managementPhotoInputRef} type="file" accept="image/*" multiple className="hidden" onChange={handleManagementPhotoUpload} />
                              <p className="text-xs text-muted-foreground">
                                「HP表示」をオンにした写真だけHPに出ます（{MAX_SHOWN_PHOTOS}枚まで・番号の順。①がメイン）。オフの写真は非公開で何枚でも置けます。HP表示の写真はドラッグで並べ替え、タップで拡大。
                              </p>
                              {items.length === 0 ? (
                                <p className="text-center text-xs text-muted-foreground py-6 border border-dashed rounded-md">
                                  まだ写真がありません
                                </p>
                              ) : (
                                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                                  {items.map(({ url, shownIndex }) => {
                                    const isShown = shownIndex >= 0;
                                    return (
                                      <div
                                        key={url}
                                        draggable={isShown}
                                        onDragStart={() => { if (isShown) dragPhotoIdxRef.current = shownIndex; }}
                                        onDragOver={(e) => { if (isShown) e.preventDefault(); }}
                                        onDrop={() => {
                                          const from = dragPhotoIdxRef.current;
                                          dragPhotoIdxRef.current = null;
                                          if (!isShown || from === null || from === shownIndex) return;
                                          const arr = [...shown];
                                          const [moved] = arr.splice(from, 1);
                                          arr.splice(shownIndex, 0, moved);
                                          setEditingCast({ ...editingCast, photos: arr, photo: arr[0] || null });
                                        }}
                                        className={`overflow-hidden rounded-md border-2 bg-muted/30 ${isShown ? "border-primary cursor-grab active:cursor-grabbing" : "border-transparent"}`}
                                      >
                                        <div className="relative aspect-square">
                                          <StorageImage
                                            src={url}
                                            variant="thumb"
                                            alt={isShown ? `HP写真${shownIndex + 1}` : "写真"}
                                            loading="lazy"
                                            className={`w-full h-full object-cover cursor-pointer ${isShown ? "" : "opacity-60"}`}
                                            onClick={() => window.open(driveImgUrl(url), "_blank")}
                                          />
                                          <button
                                            type="button"
                                            aria-label="加工"
                                            className="absolute top-1 left-1 flex h-6 items-center gap-0.5 rounded bg-black/60 px-1.5 text-[10px] text-white"
                                            onClick={() => setPhotoEditUrl(url)}
                                          >
                                            <Edit size={11} />加工
                                          </button>
                                          <Button
                                            type="button"
                                            variant="destructive"
                                            size="sm"
                                            className="absolute top-1 right-1 h-6 w-6 p-0"
                                            onClick={() => isShown ? handleRemovePhoto(shownIndex, true) : handleRemoveManagementPhoto(stock.indexOf(url))}
                                          >
                                            <X className="h-3 w-3" />
                                          </Button>
                                          {isShown && (
                                            <div className="absolute bottom-1 left-1 flex items-center gap-0.5">
                                              <Badge className="text-[10px] px-1">{shownIndex === 0 ? "①メイン" : shownIndex + 1}</Badge>
                                              <GripVertical size={12} className="text-white/80 drop-shadow" />
                                            </div>
                                          )}
                                          {isShown && shownIndex > 0 && (
                                            <button
                                              type="button"
                                              className="absolute bottom-1 right-1 rounded bg-black/60 px-1 text-[10px] text-white"
                                              onClick={() => makeMainPhoto(url)}
                                            >
                                              メインに
                                            </button>
                                          )}
                                        </div>
                                        <label className="flex cursor-pointer items-center justify-between gap-1 px-1.5 py-1 text-[11px]">
                                          <span className={isShown ? "font-semibold text-primary" : "text-muted-foreground"}>HP表示</span>
                                          <Switch checked={isShown} onCheckedChange={(v) => setPhotoShown(url, v)} className="scale-75" />
                                        </label>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                              {/* 加工が終わったら、セラピストのマイページに確認依頼を送る */}
                              {editingCast.id && (
                                <CastPhotoReviewPanel
                                  castId={editingCast.id}
                                  photos={items.map(({ url, shownIndex }) => ({ url, shown: shownIndex >= 0 }))}
                                />
                              )}
                            </>
                          );
                        })()}
                      </div>

                      <PhotoEditorDialog
                        url={photoEditUrl ? driveImgUrl(photoEditUrl) : null}
                        open={!!photoEditUrl}
                        onOpenChange={(v) => { if (!v) setPhotoEditUrl(null); }}
                        onSave={saveEditedPhoto}
                      />

                      {/* トップバナーの素材（出勤日にHPのトップバナーへ自動で出す） */}
                      {editingCast.id && (
                        <CastBannerAssetsEditor
                          castId={editingCast.id}
                          castName={editingCast.name}
                          age={editingCast.age}
                          initial={editingCast}
                          initialDirty={editingCast.bannerDraftDirty}
                          onBusyChange={setBannerBusy}
                          onDraftChange={(patch, dirty) => {
                            const castId = editingCast.id;
                            setEditingCast((current) => current?.id === castId ? { ...current, ...patch, bannerDraftDirty: dirty } : current);
                            if (!dirty) setCasts((current) => current.map((cast) => cast.id === castId ? { ...cast, ...patch } : cast));
                          }}
                        />
                      )}
                    </TabsContent>

                    <TabsContent value="comments" className="space-y-5 pb-4">
                      {/* お店からのコメント（ショップコメント） */}
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <Label htmlFor="e-shop-comment" className="font-semibold">お店からのコメント</Label>
                          {AI_GENERATION_ENABLED && (
                            <Button type="button" variant="outline" size="sm" onClick={() => handleGenerateShopComment('edit')} disabled={generatingShopComment} className="h-7 px-2 text-xs text-pink-600 border-pink-300 hover:bg-pink-50">
                              {generatingShopComment ? <Loader2 size={12} className="mr-1 animate-spin" /> : <Sparkles size={12} className="mr-1" />}AI生成
                            </Button>
                          )}
                        </div>
                        <Textarea id="e-shop-comment" rows={3} value={editingCast.shop_comment || ""} onChange={(e) => setEditingCast({...editingCast, shop_comment: e.target.value})} />
                      </div>

                      {/* セラピストコメント */}
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <Label htmlFor="e-therapist-comment" className="font-semibold">セラピストコメント</Label>
                          {AI_GENERATION_ENABLED && (
                            <Button type="button" variant="outline" size="sm" onClick={() => handleGenerateContent('profile')} disabled={generatingContent}>
                              <Sparkles className="w-4 h-4 mr-1" />AI生成
                            </Button>
                          )}
                        </div>
                        <Textarea id="e-therapist-comment" rows={3} value={editingCast.therapist_comment || editingCast.profile || ""} onChange={(e) => setEditingCast({...editingCast, therapist_comment: e.target.value, profile: e.target.value})} />
                      </div>
                    </TabsContent>

                    <TabsContent value="sns" className="pb-4">
                      <O2Management castId={editingCast.id} onSaved={() => { void fetchCasts(); }} />
                    </TabsContent>

                    <TabsContent value="mgmt" className="space-y-4 pb-4">
                      {/* ステータス・リンク・アーカイブ・削除 */}
                      {isAdmin && (
                        <div className="rounded-lg border p-3 space-y-2.5">
                          <div>
                              <Label className="text-xs text-muted-foreground">ステータス</Label>
                              <Select
                                value={getCastCategory(editingCast)}
                                onValueChange={(v) => handleSetCategoryTag(editingCast.id, v as CategoryTag)}
                              >
                                <SelectTrigger className="h-8 text-xs mt-0.5">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {CATEGORY_TAGS.map(cat => (
                                    <SelectItem key={cat} value={cat}>{cat}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {editingCast.access_token ? (
                              <>
                                <Button type="button" variant="outline" size="sm" className="h-8 text-xs gap-1" onClick={() => copyPortalLink(editingCast.access_token!)}>
                                  <Copy size={13} />ポータルURL
                                </Button>
                                <Button type="button" variant="outline" size="sm" className="h-8 text-xs gap-1" onClick={() => copyBookingFormLink(editingCast)}>
                                  <Copy size={13} />予約フォームURL
                                </Button>
                              </>
                            ) : (
                              <Button type="button" variant="outline" size="sm" className="h-8 text-xs gap-1" onClick={() => generateAccessToken(editingCast.id)}>
                                <LinkIcon size={13} />専用リンク発行
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className={`h-8 text-xs gap-1 ${editingCast.is_active
                                ? "text-amber-700 border-amber-300 hover:bg-amber-50 hover:text-amber-800"
                                : "text-emerald-700 border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800"}`}
                              onClick={() => void handleArchiveCast(editingCast)}
                              disabled={archiveUpdatingId === editingCast.id}
                            >
                              {archiveUpdatingId === editingCast.id
                                ? <Loader2 size={13} className="animate-spin" />
                                : editingCast.is_active ? <Archive size={13} /> : <ArchiveRestore size={13} />}
                              {editingCast.is_active ? "アーカイブ" : "在籍中に戻す"}
                            </Button>
                            {deleteConfirmId === editingCast.id ? (
                              <>
                                <Button type="button" variant="destructive" size="sm" className="h-8 text-xs" onClick={() => handleDeleteCast(editingCast.id)}>削除を確定</Button>
                                <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setDeleteConfirmId(null)}>キャンセル</Button>
                              </>
                            ) : (
                              <Button type="button" variant="outline" size="sm" className="h-8 text-xs gap-1 text-destructive border-destructive/30 hover:bg-destructive hover:text-destructive-foreground ml-auto" onClick={() => setDeleteConfirmId(editingCast.id)}>
                                <Trash2 size={13} />削除
                              </Button>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="flex items-center justify-between p-3 rounded-lg border">
                        <div className="flex items-center gap-2">
                          {editingCast.is_visible ? <Eye className="h-4 w-4 text-green-600" /> : <EyeOff className="h-4 w-4 text-muted-foreground" />}
                          <Label>HP表示</Label>
                        </div>
                        <Button type="button" variant={editingCast.is_visible ? "default" : "outline"} size="sm" onClick={() => setEditingCast({...editingCast, is_visible: !editingCast.is_visible})}>
                          {editingCast.is_visible ? "ON" : "OFF"}
                        </Button>
                      </div>

                      {/* 媒体のログイン情報は02・X・魂セラピストタブで設定する */}

                      <div className="border rounded-lg p-4 space-y-3">
                        <Label className="font-semibold">管理情報</Label>
                        <div>
                          <Label htmlFor="e-profile-format">プロフィールフォーマット</Label>
                          <Textarea
                            id="e-profile-format"
                            rows={8}
                            className="mt-1 font-mono text-sm whitespace-pre leading-relaxed"
                            placeholder={"名前：\n年齢：\n身長：\nスリーサイズ：\n出身：\n趣味：\n..."}
                            value={editingCast.profile_format || ""}
                            onChange={(e) => setEditingCast({...editingCast, profile_format: e.target.value})}
                          />
                          <p className="text-xs text-muted-foreground mt-1">縦に改行されたプロフィール文章をそのまま貼り付け・編集できます</p>
                        </div>
                        <div>
                          <Label>紹介報酬（広告費）</Label>
                          <Select
                            value={editingCast.referral_reward_id || "none"}
                            onValueChange={(v) => setEditingCast({...editingCast, referral_reward_id: v === "none" ? null : v})}
                          >
                            <SelectTrigger className="mt-1">
                              <SelectValue placeholder="適用なし" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">適用なし</SelectItem>
                              {referralRewards.map((r) => (
                                <SelectItem key={r.id} value={r.id}>
                                  {r.name}（予約1本¥{r.amount.toLocaleString()}）
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <p className="text-xs text-muted-foreground mt-1">ルールはシステム＞給与＞広告費で登録できます</p>
                        </div>
                        <div>
                          <Label htmlFor="e-recent-dispatch">直近確定詳細</Label>
                          <Textarea id="e-recent-dispatch" rows={2} className="mt-1" value={editingCast.recent_dispatch_details || ""} onChange={(e) => setEditingCast({...editingCast, recent_dispatch_details: e.target.value})} />
                        </div>
                        <div>
                          <Label>面談シート（画像）</Label>
                          <input ref={interviewSheetInputRef} type="file" accept="image/*" className="hidden" onChange={handleInterviewSheetUpload} />
                          <div className="mt-1 space-y-2">
                            {editingCast.interview_sheet_url && (
                              <div className="relative inline-block">
                                <img src={editingCast.interview_sheet_url} alt="面談シート" className="max-h-48 rounded border" />
                                <Button type="button" variant="destructive" size="sm" className="absolute top-1 right-1 h-6 w-6 p-0" onClick={() => setEditingCast({...editingCast, interview_sheet_url: null})}>
                                  <X className="h-3 w-3" />
                                </Button>
                              </div>
                            )}
                            <Button type="button" variant="outline" size="sm" onClick={() => interviewSheetInputRef.current?.click()} disabled={uploadingPhoto}>
                              <Camera className="h-4 w-4 mr-1.5" />
                              {uploadingPhoto ? "アップロード中..." : editingCast.interview_sheet_url ? "画像を変更" : "画像をアップロード"}
                            </Button>
                          </div>
                        </div>
                      </div>

                      <div className="border rounded-lg p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <Label className="font-semibold">管理プロパティ</Label>
                          <Button type="button" size="sm" variant="outline" onClick={addMgmtProp}>
                            <Plus className="h-3.5 w-3.5 mr-1" />プロパティを追加
                          </Button>
                        </div>
                        {mgmtProps.length === 0 ? (
                          <p className="text-xs text-muted-foreground">「プロパティを追加」で項目名と値を自由に登録できます（例: 媒体登録 / 派遣ステータス / 登録シートURL など）</p>
                        ) : (
                          mgmtProps.map((p, i) => (
                            <div key={i} className="rounded-md border p-2 space-y-2 bg-muted/20">
                              <div className="flex gap-2 items-center">
                                <Input placeholder="項目名（例: 媒体登録）" value={p.key} onChange={(e) => updateMgmtProp(i, "key", e.target.value)} className="flex-1" />
                                <Button type="button" size="sm" variant="ghost" onClick={() => removeMgmtProp(i)}><X className="h-4 w-4" /></Button>
                              </div>
                              <Textarea placeholder="値（長文・複数行も入力できます）" value={p.value} onChange={(e) => updateMgmtProp(i, "value", e.target.value)} rows={3} className="resize-y min-h-[72px]" />
                            </div>
                          ))
                        )}
                      </div>
                    </TabsContent>
                  </Tabs>

                  {/* 保存はどのタブからでも押せるよう下に固定 */}
                  {editTab !== "sns" && <div className="sticky bottom-0 -mx-6 -mb-6 mt-4 border-t bg-background/95 px-6 py-3 backdrop-blur">
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={editingCast?.tags?.includes("Wセラピスト") ?? false} onChange={(e) => setEditingCast(prev => prev ? { ...prev, tags: e.target.checked ? [...(prev.tags || []).filter(t => t !== "Wセラピスト"), "Wセラピスト"] : (prev.tags || []).filter(t => t !== "Wセラピスト") } : prev)} />
                      Wセラピスト（雑費は通常の2倍・上限4,000円）
                    </label>
                    <Button onClick={handleUpdateCast} disabled={bannerBusy} className="w-full">
                      {bannerBusy ? "バナーの処理中…" : "保存する"}
                    </Button>
                  </div>}
                </DialogContent>
              </Dialog>
            )}

            <TabsContent value="management" className="space-y-4">
              {/* Category Tabs */}
              <div className="flex gap-0.5 border-b pb-0 overflow-x-auto scrollbar-none">
                {CATEGORY_TAB_TAGS.map((cat) => {
                  const count = activeCasts.filter(c => getCastCategory(c) === cat).length;
                  const label = CATEGORY_LABELS[cat];
                  return (
                    <button
                      key={cat}
                      onClick={() => { changeArchiveView("active"); setCategoryTab(cat); }}
                      className={`flex-shrink-0 px-3 py-2 text-xs font-medium border-b-2 transition-colors leading-tight text-center min-w-[72px] ${
                        archiveView === "active" && categoryTab === cat
                          ? "border-primary text-primary"
                          : "border-transparent text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <span className="block">{label.main}</span>
                      {label.sub && <span className="block text-[10px] opacity-80">{label.sub}</span>}
                      <span className="mt-0.5 inline-block text-[11px] bg-muted text-muted-foreground rounded-full px-1.5 py-0.5 leading-none">{count}</span>
                    </button>
                  );
                })}
                <button type="button" aria-pressed={archiveView === "archived"} onClick={() => changeArchiveView("archived")} className={`ml-auto shrink-0 border-b-2 px-3 py-2 text-xs font-medium ${archiveView === "archived" ? "border-primary text-primary" : "border-transparent text-muted-foreground"}`}>
                  アーカイブ<span className="mx-auto mt-0.5 block w-fit rounded-full bg-muted px-1.5">{casts.length - activeCasts.length}</span>
                </button>
              </div>

            {/* セラピストがマイページから送ったプロフィール（反映待ち） */}
            <CastProfileSubmissions
              storeId={storeId}
              casts={casts as unknown as { id: string; name: string; real_name?: string | null }[]}
              onApplied={() => void fetchCasts()}
            />

            {/* セラピストがマイページから送った写真（確認待ち） */}
            <CastPhotoSubmissions storeId={storeId} onOpenCast={openCastPhotos} />

            {missingSbCasts.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2.5 text-rose-800" role="alert">
                <AlertTriangle size={17} className="mt-0.5 flex-shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold">SB未紐付けが{missingSbCasts.length}名います</p>
                  <p className="mt-0.5 text-xs leading-relaxed">
                    {missingSbCasts.map(cast => cast.name).join("、")}。カードを開き、「管理情報」の紹介報酬を設定してください。
                  </p>
                </div>
              </div>
            )}

            {/* Cast List */}
            <div className="space-y-1">
              {categoryFilteredCasts.map((cast) => {
                const profileCompletion = estamaProfileCompletion(cast, cast.estamaConfirmation, cast.estamaFingerprint);
                const stageNamePending = isStageNamePending(cast.name);
                return (
                  <div
                  key={cast.id}
                  draggable={isAdmin && cast.is_active}
                  onDragStart={() => { dragCastId.current = cast.id; }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => handleDropCast(cast.id)}
                  className={`rounded-lg border bg-card hover:bg-accent/50 cursor-pointer transition-colors ${
                    isSbLinked(cast) ? "" : "border-rose-300"
                  }`}
                  onClick={() => handleEditCast(cast)}
                >
                  <div className="flex items-center gap-3 p-3 pb-2">
                    {isAdmin && (
                      <div
                        className="flex-shrink-0 cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground"
                        onClick={(e) => e.stopPropagation()}
                        title="ドラッグして並び替え"
                      >
                        <GripVertical size={16} />
                      </div>
                    )}
                    {/* Photo */}
                    <div className="w-10 h-10 rounded-full overflow-hidden bg-muted flex-shrink-0">
                      {cast.photo ? (
                        <img src={cast.photo} alt={cast.name} className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <Camera size={16} className="text-muted-foreground" />
                        </div>
                      )}
                    </div>

                    {/* Name */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-sm truncate">{castAdminLabel(cast)}</span>
                        {stageNamePending && (
                          <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded-full border font-semibold bg-amber-50 text-amber-700 border-amber-300">
                            源氏名未定
                          </span>
                        )}
                        <span className={`inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-full border font-semibold ${
                          isSbLinked(cast)
                            ? "bg-emerald-50 text-emerald-700 border-emerald-300"
                            : "bg-rose-50 text-rose-700 border-rose-300"
                        }`}>
                          {isSbLinked(cast) ? <LinkIcon size={10} /> : <AlertTriangle size={10} />}
                          {isSbLinked(cast) ? "SB紐付け済み" : "SB未紐付け"}
                        </span>
                        {!cast.is_visible && (
                          <Badge variant="secondary" className="text-[10px] px-1 py-0">
                            <EyeOff size={10} className="mr-0.5" />非表示
                          </Badge>
                        )}
                        {!cast.is_active && (
                          <Badge variant="outline" className="text-[10px] px-1 py-0 text-amber-700 border-amber-300">
                            <Archive size={10} className="mr-0.5" />アーカイブ
                          </Badge>
                        )}
                      </div>
                      {/* 最新内容のエステ魂への反映確認を含む達成率 */}
                      <div
                        className="mt-1 flex items-center gap-2"
                        title={profileCompletion.message}
                      >
                        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                          <div
                            className={`h-full rounded-full ${
                              profileCompletion.percent >= 100
                                ? "bg-emerald-500"
                                : profileCompletion.percent >= 70
                                  ? "bg-sky-500"
                                  : profileCompletion.percent >= 40
                                    ? "bg-amber-500"
                                    : "bg-rose-500"
                            }`}
                            style={{ width: `${profileCompletion.percent}%` }}
                          />
                        </div>
                        <span className={`text-[11px] font-semibold tabular-nums ${profileCompletion.percent >= 100 ? "text-emerald-700" : "text-muted-foreground"}`}>
                          登録・反映 {profileCompletion.percent}%
                        </span>
                      </div>
                      <p className={`mt-0.5 text-[10px] ${profileCompletion.confirmed ? "text-emerald-700" : "text-muted-foreground"}`}>
                        {profileCompletion.missingCount > 0 && `プロフィール未入力 ${profileCompletion.missingCount}項目 · `}
                        {profileCompletion.confirmed ? "エスたま反映確認済み" : "エスたま反映確認待ち"}
                        {profileCompletion.snsMissing.length > 0 && (
                          <span className="text-amber-700">{` · SNS未完了：${profileCompletion.snsMissing.join("・")}`}</span>
                        )}
                      </p>
                    </div>

                    {/* 宣伝用写真フォルダ（女の子ごと。押しても編集は開かず、その場でフォルダを開く） */}
                    <CastPromotionPhotosButton
                      castName={castAdminLabel(cast)}
                      photos={cast.promotion_photos}
                      onOpen={() => setPromotionPhotoCast({ castId: cast.id, castName: castAdminLabel(cast), photos: cast.promotion_photos ?? [] })}
                    />

                    {/* 詳細へ */}
                    <ChevronRight size={16} className="flex-shrink-0 text-muted-foreground" />
                  </div>


                </div>
                );
              })}
            </div>

            {categoryFilteredCasts.length === 0 && (
              <div className="text-center py-8 text-muted-foreground">
                {statusCasts.length === 0
                  ? archiveView === "active" ? "在籍中のキャストが登録されていません" : "アーカイブ済みのキャストはいません"
                  : `「${categoryTab}」のキャストはいません`}
              </div>
            )}
            </TabsContent>

          </Tabs>
          </div>
        </main>
      </div>
      {/* 一覧のカードから開く宣伝用写真フォルダ（カードの中に置くと、外側のクリックで編集が開いてしまうためここに出す） */}
      <CastPromotionPhotosDialog
        cast={promotionPhotoCast}
        onClose={() => setPromotionPhotoCast(null)}
        onSaved={applyPromotionPhotos}
      />
      <ImportModal
        open={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        type="casts"
        onSuccess={fetchCasts}
      />
      <EstamaImportModal
        open={isEstamaImportOpen}
        onOpenChange={setIsEstamaImportOpen}
        onImported={handleEstamaProfileImported}
      />
      <EstamaAutomationModal open={estamaAutomationOpen} onOpenChange={setEstamaAutomationOpen} />

      {/* エスたま転記ダイアログ */}
      <Dialog open={estamaDialogOpen} onOpenChange={setEstamaDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ExternalLink size={18} className="text-pink-600" />
              「{estamaCastName}」をエスたまに転記
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <p className="text-muted-foreground">
              「{estamaCastName}」のデータをコピーしました。下記の手順で転記します（コンソール不要）。
            </p>

            <div className="rounded-lg border border-pink-200 bg-pink-50/50 p-3 space-y-2">
              <p className="font-semibold text-pink-700">① 初回だけ：ブックマークレットを登録</p>
              <p className="text-xs text-muted-foreground">
                下のボタンを<strong>ブックマークバーにドラッグ</strong>して登録してください（一度だけでOK）。
              </p>
              <a
                ref={(el) => { if (el) el.setAttribute("href", ESTAMA_BOOKMARKLET); }}
                onClick={(e) => { e.preventDefault(); toast({ title: "これはドラッグして登録するボタンです", description: "ブックマークバーにドラッグしてください" }); }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-pink-600 text-white text-sm font-medium cursor-move select-none no-underline"
                draggable
              >
                <ExternalLink size={14} />★エスたま自動入力
              </a>
            </div>

            <ol className="list-decimal list-inside space-y-2 bg-muted/50 rounded-lg p-3">
              <li>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 mx-1"
                  onClick={() => window.open("https://estama.jp/admin/cast_edit/", "_blank")}
                >
                  <ExternalLink size={14} />エステ魂の登録ページを開く
                </Button>
                <span className="text-muted-foreground text-xs">（要ログイン）</span>
              </li>
              <li>そのページで、登録した<strong>「★エスたま自動入力」ブックマークをクリック</strong></li>
              <li>各項目と写真が自動入力されたら、内容を確認して「保存する」を押す</li>
            </ol>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(estamaData);
                    setEstamaCopied(true);
                    setTimeout(() => setEstamaCopied(false), 2000);
                  } catch { /* noop */ }
                }}
              >
                {estamaCopied ? <Eye size={14} /> : <Copy size={14} />}
                {estamaCopied ? "コピー済" : "データを再コピー"}
              </Button>
              <span className="text-xs text-muted-foreground">クリップボードが上書きされた場合はこちら</span>
            </div>

            <p className="text-xs text-muted-foreground">
              ※名前・コメント・年齢・身長・3サイズ・血液型・特徴・SNS・写真（最大6枚）を転記します。
            </p>

            {/* コンソール方式（上級者向けフォールバック） */}
            <button
              type="button"
              className="text-xs text-muted-foreground underline"
              onClick={() => setEstamaShowConsole((v) => !v)}
            >
              {estamaShowConsole ? "コンソール方式を隠す" : "うまくいかない場合：コンソール方式を使う"}
            </button>
            {estamaShowConsole && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  エステ魂ページで <kbd className="px-1 py-0.5 bg-background border rounded">F12</kbd> →「コンソール」を開き、下を貼り付けて Enter。
                  初回は <code className="bg-muted px-1 rounded">allow pasting</code> と入力して Enter してから貼り付けてください。
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  onClick={async () => { try { await navigator.clipboard.writeText(estamaScript); } catch { /* noop */ } }}
                >
                  <Copy size={14} />スクリプトをコピー
                </Button>
                <Textarea
                  readOnly
                  value={estamaScript}
                  className="font-mono text-[11px] h-28"
                  onClick={(e) => (e.target as HTMLTextAreaElement).select()}
                />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}


// 売上・本指名率は教育のゴールと同じ計算ロジックを利用する。
function CastPerformance({ casts, activeIds, storeId }: { casts: Cast[]; activeIds: Set<string>; storeId: string }) {
  const [month, setMonth] = useState(() => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 7));
  const [records, setRecords] = useState<GoalReservation[]>([]);
  const [clearances, setClearances] = useState<CastClearanceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [order, setOrder] = useState("sales");
  useEffect(() => {
    let cancelled = false;
    if (!storeId) return;
    setLoading(true); setError(false); setRecords([]); setClearances([]);
    const from = month + "-01";
    const to = format(addMonths(new Date(from + "T00:00:00"), 1), "yyyy-MM-dd");
    void (async () => {
      try {
        const all: GoalReservation[] = [];
        for (let offset = 0; ; offset += 1000) {
          const { data, error: queryError } = await supabase.from("reservations").select("cast_id,reservation_date,start_time,status,price,nomination_type").eq("store_id", storeId).gte("reservation_date", from).lte("reservation_date", to).in("status", ["completed", "confirmed"]).order("id").range(offset, offset + 999);
          if (queryError) throw queryError;
          all.push(...(data ?? []));
          if ((data?.length ?? 0) < 1000) break;
        }
        // 女子給与は日別精算（その日・その人の清算）から数える
        const cleared: CastClearanceRow[] = [];
        for (let offset = 0; ; offset += 1000) {
          const { data, error: queryError } = await supabase.from("daily_clearances").select("cast_id,date,therapist_back,misc_expenses,accommodation_fee,transportation_fee,other_expenses").eq("store_id", storeId).gte("date", from).lt("date", to).order("date").range(offset, offset + 999);
          if (queryError) throw queryError;
          cleared.push(...(data ?? []));
          if ((data?.length ?? 0) < 1000) break;
        }
        if (!cancelled) { setRecords(all); setClearances(cleared); }
      } catch { if (!cancelled) setError(true); }
      finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [month, storeId]);
  const rows = casts.map(cast => ({
    cast,
    actual: monthActual(records, cast.id, month),
    salary: castSalaryForMonth(clearances, cast.id, month),
    uncleared: unclearedCompletedCount(records, clearances, cast.id, month),
  }))
    .filter(({cast, actual, salary}) => activeIds.has(cast.id) || actual.count > 0 || actual.plannedCount > 0 || salary.days > 0)
    .sort((a,b) => order === "rate" ? (b.actual.honshimeiRate ?? -1) - (a.actual.honshimeiRate ?? -1) || b.actual.count-a.actual.count : order === "count" ? b.actual.count-a.actual.count : order === "salary" ? b.salary.salary-a.salary.salary || b.actual.sales-a.actual.sales : b.actual.sales-a.actual.sales);
  const yen = (n: number) => "¥" + n.toLocaleString("ja-JP");
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" aria-label="前月" onClick={() => setMonth(format(addMonths(new Date(month+"-01T00:00:00"), -1), "yyyy-MM"))}>‹</Button>
      <Input aria-label="集計月" type="month" value={month} onChange={e => {if (/^\d{4}-\d{2}$/.test(e.target.value)) setMonth(e.target.value);}} className="w-40" />
      <Button variant="outline" size="sm" aria-label="翌月" onClick={() => setMonth(format(addMonths(new Date(month+"-01T00:00:00"), 1), "yyyy-MM"))}>›</Button>
      <Select value={order} onValueChange={setOrder}><SelectTrigger className="w-32"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="sales">売上順</SelectItem><SelectItem value="rate">本指名率順</SelectItem><SelectItem value="count">施術本数順</SelectItem><SelectItem value="salary">女子給与順</SelectItem></SelectContent></Select>
    </div>
    <p className="text-xs text-muted-foreground">営業日基準（朝6時切り替え）。施術済みのみ集計。本指名率＝本指名・姫予約の本数÷施術本数。予約確定分は実績に含めません。女子給与は日別精算ベース（バック−雑費・宿泊費・控除＋交通費・追加支給。精算前の日は入りません）。</p>
    {loading ? <p className="py-8 text-center text-sm text-muted-foreground">読み込み中...</p> : error ? <p role="alert" className="py-8 text-center text-sm text-destructive">成績を取得できませんでした。</p> : rows.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">対象のセラピストがいません。</p> :
      <div className="grid gap-2 lg:grid-cols-2">{rows.map(({cast, actual, salary, uncleared}) => <Card key={cast.id}><CardContent className="p-3">
        <div className="flex items-center justify-between gap-2"><p className="font-semibold break-words">{castAdminLabel(cast)}</p><p className="text-lg font-bold tabular-nums whitespace-nowrap">{yen(actual.sales)}</p></div>
        <div className="mt-2 grid grid-cols-3 gap-2 text-sm">
          <div><p className="text-xs text-muted-foreground">施術本数</p><p className="font-semibold">{actual.count}本</p></div>
          <div><p className="text-xs text-muted-foreground">本指名本数</p><p className="font-semibold">{actual.honshimei}本</p></div>
          <div><p className="text-xs text-muted-foreground">本指名率</p><p className="font-semibold text-primary">{actual.honshimeiRate == null ? "—" : actual.honshimeiRate + "%"}</p></div>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">平均客単価 {actual.count ? yen(Math.round(actual.sales/actual.count)) : "—"} ・ 確定予約 {actual.plannedCount}本 / {yen(actual.plannedSales)}</p>
        <div className="mt-2 rounded-md bg-muted/70 px-2 py-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="text-xs text-muted-foreground">女子給与<span className="ml-1">{salary.days > 0 ? `（精算 ${salary.days}日分）` : "（精算前）"}</span></span>
            <span className="font-bold tabular-nums text-primary">{yen(salary.salary)}</span>
          </div>
          {salary.salary !== salary.back && <p className="mt-0.5 text-[11px] leading-tight text-muted-foreground break-words">バック {yen(salary.back)} − 雑費・宿泊費・控除 {yen(salary.deductions)} ＋ 交通費・追加支給 {yen(salary.additions)}</p>}
          {uncleared > 0 && <p className="mt-0.5 text-[11px] leading-tight text-amber-700">未精算の施術 {uncleared}本（精算すると増えます）</p>}
        </div>
      </CardContent></Card>)}</div>}
  </div>;
}
