import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

test('consumables are present in every Tsuyaka room without copying shared counts across rooms', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE stores (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text);
      CREATE TABLE rooms (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid, name text);
      CREATE TABLE room_supplies (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), room_id uuid, store_id uuid, name text,
        quantity int NOT NULL DEFAULT 0, unit text, category text, notes text,
        quantity_confirmed boolean NOT NULL DEFAULT true, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
      );
      CREATE TABLE facility_equipment (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id uuid, item_type text, name text,
        quantity int NOT NULL DEFAULT 1, unit text, notes text, custom_fields jsonb DEFAULT '{}',
        created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
      );
      INSERT INTO stores(slug) VALUES ('tsuyaka'), ('other');
      INSERT INTO rooms(store_id,name) SELECT id,'華月' FROM stores WHERE slug='tsuyaka';
      INSERT INTO rooms(store_id,name) SELECT id,'朧月' FROM stores WHERE slug='tsuyaka';
      INSERT INTO rooms(store_id,name) SELECT id,'艶月' FROM stores WHERE slug='tsuyaka';
      INSERT INTO rooms(store_id,name) SELECT id,'他店ルーム' FROM stores WHERE slug='other';
      INSERT INTO room_supplies(room_id,store_id,name,quantity,unit,category,quantity_confirmed)
        SELECT r.id,r.store_id,'既存品',6,'個','amenities',true FROM rooms r WHERE r.name='華月';
      INSERT INTO facility_equipment(store_id,item_type,name,quantity,unit,custom_fields)
        SELECT r.store_id,'amenities','ハンドペーパー',0,'個',jsonb_build_object('__shared_rooms','all') FROM rooms r WHERE r.name='華月';
      INSERT INTO facility_equipment(store_id,item_type,name,quantity,unit,custom_fields)
        SELECT r.store_id,'amenities','ハンドソープ',3,'本',jsonb_build_object('__room_id',r.id::text) FROM rooms r WHERE r.name='華月';
      INSERT INTO room_supplies(room_id,store_id,name,quantity,unit,category,quantity_confirmed)
        SELECT r.id,r.store_id,'紙パンツ',5,'枚','amenities',true FROM rooms r WHERE r.name='華月';
    `);

    const migration = await readFile(new URL('../supabase/migrations/20261218100000_room_supply_catalog_all_rooms.sql', import.meta.url), 'utf8');
    await db.exec(migration);

    const { rows: handPaper } = await db.query(`
      SELECT r.name AS room_name, i.quantity, i.quantity_confirmed
      FROM room_supplies i JOIN rooms r ON r.id=i.room_id
      WHERE i.name='ハンドペーパー' ORDER BY r.name
    `);
    assert.equal(handPaper.length, 3);
    assert.ok(handPaper.every(row => row.quantity === 0 && row.quantity_confirmed === false));

    const { rows: singleRoomItem } = await db.query(`
      SELECT r.name AS room_name, i.quantity, i.quantity_confirmed
      FROM room_supplies i JOIN rooms r ON r.id=i.room_id
      WHERE i.name='ハンドソープ' ORDER BY r.name
    `);
    assert.equal(singleRoomItem.length, 3);
    assert.deepEqual(singleRoomItem.find(row => row.room_name === '華月'), { room_name: '華月', quantity: 3, quantity_confirmed: true });
    assert.ok(singleRoomItem.filter(row => row.room_name !== '華月').every(row => row.quantity === 0 && row.quantity_confirmed === false));

    const { rows: existing } = await db.query(`
      SELECT r.name AS room_name, i.quantity, i.quantity_confirmed
      FROM room_supplies i JOIN rooms r ON r.id=i.room_id
      WHERE i.name='既存品' ORDER BY r.name
    `);
    assert.equal(existing.length, 3);
    assert.deepEqual(existing.find(row => row.room_name === '華月'), { room_name: '華月', quantity: 6, quantity_confirmed: true });
    assert.ok(existing.filter(row => row.room_name !== '華月').every(row => row.quantity === 0 && row.quantity_confirmed === false));

    const { rows: paperPants } = await db.query(`
      SELECT r.name AS room_name, i.quantity, i.quantity_confirmed
      FROM room_supplies i JOIN rooms r ON r.id=i.room_id
      WHERE i.name='紙パンツ' ORDER BY r.name
    `);
    assert.equal(paperPants.length, 3);
    assert.deepEqual(paperPants.find(row => row.room_name === '華月'), { room_name: '華月', quantity: 5, quantity_confirmed: true });
    assert.ok(paperPants.filter(row => row.room_name !== '華月').every(row => row.quantity === 0 && row.quantity_confirmed === false));

    assert.equal((await db.query(`SELECT * FROM room_supplies WHERE store_id=(SELECT id FROM stores WHERE slug='other')`)).rows.length, 0);
    const before = (await db.query(`SELECT count(*)::int AS count FROM room_supplies`)).rows[0].count;
    await db.exec(migration);
    const after = (await db.query(`SELECT count(*)::int AS count FROM room_supplies`)).rows[0].count;
    assert.equal(after, before, 'rerunning the migration must not add duplicates');
  } finally {
    await db.close();
  }
});
