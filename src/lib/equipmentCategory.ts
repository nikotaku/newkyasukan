export const equipmentCategories = [
  { key: "furnishings", label: "家具" },
  { key: "appliances", label: "電化製品" },
  { key: "amenities", label: "アメニティ・オイル" },
  { key: "cleaning", label: "掃除用具" },
  { key: "costumes", label: "衣装" },
  { key: "checkout", label: "レジBOX（精算関連）" },
  { key: "other", label: "その他" },
];

export function equipmentCategory(name: string, storedType?: string) {
  if (equipmentCategories.some(category => category.key === storedType)) return storedType!;
  if (/衣装|ベビードール|ビキニ/.test(name)) return "costumes";
  if (/レジ(?:box|ボックス)|釣[り]?銭|精算|封筒/i.test(name.normalize("NFKC"))) return "checkout";
  if (/乾燥機|洗濯機|ドライヤー|アイロン|ウォーマー|充電器|スピーカー|ヒーター|スイッチボット|ケトル|照明|^iPad$|置き時計/i.test(name)) return "appliances";
  if (/ソファ|テーブル|椅子|ラック|棚|ベッド|鏡|マットレス/.test(name)) return "furnishings";
  if (/洗剤|柔軟剤|カビ|クイックル|ワイパー|ゴミ袋|ブラシ|浴室用スポンジ|キッチン|コロコロ|フローリング|スクラビング|ジェルボール|アルコール/.test(name)) return "cleaning";
  if (/オイル|極液|紙パン|スポンジ|マウスウォッシュ|シャンプー|リンス|ソープ|タオル|ティッシュ|トイレットペーパー|スリッパ|ハンドペーパー|紙コップ/.test(name)) return "amenities";
  return "other";
}
