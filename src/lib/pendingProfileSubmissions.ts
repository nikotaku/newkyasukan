// 管理画面のヘッダーのベル：セラピストがマイページから送ったプロフィール（cast_profile_submissions）のうち、
// まだお店が「反映する／見送る」をしていないもの（status = pending）。
// スタッフ画面の「📝 セラピストから届いたプロフィール」と同じ判定。確認するまでベルに残る。

export interface ProfileSubmissionRow {
  id: string;
  cast_id: string | null;
  fields?: Record<string, unknown> | null;
  submitted_at: string;
  status?: string | null;
}

export interface PendingProfileSubmission {
  id: string;
  castId: string;
  submittedAt: string;
  /** 本人が入れて送った項目数（見比べる前の目安） */
  fieldCount: number;
}

/** スタッフ画面の「セラピストから届いたプロフィール」を開くURL（ベルから飛ぶ先） */
export const PROFILE_SUBMISSIONS_URL = "/staff?profiles=1";

/** 特定のセラピストの提出を開く（スタッフ画面でその人の分を先頭に出す） */
export const profileSubmissionUrl = (castId: string) =>
  `${PROFILE_SUBMISSIONS_URL}&cast=${encodeURIComponent(castId)}`;

/** まだ確認していない提出を、新しく届いた順に */
export function pendingProfileSubmissions(rows: ProfileSubmissionRow[]): PendingProfileSubmission[] {
  return rows
    .filter((row) => row.cast_id && (row.status == null || row.status === "pending"))
    .map((row) => ({
      id: row.id,
      castId: row.cast_id as string,
      submittedAt: row.submitted_at,
      fieldCount: row.fields ? Object.keys(row.fields).filter((key) => row.fields?.[key] != null).length : 0,
    }))
    .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
}
