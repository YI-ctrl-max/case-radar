// 案件雷達（精簡版）— Cloudflare Worker 進入點
//   fetch：提供網頁與 /api/* 請求
//   scheduled：每 30 分鐘自動抓 PTT（需在 Cloudflare 設定 Cron Trigger）
//
// 安全原則：
//   ・這個專案沒有任何 API key 或管理員密碼。AI 透過 Cloudflare 的 env.AI 綁定在後端呼叫，
//     網頁（前端）上沒有任何金鑰可以被偷。
//   ・會花 AI 額度的只有「抓取」，而抓取全站 5 分鐘最多一次、而且只替沒看過的新文章打分，
//     所以就算有人狂按或寫程式狂打，也刷不了 AI 額度。

import { ensureSchema } from './schema.js';
import { claimCrawl, crawl } from './crawler.js';
import { cleanPrefs, applyUserRules } from './rules.js';
import { STATIC_FILES } from './static-files.js';

const REFRESH_COOLDOWN_MS = 5 * 60 * 1000; // 「立即抓取」全站 5 分鐘最多一次

export default {
  async fetch(request, env) {
    try {
      await ensureSchema(env); // 第一次執行時自動建立資料表
      return await handle(request, env);
    } catch (err) {
      console.error(err);
      // 資料庫沒綁定是新手最常見的設定錯誤，直接告訴使用者怎麼修
      const msg = err.message?.includes('找不到資料庫') ? err.message : '伺服器發生錯誤';
      return reply(500, { error: msg }); // 其他錯誤不把細節給使用者看
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      ensureSchema(env)
        .then(() => claimCrawl(env, 0)) // 排程一定會抓，順便記下時間
        .then(() => crawl(env))
        .then((s) => console.log('crawl', JSON.stringify(s)))
    );
  },
};

function reply(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

const RETRY_AFTER_FAIL_MS = 60 * 1000; // PTT 連不上時，1 分鐘後就可以再按

/**
 * 「立即抓取」：全站 5 分鐘只能跑一次（很多人同時按也只會跑一次）。
 * PTT 連不上時，回清楚的訊息，並把等待時間縮短成 1 分鐘，不用白等 5 分鐘。
 * 回傳 { status, body }；fetchImpl 只在測試時傳入，用來模擬 PTT 連不上。
 */
export async function refresh(env, { fetchImpl } = {}) {
  const claim = await claimCrawl(env, REFRESH_COOLDOWN_MS);
  if (!claim.ok) return { status: 200, body: { skipped: true, waitSeconds: claim.waitSeconds } };
  try {
    // 一次少抓一點，按鈕才不用等太久
    return { status: 200, body: await crawl(env, { maxArticles: 8, delayMs: 300, ...(fetchImpl && { fetchImpl }) }) };
  } catch (err) {
    console.error('立即抓取失敗', err.message);
    const retryAt = Date.now() - REFRESH_COOLDOWN_MS + RETRY_AFTER_FAIL_MS;
    await env.DB.prepare("UPDATE meta SET value = ? WHERE key = 'last_crawl'").bind(String(retryAt)).run();
    // 抓 PTT 失敗（例如 PTT 回 522、網路斷線）和其他錯誤分開說明
    const pttDown = err instanceof TypeError || /ptt\.cc/.test(err.message || '');
    return { status: 502, body: { error: pttDown ? 'PTT 暫時連不上，請 1 分鐘後再試' : '抓取失敗，請 1 分鐘後再試' } };
  }
}

/** 從網址讀篩選條件，例如 /api/jobs?minBudget=30000&maxBudget=80000&include=Python&exclude=論文 */
function prefsFromQuery(params) {
  const list = (name) => (params.get(name) || '').split(',');
  return cleanPrefs({
    minBudget: params.get('minBudget'),
    maxBudget: params.get('maxBudget'),
    includeKeywords: list('include'),
    excludeKeywords: list('exclude'),
  });
}

async function handle(request, env) {
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname}`;

  // ---- 網頁檔案（只有單一檔案版會用到；本機版由 public/ 提供）----
  const pagePath = { '/': '/index.html', '/check': '/check.html' }[url.pathname] || url.pathname;
  const file = request.method === 'GET' && STATIC_FILES[pagePath];
  if (file) {
    return new Response(file.body, {
      headers: {
        'Content-Type': file.type,
        'Cache-Control': 'no-cache', // 每次都向伺服器確認有沒有新版，避免舊網頁配新程式
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
      },
    });
  }

  // 會改變狀態的請求必須來自本站網頁，擋掉別的網站代替使用者送出請求（CSRF）
  if (request.method !== 'GET' && request.headers.get('Origin') !== url.origin) {
    return reply(403, { error: '來源不被允許' });
  }

  if (route === 'POST /api/refresh') {
    const r = await refresh(env);
    return reply(r.status, r.body);
  }

  // 案件列表：篩選條件由網頁帶在網址上（存在使用者自己的瀏覽器裡）
  if (route === 'GET /api/jobs') {
    const prefs = prefsFromQuery(url.searchParams);
    const showAll = url.searchParams.get('show') === 'all';
    const { results } = await env.DB.prepare(
      'SELECT * FROM jobs WHERE rule_pass = 1 ORDER BY COALESCE(posted_at, created_at) DESC LIMIT 200'
    ).all();
    const { total } = await env.DB.prepare('SELECT COUNT(*) AS total FROM jobs').first();
    const jobs = results
      .map((row) => {
        const job = { ...row, tags: JSON.parse(row.tags), ai: row.ai_json ? JSON.parse(row.ai_json) : null };
        delete job.ai_json;
        delete job.raw_text; // 原文很長，列表用不到（資料檢查頁才需要）
        const match = applyUserRules(job, prefs);
        return { ...job, match, score: job.ai_score ?? 0 }; // 分數就是 AI 分數
      })
      .filter((j) => showAll || j.match.pass)
      .sort((a, b) => b.score - a.score);
    return reply(200, { jobs, stored: total }); // stored = 資料庫裡總共抓過幾篇，0 代表還沒抓過
  }

  // 資料檢查：列出每一筆的「原文」和「解析後填進哪些欄位」，用來確認欄位有沒有填對
  if (route === 'GET /api/check') {
    const { results } = await env.DB.prepare(
      'SELECT * FROM jobs ORDER BY COALESCE(posted_at, created_at) DESC LIMIT 100'
    ).all();
    const rows = results.map((r) => ({
      id: r.id,
      url: r.url,
      title: r.title,
      posted_at: r.posted_at,
      fields: {
        budget_text: r.budget_text, budget_min: r.budget_min, budget_max: r.budget_max, budget_period: r.budget_period,
        duration_text: r.duration_text, duration_days: r.duration_days,
        location: r.location, remote: r.remote, tags: JSON.parse(r.tags),
      },
      rule_pass: r.rule_pass,
      rule_reasons: JSON.parse(r.rule_reasons),
      ai: r.ai_json ? JSON.parse(r.ai_json) : null,
      raw_text: r.raw_text, // 舊版抓的資料沒有原文，會是 null
    }));
    const count = (fn) => rows.filter(fn).length;
    return reply(200, {
      summary: {
        total: rows.length,
        budgetFilled: count((r) => r.fields.budget_min != null || r.fields.budget_max != null),
        durationFilled: count((r) => r.fields.duration_days != null),
        passed: count((r) => r.rule_pass === 1),
        closed: count((r) => r.rule_reasons.includes('已徵到')),
      },
      rows,
    });
  }

  return reply(404, { error: '找不到' });
}
