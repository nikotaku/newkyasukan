import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const source = readFileSync(new URL('../supabase/functions/submit-cleaning-report/index.ts', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '');
function setup({ cast = true, existing = null, latest = null, lineStatus = 200, drainRow = null } = {}) {
  let handler;
  const calls = [];
  const uploads = [];
  const pushes = [];
  const insertValues = [];
  const admin = {
    from(table) {
      calls.push(table);
      let op = 'select';
      const base = table === 'casts' ? { data: cast ? { id: 'cast', store_id: 'store', name: 'Test' } : null }
        : table === 'shop_settings' ? { data: { business_day_start: '10:00' } }
        : table === 'stores' ? { data: { name: 'Test' } }
        : table === 'line_notification_destinations' ? { data: { line_group_id: 'group' } }
        : table === 'shifts' ? { data: { room: '朧月' } }
        : table === 'drain_photo_checks' ? { data: drainRow }
        : table === 'cleaning_checklists' ? { data: existing || latest }
        : { data: null };
      const q = new Proxy({}, {
        get(_, key) {
          if (key === 'then') {
            let result = base;
            if (table === 'cleaning_checklists' && op === 'insert') {
              const inserted = {
                id: insertValues.length ? insertValues[insertValues.length - 1].id : 'inserted',
                cast_id: 'cast', store_id: 'store', date: '2026-12-21', room_name: '朧月',
                room_photo_path: 'store/2026-12-21/cast/report/room.jpg',
                water_area_photo_path: 'store/2026-12-21/cast/report/water.jpg',
                drain_photo_path: 'store/2026-12-21/cast/report/drain.jpg',
                deposit_video_path: null, notification_status: 'sending', notes: '洗面所の排水口を掃除した、お風呂の排水口を掃除した、クイックルワイパーがけ、風呂場の排水ネットを交換した',
              };
              result = { data: inserted, error: null };
            }
            return Promise.resolve(result).then.bind(Promise.resolve(result));
          }
          if (key === 'insert' || key === 'update' || key === 'upsert') {
            return (values) => { op = key; if (key === 'insert' && table === 'cleaning_checklists') insertValues.push(values); return q; };
          }
          return () => q;
        },
      });
      return q;
    },
  };
  const r2Storage = {
    from: () => ({
      upload: async (path) => { uploads.push(path); return { error: null }; },
      remove: async () => ({ error: null }),
      createSignedUrls: async (paths) => ({ data: paths.map((path) => ({ path, signedUrl: `https://example.com/${path}` })) }),
      createSignedUrl: async (path) => ({ data: { signedUrl: `https://example.com/${path}` } }),
    }),
  };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText, {
    r2Storage,
    loadLineBookingChannel: async () => ({ token: "test" }),
    createClient: () => admin, Deno: { env: { get: () => 'test' }, serve: (fn) => { handler = fn; } },
    Request, Response, FormData, File, Uint8Array, Intl, Date, console: { error() {}, warn() {} },
    fetch: async (_url, init) => { pushes.push(JSON.parse(init.body)); return new Response('', { status: lineStatus }); },
  });
  return {
    calls, uploads, pushes, insertValues,
    async request(fields) {
      const body = new FormData();
      for (const [k, v] of Object.entries(fields)) body.append(k, v);
      return handler(new Request('https://example.com', { method: 'POST', body }));
    },
  };
}
const id = '12345678-1234-4234-8234-123456789012';
const photo = () => new File([new Uint8Array([1, 2, 3])], 'photo.jpg', { type: 'image/jpeg' });
const allChecks = {
  laundry_started: 'true', trash_taken_out: 'true', floor_wiped: 'true',
  drain_cleaned: 'true', bath_drain_cleaned: 'true', bath_drain_net_replaced: 'true',
};
test('status requires a valid therapist token', async () => {
  const app = setup({ cast: false });
  assert.equal((await app.request({ token: 'invalid', action: 'status' })).status, 401);
  assert.deepEqual(app.calls, ['casts']);
});
test('status restores the saved report without uploading photos or sending notifications', async () => {
  const app = setup({ latest: { id, notification_status: 'failed' } });
  const result = await (await app.request({ token: 'valid', action: 'status' })).json();
  assert.equal(result.report.id, id);
  assert.equal(result.report.notification_status, 'failed');
  assert.ok(!app.calls.includes('daily_clearances'));
  assert.ok(!app.calls.includes('drain_photo_checks'));
});
test('new report rejects missing drain confirmation', async () => {
  const app = setup();
  const response = await app.request({ token: 'valid', report_id: id, laundry_started: 'true', trash_taken_out: 'true' });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /排水口/);
});
test('new report requires floor wiping before accepting photos', async () => {
  const app = setup();
  const response = await app.request({ token: 'valid', report_id: id, drain_cleaned: 'true', bath_drain_cleaned: 'true', bath_drain_net_replaced: 'true', laundry_started: 'true', trash_taken_out: 'true' });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /クイックルワイパー/);
});
test('new report rejects missing bathroom drain cleaning', async () => {
  const app = setup();
  const response = await app.request({ token: 'valid', report_id: id, drain_cleaned: 'true', floor_wiped: 'true', bath_drain_net_replaced: 'true', laundry_started: 'true', trash_taken_out: 'true' });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /お風呂の排水口の掃除/);
});
test('new report rejects missing bathroom drain net replacement', async () => {
  const app = setup();
  const response = await app.request({ token: 'valid', report_id: id, drain_cleaned: 'true', bath_drain_cleaned: 'true', floor_wiped: 'true', laundry_started: 'true', trash_taken_out: 'true' });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /風呂場の排水ネット交換/);
});
test('new report requires the bathroom drain photo in the single cleaning report', async () => {
  const app = setup();
  const response = await app.request({
    token: 'valid', report_id: id, ...allChecks,
    room_image: photo(), water_image: photo(),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /お風呂の排水口の画像/);
  assert.equal(app.uploads.length, 0);
  assert.equal(app.insertValues.length, 0);
});
test('one cleaning report submit saves room, water, and drain photos with the drain checklist', async () => {
  const app = setup();
  const response = await app.request({
    token: 'valid', report_id: id, ...allChecks,
    room_image: photo(), water_image: photo(), drain_image: photo(),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
  assert.equal(app.uploads.length, 3);
  assert.ok(app.uploads.some((path) => path.endsWith('/drain.jpg')));
  assert.equal(app.insertValues.length, 1);
  assert.match(app.insertValues[0].drain_photo_path, /\/drain\.jpg$/);
  assert.match(app.insertValues[0].notes, /お風呂の排水口を掃除した/);
  assert.ok(app.calls.includes('drain_photo_checks'));
  const push = app.pushes[0];
  assert.equal(push.messages.filter((m) => m.type === 'image').length, 3);
  assert.match(push.messages[0].text, /お風呂の排水口を掃除した/);
  assert.match(push.messages[0].text, /お風呂の排水口画像/);
});
test('saved report retries notification without photographs or changing settlement', async () => {
  const app = setup({ existing: { id, cast_id: 'cast', store_id: 'store', date: '2026-10-27', notification_status: 'failed', room_photo_path: 'a', water_area_photo_path: 'b' } });
  const response = await app.request({ token: 'valid', report_id: id });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
  assert.ok(!app.calls.includes('daily_clearances'));
  assert.equal(app.pushes[0].messages.filter((m) => m.type === 'image').length, 2);
});
test('LINE rate limit preserves the report and explains settlement need not be resent', async () => {
  const app = setup({ lineStatus: 429, existing: { id, cast_id: 'cast', store_id: 'store', date: '2026-10-27', notification_status: 'failed', room_photo_path: 'a', water_area_photo_path: 'b' } });
  const response = await app.request({ token: 'valid', report_id: id });
  const result = await response.json();
  assert.equal(response.status, 502);
  assert.equal(result.saved, true);
  assert.match(result.error, /精算の再送は不要/);
});
