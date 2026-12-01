import { useCallback, useSyncExternalStore } from "react";
import { User, Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { useNavigate } from "react-router-dom";

// ログイン状態と管理権限は、アプリ全体で1つだけ持つ（useAuth は100か所以上で使われている）。
// 以前は useAuth を呼ぶ部品ごとに、ログインの更新（トークン更新・アプリに戻ったとき）のたびに
// user_roles・user_stores・profiles を問い合わせていて、1画面で数十本になり、
// DBが遅いときにホーム画面のアプリから連打してDBを詰まらせた（2026-12-01）。
// 今は権限の確認をユーザーごとに1回だけ行い、同じユーザーのトークン更新では問い合わせない。
// このプロジェクトに user_roles テーブルは無いので見ない。管理権限は user_stores の owner / manager。

type AuthSnapshot = {
  user: User | null;
  session: Session | null;
  loading: boolean;
  isAdmin: boolean;
  displayName: string | null;
};

const BLOCKED_ADMIN_EMAIL = "saito.crow@gmail.com";
const RETRY_DELAYS_MS = [15_000, 60_000, 300_000];

let snapshot: AuthSnapshot = { user: null, session: null, loading: true, isAdmin: false, displayName: null };
const listeners = new Set<() => void>();
let started = false;
/** 権限の確認が済んでいるユーザー（null = ログインしていない、undefined = まだ） */
let checkedUserId: string | null | undefined;
let checkingUserId: string | null = null;
/** 権限を確かめられなかったユーザー。やり直しはタイマーだけで行い、ログインの更新のたびには問い合わせない */
let failedUserId: string | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let failures = 0;

function update(next: Partial<AuthSnapshot>) {
  snapshot = { ...snapshot, ...next };
  listeners.forEach((listener) => listener());
}

function clearRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

function roleCheckFailed(user: User, error: unknown, displayName: string | null) {
  // 確かめられないときは管理者として扱わない（fail closed）。時間をあけて、少ない回数だけやり直す
  console.error("Failed to verify admin role", error);
  failedUserId = user.id;
  update({ isAdmin: false, displayName, loading: false });
  const delay = RETRY_DELAYS_MS[failures];
  failures += 1;
  if (delay === undefined) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (snapshot.user?.id === user.id && checkedUserId !== user.id) startRoleCheck(user);
  }, delay);
}

/** 権限の確認を始める。onAuthStateChange の中から直接DBを呼ぶと止まることがあるので、必ず後回しにする */
function startRoleCheck(user: User) {
  if (checkingUserId === user.id) return;
  checkingUserId = user.id;
  clearRetry();
  setTimeout(() => void checkRoles(user), 0);
}

async function checkRoles(user: User) {
  try {
    const [membership, profile] = await Promise.all([
      supabase.from("user_stores").select("role").eq("user_id", user.id).in("role", ["owner", "manager"]).limit(1).maybeSingle(),
      supabase.from("profiles").select("display_name").eq("user_id", user.id).maybeSingle(),
    ]);
    if (checkingUserId === user.id) checkingUserId = null;
    // 確認している間に別のユーザーになった・ログアウトした
    if (snapshot.user?.id !== user.id) return;
    const displayName = profile.data?.display_name || user.email || null;
    if (membership.error) {
      roleCheckFailed(user, membership.error, displayName);
      return;
    }
    failures = 0;
    failedUserId = null;
    checkedUserId = user.id;
    update({ isAdmin: !!membership.data, displayName, loading: false });
  } catch (error) {
    if (checkingUserId === user.id) checkingUserId = null;
    if (snapshot.user?.id === user.id) roleCheckFailed(user, error, snapshot.displayName ?? user.email ?? null);
  }
}

function applySession(next: Session | null) {
  if (next?.user.email?.toLowerCase() === BLOCKED_ADMIN_EMAIL) {
    checkedUserId = null;
    clearRetry();
    update({ session: null, user: null, isAdmin: false, displayName: null, loading: false });
    setTimeout(() => void supabase.auth.signOut({ scope: "local" }).then(() => window.location.replace("/auth")), 0);
    return;
  }
  const user = next?.user ?? null;
  if (!user) {
    checkedUserId = null;
    checkingUserId = null;
    failedUserId = null;
    failures = 0;
    clearRetry();
    update({ session: null, user: null, isAdmin: false, displayName: null, loading: false });
    return;
  }
  if (user.id === checkedUserId || user.id === checkingUserId || user.id === failedUserId) {
    // 同じユーザーのトークン更新・アプリに戻ったとき：権限は確認済み（確認中・やり直し待ち）なので問い合わせない。
    // loading も立て直さない（画面が作り直されて、また読み込みが走るのを防ぐ）
    update({ session: next, user });
    return;
  }
  failures = 0;
  failedUserId = null;
  clearRetry();
  // 管理者権限の確認が終わるまでは認証処理中として扱う（isAdmin=false を見てログインへ戻される競合を防ぐ）
  update({ session: next, user, isAdmin: false, loading: true });
  startRoleCheck(user);
}

function start() {
  if (started) return;
  started = true;
  try { sessionStorage.removeItem("admin_pw"); } catch { /* storage unavailable */ }
  supabase.auth.onAuthStateChange((_event, nextSession) => applySession(nextSession));
  void supabase.auth.getSession().then(({ data: { session: nextSession } }) => applySession(nextSession));
}

function subscribe(listener: () => void) {
  start();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const getSnapshot = () => snapshot;

export function useAuth() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const navigate = useNavigate();

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    update({ isAdmin: false, displayName: null });
    navigate("/auth");
  }, [navigate]);

  return {
    user: state.user,
    session: state.session,
    loading: state.loading,
    isAdmin: state.isAdmin,
    displayName: state.displayName,
    signOut,
  };
}
