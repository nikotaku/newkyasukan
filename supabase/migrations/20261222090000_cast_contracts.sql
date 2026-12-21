-- 業務委託契約書（キャスト向け・電子署名つき）。
--   ・cast_contract_templates … 店舗ごとの正本テンプレート（タイトル・本文）。管理画面の「業務委託契約書」タブで編集し、
--     署名ページ（/cast-contract/:token）は Edge Function cast-contract がこの表を毎回読んで表示する。
--   ・cast_contract_links … キャストごとの署名リンク（推測できない UUID トークン）。管理画面で「署名URLを発行」で1人1行。
--   ・cast_contract_signatures … 締結レコード。署名日時・本名・署名日・署名画像のパス（R2 非公開 contract-documents）・
--     締結時点の本文スナップショット・IP・UA を残す。読めるのはログイン中の店舗スタッフだけ（anon には渡さない）。
-- 未ログインのキャストは Edge Function（service_role）にトークンを渡して閲覧・提出する。ほかの人の署名は公開URLから読めない。

create table if not exists public.cast_contract_templates (
  store_id uuid primary key references public.stores(id) on delete cascade,
  title text not null default '業務委託契約書',
  body text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.cast_contract_links (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  cast_id uuid not null unique references public.casts(id) on delete cascade,
  token text not null unique default gen_random_uuid()::text,
  created_at timestamptz not null default now()
);

create index if not exists cast_contract_links_store_idx
  on public.cast_contract_links (store_id, created_at desc);

create table if not exists public.cast_contract_signatures (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  cast_id uuid not null references public.casts(id) on delete cascade,
  cast_name text not null default '',
  real_name text not null,
  signed_date date,
  signed_at timestamptz not null default now(),
  contract_title text not null,
  contract_body text not null,
  template_updated_at timestamptz,
  signature_path text not null,
  ip_address text,
  user_agent text,
  agreed boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists cast_contract_signatures_store_signed_idx
  on public.cast_contract_signatures (store_id, signed_at desc);

create index if not exists cast_contract_signatures_cast_idx
  on public.cast_contract_signatures (cast_id, signed_at desc);

-- set_store_id（ログイン中の所属店舗で補完）をほかの表と同じよう付ける
drop trigger if exists trg_set_store_id on public.cast_contract_templates;
create trigger trg_set_store_id before insert on public.cast_contract_templates
  for each row execute function public.set_store_id();
drop trigger if exists trg_set_store_id on public.cast_contract_links;
create trigger trg_set_store_id before insert on public.cast_contract_links
  for each row execute function public.set_store_id();
drop trigger if exists trg_set_store_id on public.cast_contract_signatures;
create trigger trg_set_store_id before insert on public.cast_contract_signatures
  for each row execute function public.set_store_id();

alter table public.cast_contract_templates enable row level security;
alter table public.cast_contract_links enable row level security;
alter table public.cast_contract_signatures enable row level security;

drop policy if exists cast_contract_templates_staff on public.cast_contract_templates;
create policy cast_contract_templates_staff on public.cast_contract_templates
  for all to authenticated
  using (store_id in (select public.current_store_ids()))
  with check (store_id in (select public.current_store_ids()));

drop policy if exists cast_contract_links_staff on public.cast_contract_links;
create policy cast_contract_links_staff on public.cast_contract_links
  for all to authenticated
  using (store_id in (select public.current_store_ids()))
  with check (store_id in (select public.current_store_ids()));

drop policy if exists cast_contract_signatures_staff on public.cast_contract_signatures;
create policy cast_contract_signatures_staff on public.cast_contract_signatures
  for select to authenticated
  using (store_id in (select public.current_store_ids()));

do $$
declare
  t text;
begin
  foreach t in array array['cast_contract_templates', 'cast_contract_links', 'cast_contract_signatures'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'store_isolation') then
      execute format('create policy "store_isolation" on public.%I as restrictive for all to authenticated using (store_id in (select public.current_store_ids())) with check (store_id in (select public.current_store_ids()))', t);
    end if;
  end loop;
end $$;

revoke all on public.cast_contract_templates from anon, authenticated;
grant select, insert, update on public.cast_contract_templates to authenticated;

revoke all on public.cast_contract_links from anon, authenticated;
grant select, insert, update, delete on public.cast_contract_links to authenticated;

revoke all on public.cast_contract_signatures from anon, authenticated;
grant select on public.cast_contract_signatures to authenticated;

-- 初期テンプレート（仮雛形。正式版が届いたら管理画面で差し替える）。
-- 署名ページ・締結後のスナップショットはこの本文を使う。
insert into public.cast_contract_templates (store_id, title, body)
select
  s.id,
  '業務委託契約書',
  replace($tpl$業務委託契約書

艶華（以下「甲」という。）と、本書に電子署名する者（以下「乙」という。）は、乙が甲の店舗（以下「本店舗」という。）において行う施術・接客・清掃その他これらに付随する業務（以下「本業務」という。）の業務委託について、次のとおり契約する。

第1条（委託業務及び契約の性質）
1. 甲は乙に対し、本業務を委託し、乙はこれを受託する。
2. 本契約は業務委託契約であり、甲乙間に雇用、労働者派遣その他これらに類する関係を生じさせるものではない。乙は自己の責任と判断で本業務を行う。

第2条（契約期間）
1. 本契約の期間は、乙が電子署名した日から1年間とする。
2. 期間満了の1か月前までに甲乙いずれからも申し出がないときは、同一の条件でさらに1年間延長され、以後も同様とする。

第3条（報酬及び支払）
1. 甲は乙に対し、甲の定める報酬規定に従って本業務の報酬を支払う。
2. 報酬の算定方法、支払期日及び控除項目は、本店舗の規定（店舗内の掲示、マニュアル、公式LINE等による通知を含む。）による。

第4条（業務の遂行）
1. 乙は、本店舗のルール、接客マニュアル及び甲の指示を守り、誠実に本業務を行わなければならない。
2. 乙は、出勤・退勤の連絡その他甲の定める手続きを守り、無断の欠勤・遅刻・早退をしてはならない。
3. 乙は、本業務で知り得た顧客その他の関係者の情報を、第三者に漏らしてはならない。
4. 乙は、甲の許可なく、お客様に対し店外での営業、勧誘、連絡先の交換等をしてはならない。

第5条（マンション内での振る舞い）
1. 本店舗はマンションの一室にある。乙は、本店舗内にとどまらず、エントランス、エレベーター、廊下、階段、駐輪場、ゴミ置き場その他の共用部分を含むマンション内では、居住者、管理会社その他関係者に迷惑、不安又は不信感を与える行為をしてはならない。
2. 乙は、マンション内で次の行為をしてはならない。
(1) 本店舗の場所、部屋番号、店舗名、又は本店舗で営業していることを、居住者、管理会社、近隣、SNSその他の第三者に知らせ、示唆し、又は漏らす行為
(2) 共用部分での立ち話、電話、大きな声での会話、音を出す行為その他騒音や不審さを与える行為
(3) 宅配物、私物、ゴミ等を共用部分や本店舗のドアの外に放置する行為
(4) マンションの許可なく共用部分で喫煙、撮影、勧誘等をする行為
(5) 複数人での来店・出入り、長時間の立ち寄りその他居住者や管理会社に不審に思われる態様で入退室する行為
(6) その他、マンションの管理規約、管理会社の指示又は甲の指示に反する行為

第6条（ゴミ捨てのルール）
1. 乙は、本店舗及びマンションの定めるゴミの分別、収集日、収集場所及び出し方のルールを守らなければならない。
2. 乙は、収集日でない日時や指定場所以外にゴミを出す行為、分別を守らない行為、本店舗のゴミを放置する行為、その他管理会社や近隣から注意を受ける行為をしてはならない。
3. 乙は、退勤時に、甲の定める清掃チェックシート・ゴミの持ち帰りを含む清掃及び戸締まりのルールを守らなければならない。

第7条（損害賠償）
1. 乙が第5条又は第6条に違反し、又は乙の故意若しくは過失により、マンションの管理会社、オーナー、居住者、近隣その他の第三者から甲に対し注意、指導、苦情、損害賠償の請求その他の措置がされた場合、又は本店舗の利用・営業が第三者に発覚した場合、乙は、甲が被った損害の全部（原状回復費用、違約金、損害賠償金、契約解除に伴う費用、引越費用、弁護士費用その他一切の費用を含む。）を甲に対し賠償しなければならない。
2. 前項の場合、甲は乙に対し何らの催告を要せず本契約を解除することができる。
3. 第1項の賠償は、本契約の終了後も乙を拘束する。

第8条（禁止行為）
乙は、次の行為をしてはならない。
(1) 本店舗の信用を著しく損なう行為
(2) お客様に対する暴言、威圧、過度な勧誘その他不適切な行為
(3) 本店舗の備品、備蓄品その他の物品を私的に利用し、又は持ち出す行為
(4) 他のセラピストの業務を妨害し、又は店舗の秩序を乱す行為
(5) その他甲が本業務の遂行に不適切と判断する行為

第9条（契約の解除）
1. 甲は、乙が本契約に違反したとき、本業務の遂行に支障があるとき、その他やむを得ない事由が生じたときは、いつでも本契約を解除することができる。
2. 乙は、30日前までに甲に対し書面又は電子メール等で申し出ることにより、本契約を終了することができる。

第10条（秘密保持・個人情報）
1. 乙は、本業務により知り得た甲、本店舗、お客様その他の関係者の秘密情報及び個人情報を、本契約期間中及び終了後も第三者に開示し、又は漏らしてはならない。
2. 乙は、個人情報の取扱いについて、関係法令及び甲の定めに従う。

第11条（電子署名）
1. 甲乙は、本契約の締結に電子署名（電磁的記録による署名）を用いることに同意する。
2. 本契約は、乙が署名ページで本契約書の内容を確認し、同意のうえ、本名・署名日・手書き署名を電磁的に記録した時点で効力を生じる。
3. 甲は、前項の記録（署名画像、署名日時、IPアドレス、端末情報及び締結時の本契約書の本文を含む。）を、本契約の証拠として保存する。

第12条（協議・管轄）
1. 本契約に定めのない事項及び本契約の解釈に疑義が生じたときは、甲乙誠意をもって協議する。
2. 本契約に関する紛争は、甲の本店所在地を管轄する地方裁判所を第一審の専属的合意管轄裁判所とする。

（以上）

乙は、本書の内容を確認し、同意のうえ、以下に電子署名する。$tpl$, '艶華', coalesce(nullif(s.name, ''), '艶華'))
from public.stores s
on conflict (store_id) do nothing;
