import { createHash } from "node:crypto";
import type { Page, Locator } from "playwright-core";
import { clickWithScopedConfirmation } from "./playwright-actions.js";
import { clickEstamaScheduleSave, ensureAdminLogin } from "./estama-automation.js";
import {
  ATTENDANCE_ROW_TITLE,
  ESTAMA_GUEST_APPEAL_URL,
  ESTAMA_JOB_APPEAL_URL,
  GUEST_APPEAL_ROWS,
  JOB_APPEAL_ROWS,
  appealRowOutcome,
  readAppealRow,
  summarizeAppealRows,
  type AppealRowOutcome,
  type AppealRowSpec,
} from "./estama-appeal-rows.js";
import { postEstamaStoreNewsOnPage, type EstamaStoreNewsArticle } from "./estama-store-news.js";

type Task = {kind:string;body:string;expires_at:string;article?:EstamaStoreNewsArticle;coupon?:{id:string;name:string}};
type Result = {status:"sent"|"skipped"|"review";detail:Record<string,unknown>};
async function menu(page:Page,label:RegExp) {
  await page.goto("https://estama.jp/admin/",{waitUntil:"domcontentloaded"});
  await ensureAdminLogin(page);
  const link=page.getByRole("link",{name:label}).first();
  const path=await link.getAttribute("href",{timeout:5000});
  const url=new URL(path || "",page.url());
  if(url.origin!=="https://estama.jp" || !url.pathname.startsWith("/admin/") || !path) throw new Error("店舗メニューを特定できません");
  await page.goto(url.href,{waitUntil:"domcontentloaded"});
  await ensureAdminLogin(page);
}
const checkTime=(until:string)=>{if(Date.parse(until)<=Date.now()) throw new Error("掲載期限を過ぎました");};
function submitAction(scope:Locator, pattern:RegExp) {
  return scope.getByRole("button",{name:pattern}).or(scope.getByRole("link",{name:pattern}));
}
async function one(scope:Locator) {
  if(await scope.count()!==1 || !await scope.isVisible()) throw new Error("対象の操作欄を特定できません");
  return scope;
}
export async function runPrTask(page:Page,task:Task,shopId:string,reserveInvite:(key:string,couponId:string)=>Promise<boolean>):Promise<Result> {
  checkTime(task.expires_at);
  if(task.kind==="invites"){
    if(!task.coupon) return {status:"skipped",detail:{message:"有効なクーポンがありません"}};
    await menu(page,/^(?:招待待ち(?:ユーザー)?(?:一覧)?|招待メッセージ(?:管理)?)$/);
    const cards=page.locator("tr:visible, li:visible, article:visible").filter({hasText:/招待待ち/}).filter({hasText:/PREMIUM|プレミアム/i});
    let sent=0;
    for(const card of await cards.all()){
      const send=submitAction(card,/^招待(?:メッセージを送信|を送る|する)$/);
      if(await send.count()!==1) continue;
      const id=await card.getAttribute("data-user-id") || await card.locator("input[name='user_id']").first().getAttribute("value",{timeout:500}).catch(()=>null);
      if(!id || !/^[a-zA-Z0-9_-]{1,90}$/.test(id)) throw new Error("招待先を識別できません");
      // Open only the compose form; submission occurs after recipient and coupon verification.
      const editor=card.locator("form").filter({has:page.locator("textarea")});
      if(await editor.count()!==1) throw new Error("招待文・クーポンの入力画面を確認してください");
      const field=await one(editor.locator("textarea:visible"));
      const coupon=await one(editor.locator("select:visible").filter({has:page.getByRole("option",{name:task.coupon.name,exact:true})}));
      await field.fill(task.body);
      await coupon.selectOption({label:task.coupon.name});
      const button=await one(submitAction(editor,/^(?:招待する|招待メッセージを送信|送信する)$/));
      checkTime(task.expires_at);
      const key=createHash("sha256").update(shopId+"|"+id).digest("hex");
      if(!await reserveInvite(key,task.coupon.id)) continue;
      await clickWithScopedConfirmation(page,button);
      if(!await page.getByText(/招待メッセージを送信しました|招待が完了しました/).isVisible()) return {status:"review",detail:{message:"招待の送信結果を確認できません",sent}};
      sent++;
      // Navigation may replace the recipient list. Never reuse the old list.
      break;
    }
    return {status:sent?"sent":"skipped",detail:{message:sent?"招待メッセージとクーポンを送信":"対象者または新しい招待先なし",sent}};
  }
  // ニュースは4種類（今すぐご案内・本日の出勤・セラピスト紹介・クーポン紹介）とも、記事の画像を付けてエステ魂のニュースへ
  if(task.kind.startsWith("news") && task.article) {
    const result=await postEstamaStoreNewsOnPage(page,task.article,"https://estama.jp/shop/"+encodeURIComponent(shopId)+"/newslist/");
    return {status:"sent",detail:{url:result.url}};
  }
  if(task.kind==="realtime" || task.kind==="recruiting"){
    const label=task.kind==="realtime" ? /^リアルタイム集客$/ : /^リアルタイム求人$/;
    const category=task.kind==="realtime"?"guest":"job";
    const url="https://estama.jp/admin/"+category+"/realtime/edit/update/";
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await ensureAdminLogin(page,"#PostContent");
    const field=page.locator("#PostContent");
    const title=page.locator("#PostTitle");
    await title.fill(task.kind==="realtime"?"本日のご案内":"セラピスト募集のお知らせ");
    const form=page.locator("body");
    const limit=await field.getAttribute("maxlength");
    if(limit && task.body.length>Number(limit)) throw new Error("媒体の文字数上限を超えています");
    await field.fill(task.body);
    const button=await one(form.getByText("更新する",{exact:true}).filter({visible:true}));
    checkTime(task.expires_at);
    await clickWithScopedConfirmation(page,button);
    await menu(page,label);
    const published=page.getByText(task.body,{exact:true}).filter({visible:true});
    if(!await published.count()) return {status:"review",detail:{message:"保存後の本文を確認できません"}};
    return {status:"sent",detail:{message:"掲載本文を確認"}};
  }
  if(task.kind==="attendance") return attendanceAppeal(page,task);
  if(task.kind!=="job_appeal" && task.kind!=="guest_appeal") throw new Error("配信対象を確認できません");
  return rowAppeals(page,task,task.kind==="job_appeal"?ESTAMA_JOB_APPEAL_URL:ESTAMA_GUEST_APPEAL_URL,task.kind==="job_appeal"?JOB_APPEAL_ROWS:GUEST_APPEAL_ROWS);
}

// 表の行（th の a[title="…"] がある tr）。メニューにも同じ文字があるので、文字ではなく表の中で探す
const appealRow=(page:Page,title:string)=>page.locator(".l-appeal_contents_box tr, table tr").filter({has:page.locator(`th a[title="${title}"]`)}).first();
async function openAppealPage(page:Page,url:string) {
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await ensureAdminLogin(page);
}
async function readRow(page:Page,title:string) {
  const row=appealRow(page,title);
  if(!await row.count()) return null;
  return readAppealRow(await row.innerText());
}

// 「アピールする」（a[data-post="single_appeal_exec"]）を行ごとに1回ずつ押す。残りが1つ減ったかを開き直して確かめる
async function rowAppeals(page:Page,task:Task,url:string,rows:AppealRowSpec[]):Promise<Result> {
  const results:Array<{title:string;outcome:AppealRowOutcome;before?:unknown;after?:unknown}>=[];
  for(const spec of rows){
    checkTime(task.expires_at);
    await openAppealPage(page,url);
    const before=await readRow(page,spec.title);
    if(!before){results.push({title:spec.title,outcome:"review"});break;}
    if(before.remaining===null){results.push({title:spec.title,outcome:"review",before});break;}
    if(before.remaining<1){results.push({title:spec.title,outcome:"skipped",before});continue;}
    const button=appealRow(page,spec.title).locator(`a[data-post="single_appeal_exec"][data-row="${spec.dataRow}"]`);
    if(await button.count()!==1){results.push({title:spec.title,outcome:"review",before});break;}
    await clickWithScopedConfirmation(page,button);
    await page.waitForTimeout(1500);
    await openAppealPage(page,url);
    const after=await readRow(page,spec.title) ?? {remaining:null,last:null};
    const outcome=appealRowOutcome(before,after);
    results.push({title:spec.title,outcome,before,after});
    // 結果が分からないときは、二重に押さないよう残りの行も止める
    if(outcome==="review") break;
  }
  const status=summarizeAppealRows(results);
  const message=results.map((row)=>row.title+"："+({sent:"済み",skipped:"残り0回",review:"要確認"}[row.outcome])).join("／");
  return {status,detail:{message,rows:results}};
}

// 出勤情報は「編集する」＝出勤表（/admin/schedule/）で出勤を保存し直すと上位になる。
// 今日の出勤がある人の個別の出勤設定を、値を変えずにそのまま保存する（シフト同期と同じ保存処理）
async function attendanceAppeal(page:Page,task:Task):Promise<Result> {
  await openAppealPage(page,ESTAMA_GUEST_APPEAL_URL);
  const before=await readRow(page,ATTENDANCE_ROW_TITLE);
  if(!before || before.remaining===null) return {status:"review",detail:{message:"出勤情報の残り回数を読み取れません"}};
  if(before.remaining<1) return {status:"skipped",detail:{message:"残り0回",before}};
  await page.goto("https://estama.jp/admin/schedule/",{waitUntil:"domcontentloaded"});
  await ensureAdminLogin(page);
  const links=await page.locator('a[href*="/admin/schedule/"]').evaluateAll((elements)=>elements.map((element)=>{
    const card=element.closest("li, tr, article, div");
    return {href:(element as HTMLAnchorElement).href,text:(card?.textContent||"").replace(/\s+/g," ").trim()};
  }));
  const working=links.filter((link)=>/\/admin\/schedule\/\d+\/?$/.test(new URL(link.href).pathname) && /本日の出勤[:：]\s*\d/.test(link.text));
  const target=working[0] ?? links.find((link)=>/\/admin\/schedule\/\d+\/?$/.test(new URL(link.href).pathname));
  if(!target) return {status:"review",detail:{message:"出勤表にセラピストの出勤設定が見つかりません",before}};
  checkTime(task.expires_at);
  await page.goto(target.href,{waitUntil:"domcontentloaded"});
  await ensureAdminLogin(page);
  const field=page.locator('select[name$="[select][select_start]"]').first();
  if(!await field.count()) return {status:"review",detail:{message:"出勤設定の画面を確認できません",before}};
  await clickEstamaScheduleSave(page,field);
  await openAppealPage(page,ESTAMA_GUEST_APPEAL_URL);
  const after=await readRow(page,ATTENDANCE_ROW_TITLE) ?? {remaining:null,last:null};
  const outcome=appealRowOutcome(before,after);
  return {status:outcome,detail:{before,after,message:"出勤情報：残り "+before.remaining+" → "+(after.remaining??"不明")+" 回／最終 "+(after.last||"不明")}};
}
