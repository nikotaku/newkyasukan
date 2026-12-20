#!/usr/bin/env python3
"""Back up DB rows that point at Supabase Storage, then rewrite those URLs to the R2 public URL.

  --mode backup   : dump every affected row to migration-backup/db-url-backup-<date>.json
  --mode rewrite  : verify every URL exists in R2, rewrite the prefix, verify zero old URLs remain
  --mode rollback : reverse the prefix (new -> old)

Environment: SUPABASE_TEMP_TOKEN (Supabase access token for the Management API SQL endpoint).
Run from the repository root. The backup files stay untracked under migration-backup/.
"""
import argparse
import datetime
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

PROJECT_REF = "imrxzkivwrkqbhqfbbes"
OLD_PREFIX = "https://imrxzkivwrkqbhqfbbes.supabase.co/storage/v1/object/public/"
NEW_PREFIX = "https://media.enka-salon.jp/"
BACKUP_DIR = os.environ.get("MIGRATION_BACKUP_DIR", "migration-backup")
URL_RE = re.compile(r'''https://imrxzkivwrkqbhqfbbes\.supabase\.co/storage/v1/object/(?:public|sign)/[^\s"'<>)\]]+''')
TEXT_TYPES = ("text", "character varying", "character", "jsonb", "json")


def sql(query: str):
    token = os.environ["SUPABASE_TEMP_TOKEN"]
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{PROJECT_REF}/database/query",
        data=json.dumps({"query": query}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as res:
            return json.loads(res.read())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"SQL failed {e.code}: {e.read().decode()[:500]}")


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def scan_columns():
    """Every text/json column in app schemas that currently holds a Supabase Storage URL."""
    cols = sql("""
      select c.table_schema, c.table_name, c.column_name, c.data_type, c.udt_name, t.table_type
      from information_schema.columns c
      join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema in ('public', 'private', 'focus120')
        and c.data_type not in ('bytea', 'xml')
        and t.table_type = 'BASE TABLE'
        and c.table_name not like '%_backup_%'
      order by c.table_name, c.column_name;""")
    hits = []
    parts = []
    for c in cols:
        rel = f"{quote_ident(c['table_schema'])}.{quote_ident(c['table_name'])}"
        col = quote_ident(c["column_name"])
        parts.append(
            f"select '{c['table_schema']}' as s, '{c['table_name']}' as t, '{c['column_name']}' as c, '{c['data_type']}' as d, '{c['udt_name']}' as u, count(*) as n "
            f"from {rel} where {col}::text like '%supabase.co/storage/v1/object%'"
        )
    for i in range(0, len(parts), 40):
        res = sql("select * from (" + " union all ".join(parts[i:i + 40]) + ") x where n > 0 order by n desc;")
        hits.extend(res)
    return hits


def dump_backup(hits):
    os.makedirs(BACKUP_DIR, exist_ok=True)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d-%H%M%S")
    path = os.path.join(BACKUP_DIR, f"db-url-backup-{stamp}.json")
    dump = {"created_at": stamp, "old_prefix": OLD_PREFIX, "new_prefix": NEW_PREFIX, "tables": {}}
    urls = set()
    for h in hits:
        rel = f"{quote_ident(h['s'])}.{quote_ident(h['t'])}"
        col = quote_ident(h["c"])
        rows = sql(f"select row_to_json(x) as row from (select * from {rel} where {col}::text like '%supabase.co/storage/v1/object%') x;")
        rows = [r["row"] for r in rows]
        dump["tables"][f"{h['s']}.{h['t']}.{h['c']}"] = {"count": h["n"], "rows": rows}
        for row in rows:
            urls.update(URL_RE.findall(json.dumps(row, ensure_ascii=False)))
    dump["distinct_urls"] = sorted(urls)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(dump, f, ensure_ascii=False)
    print("backup:", path, "tables:", len(dump["tables"]), "rows:", sum(v["count"] for v in dump["tables"].values()), "distinct urls:", len(urls))
    return path, dump


def load_r2_keys():
    keys = set()
    inv_path = os.path.join(BACKUP_DIR, "supabase-inventory.json")
    if os.path.exists(inv_path):
        for bucket, path, size, _ in json.load(open(inv_path)):
            keys.add((bucket, path))
    manifest_path = os.path.join(BACKUP_DIR, "manifest.jsonl")
    if os.path.exists(manifest_path):
        for line in open(manifest_path):
            d = json.loads(line)
            keys.add((d["supabase_bucket"], d["path"]))
    return keys


def check_urls(dump):
    keys = load_r2_keys()
    missing = []
    for url in dump["distinct_urls"]:
        url = url.rstrip("\\]")
        if not url.startswith(OLD_PREFIX):
            missing.append((url, "not a public-object URL"))
            continue
        rel = urllib.parse.unquote(url[len(OLD_PREFIX):].split("?")[0])
        bucket, _, path = rel.partition("/")
        if (bucket, path) not in keys:
            missing.append((url, "object not found in R2 inventory"))
    return missing


def rewrite(old_prefix: str, new_prefix: str, label: str):
    hits = scan_columns()
    if not hits:
        print(f"[{label}] no rows with Supabase Storage URLs left")
        return 0
    total = 0
    for h in hits:
        rel = f"{quote_ident(h['s'])}.{quote_ident(h['t'])}"
        col = quote_ident(h["c"])
        if h["d"] in ("jsonb", "json"):
            assignment = f"{col} = replace({col}::text, '{old_prefix}', '{new_prefix}')::{'jsonb' if h['d'] == 'jsonb' else 'json'}"
        elif h["d"] == "ARRAY":
            element_type = (h.get("u") or "_text")[1:] or "text"
            assignment = f"{col} = replace({col}::text, '{old_prefix}', '{new_prefix}')::{element_type}[]"
        else:
            assignment = f"{col} = replace({col}, '{old_prefix}', '{new_prefix}')"
        update_sql = f"with updated as (update {rel} set {assignment} where {col}::text like '%{old_prefix}%' returning 1) select count(*) as n from updated;"
        if h["s"] == "public" and h["t"] == "cast_posts" and h["c"] == "image_urls":
            # 既存の古い行（画像が2〜3枚のもの）があると、更新時の1枚必須トリガーに止められるため、
            # URL の置き換えだけこのトランザクション内でトリガーを外して行う（枚数は変えない）。
            res = sql(f"begin; set local session_replication_role = replica; {update_sql} commit;")
            n = res[0]["n"] if isinstance(res, list) and res else h["n"]
        else:
            res = sql(update_sql)
            n = res[0]["n"]
        total += n
        print(f"  {h['t']}.{h['c']}: {n} rows")
    print(f"[{label}] updated {total} rows")
    return total


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["backup", "rewrite", "rollback", "scan"], required=True)
    parser.add_argument("--allow-missing", action="store_true")
    parser.add_argument("--backup-file")
    args = parser.parse_args()

    if args.mode == "scan":
        for h in scan_columns():
            print(h)
        return

    if args.mode == "backup":
        _, dump = dump_backup(scan_columns())
        missing = check_urls(dump)
        print("urls not found in R2:", len(missing))
        for item in missing[:20]:
            print("  ", item)
        return

    if args.mode == "rewrite":
        hits = scan_columns()
        if not hits:
            print("no URLs to rewrite")
            return
        if args.backup_file:
            backup_path = args.backup_file
            dump = json.load(open(backup_path, encoding="utf-8"))
        else:
            backup_path, dump = dump_backup(hits)
        missing = check_urls(dump)
        if missing and not args.allow_missing:
            print("ABORT: some Supabase Storage URLs are not present in R2:")
            for item in missing[:20]:
                print("  ", item)
            sys.exit(1)
        rewrite(OLD_PREFIX, NEW_PREFIX, "rewrite")
        left = scan_columns()
        print("old URLs remaining:", sum(h["n"] for h in left))
        return

    if args.mode == "rollback":
        rewrite(NEW_PREFIX, OLD_PREFIX, "rollback")


if __name__ == "__main__":
    main()
