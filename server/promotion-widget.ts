import {
  isWidgetManager,
  verifyWidgetToken,
  widgetBearer,
  widgetDb,
  widgetSecretKey,
  widgetStore,
} from "./payment-widget.js";
import { loadPromotionWidget } from "../src/lib/promotionWidget.js";
import { promotionTaskOwner } from "../src/lib/promotionTaskOwner.js";

// iPhoneウィジェット「今日の宣伝投稿」（/api/widgets/promotion）。支払い日カレンダーと同じ専用コードで読む
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handlePromotionWidget(req: any, res: any) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET") return res.status(405).setHeader("Allow", "GET").end();
  const bearer = widgetBearer(req);
  if (!bearer) return res.status(401).end();
  const key = widgetSecretKey();
  if (!key) return res.status(503).end();
  const userId = verifyWidgetToken(key, bearer);
  if (!userId) return res.status(401).end();
  try {
    const db = widgetDb(key);
    if (!(await isWidgetManager(db, userId))) return res.status(403).end();
    return res.json(await loadPromotionWidget(db, widgetStore, promotionTaskOwner));
  } catch {
    return res.status(503).end();
  }
}
