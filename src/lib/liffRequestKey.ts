const STORAGE_KEY = "enka-liff-booking-request-key";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type KeyStorage = Pick<Storage, "getItem" | "setItem">;

function sessionStorageOrNull(): KeyStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function createUuid(): string {
  return crypto.randomUUID();
}

export function getOrCreateLiffRequestKey(
  storage: KeyStorage | null = sessionStorageOrNull(),
  makeUuid: () => string = createUuid,
): string {
  try {
    const existing = storage?.getItem(STORAGE_KEY);
    if (existing && UUID_RE.test(existing)) return existing;
  } catch {
    // Storage may be disabled; a memory-only key still protects in-page retries.
  }
  return rotateLiffRequestKey(storage, makeUuid);
}

export function rotateLiffRequestKey(
  storage: KeyStorage | null = sessionStorageOrNull(),
  makeUuid: () => string = createUuid,
): string {
  const next = makeUuid();
  try {
    storage?.setItem(STORAGE_KEY, next);
  } catch {
    // Keep the fresh key in memory when session storage is unavailable.
  }
  return next;
}
