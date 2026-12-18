-- Promote room_supplies to the source of truth for room-by-room consumable stock.
-- Preserve known per-room quantities, but never copy a legacy shared quantity into every room.
WITH target_store AS (
  SELECT id FROM public.stores WHERE slug = 'tsuyaka'
), source_catalog AS (
  SELECT i.store_id,
         btrim(i.name) AS name,
         coalesce(nullif(i.unit, ''), '個') AS unit,
         coalesce(nullif(i.category, ''),
           CASE WHEN i.name ~ '(洗剤|柔軟剤|カビ|クイックル|ワイパー|ゴミ袋|ブラシ|キッチン|コロコロ|フローリング|スクラビング|ジェルボール|アルコール)'
                THEN 'cleaning' ELSE 'amenities' END) AS category,
         i.notes,
         0 AS source_priority,
         i.created_at AS source_time
  FROM public.room_supplies i
  JOIN target_store s ON s.id = i.store_id
  WHERE btrim(i.name) <> ''

  UNION ALL

  SELECT e.store_id,
         btrim(e.name) AS name,
         coalesce(nullif(e.unit, ''), '個') AS unit,
         CASE WHEN e.item_type = 'cleaning'
                    OR e.name ~ '(洗剤|柔軟剤|カビ|クイックル|ワイパー|ゴミ袋|ブラシ|キッチン|コロコロ|フローリング|スクラビング|ジェルボール|アルコール)'
              THEN 'cleaning' ELSE 'amenities' END AS category,
         e.notes,
         1 AS source_priority,
         e.updated_at AS source_time
  FROM public.facility_equipment e
  JOIN target_store s ON s.id = e.store_id
  WHERE e.item_type IN ('amenities', 'cleaning', 'consumables')
     OR e.name ~ '(オイル|極液|紙パン|スポンジ|マウスウォッシュ|シャンプー|リンス|ソープ|タオル|ティッシュ|トイレットペーパー|スリッパ|ハンドペーパー|紙コップ|洗剤|柔軟剤|カビ|クイックル|ワイパー|ゴミ袋|ブラシ|キッチン|コロコロ|フローリング|スクラビング|ジェルボール|アルコール)'

  UNION ALL

  SELECT s.id AS store_id, 'ハンドペーパー' AS name, '個' AS unit, 'amenities' AS category,
         NULL::text AS notes, 2 AS source_priority, now() AS source_time
  FROM target_store s
), catalog AS (
  SELECT DISTINCT ON (store_id, name)
         store_id, name, unit, category, notes
  FROM source_catalog
  ORDER BY store_id, name, source_priority, source_time DESC
)
INSERT INTO public.room_supplies
  (room_id, store_id, name, quantity, quantity_confirmed, unit, category, notes)
SELECT r.id,
       r.store_id,
       c.name,
       coalesce(legacy.quantity, 0),
       legacy.quantity IS NOT NULL,
       c.unit,
       c.category,
       c.notes
FROM catalog c
JOIN public.rooms r ON r.store_id = c.store_id
LEFT JOIN LATERAL (
  SELECT e.quantity
  FROM public.facility_equipment e
  WHERE e.store_id = r.store_id
    AND btrim(e.name) = c.name
    AND e.custom_fields->>'__room_id' = r.id::text
    AND (e.item_type IN ('amenities', 'cleaning', 'consumables')
      OR e.name ~ '(オイル|極液|紙パン|スポンジ|マウスウォッシュ|シャンプー|リンス|ソープ|タオル|ティッシュ|トイレットペーパー|スリッパ|ハンドペーパー|紙コップ|洗剤|柔軟剤|カビ|クイックル|ワイパー|ゴミ袋|ブラシ|キッチン|コロコロ|フローリング|スクラビング|ジェルボール|アルコール)')
  ORDER BY e.updated_at DESC, e.created_at DESC
  LIMIT 1
) legacy ON true
WHERE NOT EXISTS (
  SELECT 1 FROM public.room_supplies existing
  WHERE existing.room_id = r.id AND existing.store_id = r.store_id AND btrim(existing.name) = c.name
);

NOTIFY pgrst, 'reload schema';
