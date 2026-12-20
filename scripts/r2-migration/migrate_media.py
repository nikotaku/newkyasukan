#!/usr/bin/env python3
"""Copy every Supabase Storage object to Cloudflare R2, keeping bucket/path layout.

  Supabase bucket  cast-photos (public)  -> R2 enka-media   cast-photos/<path>
  Supabase bucket  salon-receipts (priv) -> R2 enka-private salon-receipts/<path>

Idempotent: objects already present in R2 with the same size are skipped, so
the script can be re-run to resume after an interruption.

Environment (from the vault-injected shell environment):
  SUPABASE_SERVICE_ROLE_TEMP   service_role key (Storage API download)
  SUPABASE_TEMP_TOKEN          Supabase access token (inventory via SQL); optional
  R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_PUBLIC_BUCKET, R2_PRIVATE_BUCKET
"""
import concurrent.futures
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import r2_s3  # noqa: E402

SUPABASE_URL = os.environ.get("SUPABASE_URL", "https://imrxzkivwrkqbhqfbbes.supabase.co").rstrip("/")
PROJECT_REF = "imrxzkivwrkqbhqfbbes"
SERVICE_KEY = os.environ["SUPABASE_SERVICE_ROLE_TEMP"]
BACKUP_DIR = os.environ.get("MIGRATION_BACKUP_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "migration-backup"))
MANIFEST = os.path.join(BACKUP_DIR, "manifest.jsonl")
INVENTORY_CACHE = os.path.join(BACKUP_DIR, "supabase-inventory.json")

PUBLIC_CACHE = "public, max-age=31536000, immutable"
PRIVATE_CACHE = "private, max-age=3600"

print_lock = threading.Lock()


def log(*args):
    with print_lock:
        print(*args, flush=True)


def storage_request(method, path, body=None, headers=None, timeout=120):
    h = {"apikey": SERVICE_KEY, "Authorization": f"Bearer {SERVICE_KEY}"}
    if body is not None:
        h["Content-Type"] = "application/json"
    h.update(headers or {})
    req = urllib.request.Request(f"{SUPABASE_URL}{path}", data=body, method=method, headers=h)
    return urllib.request.urlopen(req, timeout=timeout)


def list_folder(bucket, prefix):
    body = json.dumps({"prefix": prefix, "limit": 1000, "offset": 0, "sortBy": {"column": "name", "order": "asc"}}).encode()
    with storage_request("POST", f"/storage/v1/object/list/{urllib.parse.quote(bucket)}", body=body, timeout=30) as res:
        return json.loads(res.read())


def inventory_via_sql():
    token = os.environ.get("SUPABASE_TEMP_TOKEN")
    if not token:
        return None
    sql = (
        "select bucket_id, name, coalesce((metadata->>'size')::bigint, 0) as size, "
        "metadata->>'mimetype' as mimetype from storage.objects order by bucket_id, name;"
    )
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{PROJECT_REF}/database/query",
        data=json.dumps({"query": sql}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as res:
        rows = json.loads(res.read())
    return [(r["bucket_id"], r["name"], int(r["size"] or 0), r.get("mimetype")) for r in rows]


def inventory_via_api():
    out = []
    with storage_request("GET", "/storage/v1/bucket", timeout=30) as res:
        buckets = json.loads(res.read())
    for b in buckets:
        name = b.get("name") or b.get("id")
        stack = [""]
        while stack:
            prefix = stack.pop()
            rows = list_folder(name, prefix)
            for row in rows:
                nm = row.get("name")
                if not nm:
                    continue
                full = f"{prefix}/{nm}" if prefix else nm
                if row.get("id"):
                    meta = row.get("metadata") or {}
                    out.append((name, full, int(meta.get("size") or 0), meta.get("mimetype")))
                else:
                    stack.append(full)
    return out


def inventory():
    if os.path.exists(INVENTORY_CACHE) and os.environ.get("MIGRATION_REFRESH_INVENTORY") != "1":
        rows = json.load(open(INVENTORY_CACHE))
        return [tuple(r) for r in rows]
    rows = inventory_via_sql()
    if rows is None:
        rows = inventory_via_api()
    json.dump(rows, open(INVENTORY_CACHE, "w"))
    return rows


def download(bucket, path):
    quoted = urllib.parse.quote(path, safe="/")
    last = None
    for attempt in range(4):
        try:
            with storage_request("GET", f"/storage/v1/object/{urllib.parse.quote(bucket)}/{quoted}", timeout=40) as res:
                return res.read()
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (400, 404):
                raise
            if e.code in (429, 500, 502, 503, 504):
                time.sleep(2 * (attempt + 1))
        except Exception as e:
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"download failed {bucket}/{path}: {last}")


def guess_type(path: str, fallback: str | None) -> str:
    if fallback and fallback != "application/octet-stream":
        return fallback
    ext = path.lower().rsplit(".", 1)[-1] if "." in path else ""
    return {
        "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp",
        "gif": "image/gif", "avif": "image/avif", "heic": "image/heic", "heif": "image/heif",
        "mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm", "m4v": "video/x-m4v",
        "pdf": "application/pdf", "txt": "text/plain", "md": "text/markdown", "zip": "application/zip",
        "doc": "application/msword", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls": "application/vnd.ms-excel", "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "svg": "image/svg+xml", "json": "application/json",
    }.get(ext, "application/octet-stream")


def main():
    os.makedirs(BACKUP_DIR, exist_ok=True)
    os.makedirs(os.path.join(BACKUP_DIR, ".."), exist_ok=True)
    rows = inventory()
    log("supabase objects:", len(rows))

    existing = {}
    for rb in (r2_s3.DEFAULT_PUBLIC_BUCKET, r2_s3.DEFAULT_PRIVATE_BUCKET):
        for key, size in r2_s3.list_objects(rb, ""):
            existing[(rb, key)] = size
    log("r2 existing objects:", len(existing))

    work = []
    for bucket, path, size, mimetype in rows:
        if path.startswith(".") or "/." in path:
            continue
        rb = r2_s3.target_bucket(bucket)
        key = f"{bucket}/{path}"
        if size > 0 and existing.get((rb, key)) == size:
            continue
        work.append((bucket, path, {"size": size, "mimetype": mimetype}, rb, key, size))
    log("to copy:", len(work), "files,", f"{sum(w[5] for w in work)/1024/1024:.1f} MB")

    workers = int(os.environ.get("MIGRATION_WORKERS", "4"))
    max_files = int(os.environ.get("MIGRATION_MAX_FILES", "0"))
    if max_files > 0:
        work = work[:max_files]

    done = 0
    done_bytes = 0
    failures = []
    started = time.time()
    in_flight = {}
    in_flight_lock = threading.Lock()

    def heartbeat():
        while True:
            time.sleep(10)
            with in_flight_lock:
                snap = list(in_flight.items())
            now = time.time()
            log("  heartbeat done=%d in_flight=%s" % (done, [(k, round(now - t, 1)) for k, t in snap]))

    threading.Thread(target=heartbeat, daemon=True).start()

    def copy_one(item):
        b, path, meta, rb, key, size = item
        with in_flight_lock:
            in_flight[path] = time.time()
        t0 = time.time()
        data = download(b, path)
        t1 = time.time()
        ctype = guess_type(path, meta.get("mimetype"))
        cache = PUBLIC_CACHE if b in r2_s3.PUBLIC_BUCKETS else PRIVATE_CACHE
        r2_s3.put_object(rb, key, data, content_type=ctype, cache_control=cache)
        t2 = time.time()
        with in_flight_lock:
            in_flight.pop(path, None)
        if t2 - t0 > 12:
            log(f"  SLOW {b}/{path} size={len(data)} dl={t1-t0:.1f}s put={t2-t1:.1f}s")
        return len(data)

    with open(MANIFEST, "a", encoding="utf-8") as manifest:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            futures = {pool.submit(copy_one, w): w for w in work}
            for fut in concurrent.futures.as_completed(futures):
                w = futures[fut]
                try:
                    n = fut.result()
                    done += 1
                    done_bytes += n
                except Exception as e:
                    failures.append({"bucket": w[0], "path": w[1], "error": str(e)[:300]})
                    log("FAILED", w[0], w[1], str(e)[:200])
                    continue
                manifest.write(json.dumps({
                    "supabase_bucket": w[0], "path": w[1], "size": w[5],
                    "r2_bucket": w[3], "r2_key": w[4],
                    "public_url": (f"https://media.enka-salon.jp/{w[4]}" if w[3] == r2_s3.DEFAULT_PUBLIC_BUCKET else None),
                }, ensure_ascii=False) + "\n")
                manifest.flush()
                if done % 10 == 0 or done == len(work):
                    log(f"  copied {done}/{len(work)} ({done_bytes/1024/1024:.1f} MB) in {time.time()-started:.0f}s")

    log("finished:", done, "files,", f"{done_bytes/1024/1024:.1f} MB", "failures:", len(failures))
    if failures:
        json.dump(failures, open(os.path.join(BACKUP_DIR, "copy-failures.json"), "w"), ensure_ascii=False, indent=1)
        sys.exit(1)


if __name__ == "__main__":
    main()
