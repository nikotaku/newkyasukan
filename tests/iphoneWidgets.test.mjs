import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const script=await readFile(new URL("../public/widgets/enka.js",import.meta.url),"utf8");
async function render(mode, instant, fails=false, files=new Map(), openings=[]){
  const labels=[], paths=[], stacks=[];
  let root;
  class Widget{
    constructor(){this.texts=[];}
    addStack(){const s=new Widget();stacks.push(s);return s;}
    layoutVertically(){} addSpacer(){} setPadding(){}
    addText(value){labels.push(value);this.texts.push(value);return {};}
  }
  class ListWidget extends Widget{constructor(){super();root=this;}}
  class Clock extends Date{static now(){return Date.parse(instant);}}
  class Request{
    constructor(url){paths.push(url);}
    async loadJSON(){
      if(fails)throw Error();
      this.response={statusCode:200};
      const date=paths[0].split("month=")[1]||"2027-01";
      const days=Array.from({length:31},(_,i)=>({date:date+"-"+String(i+1).padStart(2,"0"),shifts:[{name:"テスト",start:"11:00",end:"15:00"}]}));
      return {updatedAt:instant,days,openings,path:mode==="availability"?"/admin-schedule?new=1":"/schedule"};
    }
  }
  const fm={documentsDirectory:()=>"/cache",joinPath:(d,p)=>d+"/"+p,fileExists:p=>files.has(p),readString:p=>files.get(p),writeString:(p,v)=>files.set(p,v)};
  const globals={args:{widgetParameter:mode},config:{runsInWidget:true},ListWidget,Color:class{},Size:class{},Date:Clock,Request,FileManager:{local:()=>fm},Font:{systemFont:()=>0,boldSystemFont:()=>0},Script:{setWidget(){},complete(){}}};
  await vm.runInNewContext("(async()=>{"+script+"})()",globals);
  return {labels,paths,files,stacks,root};
}
test("空き状況は押すと予約表の新規予約を開く",async()=>{
  const cast="11111111-2222-4333-8444-555555555555";
  const openings=[{name:"テスト",time:"13:00",path:"/admin-schedule?new=1&cast="+cast+"&date=2026-12-01&time=13%3A00"},{name:"旧形式",time:"14:00"}];
  const {root,stacks}=await render("availability","2026-12-01T03:00:00Z",false,new Map(),openings);
  assert.equal(root.url,"https://enka-salon.jp/admin-schedule?new=1");
  const linked=stacks.filter(s=>s.url);
  assert.equal(linked.length,1);
  assert.equal(linked[0].url,"https://enka-salon.jp"+openings[0].path);
  assert.deepEqual(linked[0].texts,["テスト　13:00〜","予約 ›"]);
  const offline=await render("availability","2026-12-01T03:00:00Z",true);
  assert.equal(offline.root.url,"https://enka-salon.jp/admin-schedule?new=1");
});
test("日本時間の年越しと翌月",async()=>{
  const before=await render("monthly","2026-12-31T14:59:00Z");
  assert.match(before.paths[0],/month=2026-12$/);
  const after=await render("monthly","2026-12-31T15:00:00Z");
  assert.match(after.paths[0],/month=2027-01$/);
  assert.ok(after.labels.includes("31"));
  assert.match((await render("next","2026-12-31T14:59:00Z")).paths[0],/month=2027-01$/);
});
test("取得失敗時は種類別の前回値と更新未完了を表示",async()=>{
  const {files}=await render("count","2026-12-01T02:00:00Z");
  const fallback=await render("count","2026-12-01T05:00:00Z",true,files);
  assert.ok(fallback.labels.includes("テスト　31日"));
  assert.ok(fallback.labels.some(v=>v.includes("更新未完了")));
  const empty=await render("today","2026-12-01T05:00:00Z",true,files);
  assert.ok(empty.labels.includes("公開情報を取得できませんでした"));
});
