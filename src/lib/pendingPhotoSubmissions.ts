// 管理画面のヘッダーのベル：セラピストがマイページからアップロードした写真（cast_photo_submissions）のうち、
// まだお店が確認していないもの（status = pending）。
// 写真そのものは casts.management_photos（非公開のストック）・casts.photos（HP表示）に入っている。
// 既存の未反映ストック（通知を入れる前にアップロードされた分）は行が無いので、ここには出ない。

export interface PhotoSubmissionRow {
  id: string;
  cast_id: string | null;
  photo_url: string;
  submitted_at: string;
  status?: string | null;
}

export interface PendingPhotoSubmission {
  id: string;
  castId: string;
  photoUrl: string;
  submittedAt: string;
}

export interface PendingPhotoGroup {
  castId: string;
  /** 未確認の枚数 */
  count: number;
  latestSubmittedAt: string;
  /** 確認済みにする（reviewed）ときに更新する行のid */
  ids: string[];
  photoUrls: string[];
}

/** スタッフ画面の「セラピストから届いた写真」を開くURL（ベルから飛ぶ先） */
export const PHOTO_SUBMISSIONS_URL = "/staff?photos=1";

/** 特定のセラピストの写真管理を開く（スタッフ画面でその人の編集ダイアログの写真タブを開く） */
export const photoSubmissionUrl = (castId: string) =>
  `${PHOTO_SUBMISSIONS_URL}&cast=${encodeURIComponent(castId)}`;

/** まだ確認していないアップロードを、新しく届いた順に */
export function pendingPhotoSubmissions(rows: PhotoSubmissionRow[]): PendingPhotoSubmission[] {
  return rows
    .filter((row) => row.cast_id && row.photo_url && (row.status == null || row.status === "pending"))
    .map((row) => ({
      id: row.id,
      castId: row.cast_id as string,
      photoUrl: row.photo_url,
      submittedAt: row.submitted_at,
    }))
    .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
}

/** セラピストごとにまとめる（同じ人が何枚送っても1行）。新しく届いた人から */
export function groupPendingPhotoSubmissions(items: PendingPhotoSubmission[]): PendingPhotoGroup[] {
  const map = new Map<string, PendingPhotoGroup>();
  for (const item of items) {
    const current = map.get(item.castId);
    if (current) {
      current.count += 1;
      current.ids.push(item.id);
      current.photoUrls.push(item.photoUrl);
      if (item.submittedAt > current.latestSubmittedAt) current.latestSubmittedAt = item.submittedAt;
    } else {
      map.set(item.castId, {
        castId: item.castId,
        count: 1,
        latestSubmittedAt: item.submittedAt,
        ids: [item.id],
        photoUrls: [item.photoUrl],
      });
    }
  }
  return [...map.values()].sort((a, b) => b.latestSubmittedAt.localeCompare(a.latestSubmittedAt));
}
