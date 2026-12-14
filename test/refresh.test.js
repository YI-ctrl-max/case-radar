// 「立即抓取」的測試：用假的資料庫和假的 PTT，模擬 PTT 連不上的情況。執行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refresh } from '../src/index.js';

/** 只記住 meta 表的假資料庫，夠 refresh() 用就好 */
function fakeDb() {
  const meta = new Map([['parser_version', '2026-12-06d']]);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async first() {
      if (sql.includes('RETURNING')) { // claimCrawl：超過冷卻時間才搶得到
        const [now, nowAgain, cooldown] = args;
        const last = Number(meta.get('last_crawl') ?? -Infinity);
        if (last <= nowAgain - cooldown) { meta.set('last_crawl', now); return { value: now }; }
        return null;
      }
      const key = sql.match(/key = '(\w+)'/)?.[1];
      return meta.has(key) ? { value: meta.get(key) } : null;
    },
    async run() {
      if (sql.startsWith('UPDATE meta')) meta.set('last_crawl', args[0]);
      return { meta: { changes: 0 } };
    },
  });
  return { meta, prepare: (sql) => stmt(sql), batch: async () => [] };
}

const pttDown = async (url) => ({ ok: false, status: 522, text: async () => '', url });

test('PTT 連不上：回清楚的訊息，1 分鐘後就能再按', async () => {
  const env = { DB: fakeDb() };
  const r = await refresh(env, { fetchImpl: pttDown });
  assert.equal(r.status, 502);
  assert.equal(r.body.error, 'PTT 暫時連不上，請 1 分鐘後再試');

  // 馬上再按：還要等，但最多 60 秒，不是 5 分鐘
  const again = await refresh(env, { fetchImpl: pttDown });
  assert.equal(again.body.skipped, true);
  assert.ok(again.body.waitSeconds > 0 && again.body.waitSeconds <= 60, `waitSeconds = ${again.body.waitSeconds}`);
});

test('網路斷線（fetch 直接失敗）也算 PTT 連不上', async () => {
  const env = { DB: fakeDb() };
  const r = await refresh(env, { fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(r.body.error, 'PTT 暫時連不上，請 1 分鐘後再試');
});

test('PTT 正常但沒有新文章：成功，5 分鐘內再按會被擋', async () => {
  const env = { DB: fakeDb() };
  const empty = async () => ({ ok: true, status: 200, text: async () => '<div class="r-list-sep"></div>' });
  const r = await refresh(env, { fetchImpl: empty });
  assert.equal(r.status, 200);
  assert.equal(r.body.saved, 0);
  const again = await refresh(env, { fetchImpl: empty });
  assert.equal(again.body.skipped, true);
  assert.ok(again.body.waitSeconds > 240, `waitSeconds = ${again.body.waitSeconds}`);
});
