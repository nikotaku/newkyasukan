#!/usr/bin/env python3
"""Minimal Cloudflare R2 S3 client (SigV4) used by the 艶華OS media migration.

Environment:
  R2_ACCOUNT_ID        Cloudflare account id (defaults to the enka-salon.jp account)
  R2_ACCESS_KEY_ID     R2 API token Access Key ID
  R2_SECRET_ACCESS_KEY R2 API token Secret Access Key
  R2_PUBLIC_BUCKET     bucket for public assets (default enka-media)
  R2_PRIVATE_BUCKET    bucket for private assets (default enka-private)
"""
import datetime
import hashlib
import hmac
import os
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

ACCOUNT_ID = os.environ.get("R2_ACCOUNT_ID", "a42d24c5dc004baf24ff7803213585f8")
HOST = f"{ACCOUNT_ID}.r2.cloudflarestorage.com"
REGION = "auto"
SERVICE = "s3"

# Supabase Storage buckets that are public today -> R2 public bucket (custom domain)
PUBLIC_BUCKETS = {
    "cast-photos",
    "banner-images",
    "knowledge-images",
    "knowledge-files",
    "article-images",
    "entry-photos",
    "facility-manuals",
    "room-photos",
    "estama-sync-evidence",
    "manager-post-images",
    "reading-voice",
}
# Everything else (promotion-assets, salon-receipts, estama-job-screenshots,
# line-customer-media, transport-receipts, contract-documents, ai-editor-images,
# cleaning-reports, ...) goes to the private bucket.
DEFAULT_PUBLIC_BUCKET = os.environ.get("R2_PUBLIC_BUCKET", "enka-media")
DEFAULT_PRIVATE_BUCKET = os.environ.get("R2_PRIVATE_BUCKET", "enka-private")


def target_bucket(supabase_bucket: str) -> str:
    return DEFAULT_PUBLIC_BUCKET if supabase_bucket in PUBLIC_BUCKETS else DEFAULT_PRIVATE_BUCKET


def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _signing_key(secret: str, date: str) -> bytes:
    k = _sign(("AWS4" + secret).encode("utf-8"), date)
    k = _sign(k, REGION)
    k = _sign(k, SERVICE)
    k = _sign(k, "aws4_request")
    return k


def _canonical_uri(path: str) -> str:
    return "/" + urllib.parse.quote(path.lstrip("/"), safe="/-_.~")


def request(method: str, path: str, query: dict | None = None, body: bytes | None = None,
            headers: dict | None = None, timeout: int = 120):
    access = os.environ["R2_ACCESS_KEY_ID"]
    secret = os.environ["R2_SECRET_ACCESS_KEY"]
    now = datetime.datetime.now(datetime.timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date = now.strftime("%Y%m%d")
    payload_hash = hashlib.sha256(body or b"").hexdigest()
    headers = dict(headers or {})
    headers["host"] = HOST
    headers["x-amz-content-sha256"] = payload_hash
    headers["x-amz-date"] = amz_date
    if body is not None:
        headers["content-length"] = str(len(body))

    query = query or {}
    canonical_query = "&".join(
        f"{urllib.parse.quote(k, safe='-_.~')}={urllib.parse.quote(str(v), safe='-_.~')}"
        for k, v in sorted(query.items())
    )
    lower_headers = {k.lower(): str(v).strip() for k, v in headers.items()}
    signed_headers = ";".join(sorted(lower_headers))
    canonical_headers = "".join(f"{k}:{lower_headers[k]}\n" for k in sorted(lower_headers))
    canonical_request = "\n".join([
        method,
        _canonical_uri(path),
        canonical_query,
        canonical_headers,
        signed_headers,
        payload_hash,
    ])
    scope = f"{date}/{REGION}/{SERVICE}/aws4_request"
    string_to_sign = "\n".join([
        "AWS4-HMAC-SHA256",
        amz_date,
        scope,
        hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
    ])
    signature = hmac.new(_signing_key(secret, date), string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    headers["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={access}/{scope}, SignedHeaders={signed_headers}, Signature={signature}"
    )
    url = f"https://{HOST}{_canonical_uri(path)}" + (f"?{canonical_query}" if canonical_query else "")
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, dict(res.headers), res.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def list_objects(bucket: str, prefix: str = ""):
    """Return list of (key, size) for every object in bucket under prefix."""
    out = []
    token = None
    while True:
        q = {"list-type": "2", "max-keys": "1000"}
        if prefix:
            q["prefix"] = prefix
        if token:
            q["continuation-token"] = token
        status, _, data = request("GET", f"/{bucket}", query=q)
        if status != 200:
            raise RuntimeError(f"list {bucket} failed {status}: {data[:300]!r}")
        root = ET.fromstring(data)
        ns = {"s3": "http://s3.amazonaws.com/doc/2006-03-01/"}
        for item in root.findall("s3:Contents", ns):
            out.append((item.findtext("s3:Key", namespaces=ns), int(item.findtext("s3:Size", namespaces=ns) or 0)))
        truncated = (root.findtext("s3:IsTruncated", namespaces=ns) or "").lower() == "true"
        token = root.findtext("s3:NextContinuationToken", namespaces=ns)
        if not truncated or not token:
            break
    return out


def get_object(bucket: str, key: str):
    status, headers, data = request("GET", f"/{bucket}/{key}")
    if status != 200:
        raise RuntimeError(f"get {bucket}/{key} failed {status}: {data[:200]!r}")
    return headers, data


def head_object(bucket: str, key: str):
    status, headers, _ = request("HEAD", f"/{bucket}/{key}")
    return status, headers


def put_object(bucket: str, key: str, body: bytes, content_type: str = "application/octet-stream",
               cache_control: str | None = "public, max-age=31536000, immutable"):
    headers = {"content-type": content_type}
    if cache_control:
        headers["cache-control"] = cache_control
    status, _, data = request("PUT", f"/{bucket}/{key}", body=body, headers=headers)
    if status not in (200, 201):
        raise RuntimeError(f"put {bucket}/{key} failed {status}: {data[:300]!r}")
    return status


def delete_object(bucket: str, key: str):
    status, _, data = request("DELETE", f"/{bucket}/{key}")
    if status not in (200, 204):
        raise RuntimeError(f"delete {bucket}/{key} failed {status}: {data[:200]!r}")


if __name__ == "__main__":
    for b in (DEFAULT_PUBLIC_BUCKET, DEFAULT_PRIVATE_BUCKET):
        objs = list_objects(b, "")
        print(b, len(objs), sum(s for _, s in objs))
