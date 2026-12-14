// 爬蟲：PTT CodeJob 列表 → 新的 [發案] 文章 → 解析 → 規則 → AI 打分 → 存進資料庫

import { PTT_BASE, parseIndexPage, isJobPost, isClosedTitle, parseArticlePage, buildJob } from './parser.js';
import { applyGlobalRules } from './rules.js';
import { scoreJob } from './ai.js';

const MAX_PAGES = 2;      // 每次看最新 2 頁
const MAX_ARTICLES = 15;  // 每次最多處理 15 篇

// 解析規則的版本。每次修改 parser.js 的規則就改這個日期：
// 下次抓取時會清掉舊資料、用新規則重新抓，不用手動到資料庫執行 SQL
export const PARSER_VERSION = '2026-12-06d';
const HEADERS = { 'User-Agent': 'CaseRadar-Lite/1.0 (student project)', Cookie: 'over18=1' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 搶「抓取許可」：距離上次抓取超過 cooldownMs 才會成功。
 * 用一道 SQL 完成「檢查＋更新」，所以就算很多人同時按，也只有一個人搶得到，
 * PTT 不會被狂抓、AI 額度也不會被刷爆。
 * 回傳 { ok: true } 或 { ok: false, waitSeconds }
 */
export async function claimCrawl(env, cooldownMs) {
  const now = Date.now();
  const won = await env.DB.prepare(
    `INSERT INTO meta (key, value) VALUES ('last_crawl', ?1)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value
     WHERE CAST(meta.value AS INTEGER) <= ?2 - ?3
     RETURNING value`
  ).bind(String(now), now, cooldownMs).first();
  if (won) return { ok: true };
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'last_crawl'").first();
  return { ok: false, waitSeconds: Math.max(1, Math.ceil((Number(row?.value || 0) + cooldownMs - now) / 1000)) };
}

export async function crawl(env, { fetchImpl = fetch, delayMs = 500, maxArticles = MAX_ARTICLES } = {}) {
  // 規則改過了 → 清掉用舊規則整理的資料，下面會重新抓
  const ver = await env.DB.prepare("SELECT value FROM meta WHERE key = 'parser_version'").first();
  if (ver?.value !== PARSER_VERSION) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM jobs'),
      env.DB.prepare("INSERT INTO meta (key, value) VALUES ('parser_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(PARSER_VERSION),
    ]);
    console.warn('解析規則已更新，舊資料已清除，重新抓取');
  }

  const get = async (url) => {
    const res = await fetchImpl(url, { headers: HEADERS });
    if (!res.ok) throw new Error(`${url} → ${res.status}`);
    return res.text();
  };
  const stats = { saved: 0, scored: 0, closed: 0, errors: 0 };

  // 1. 收集列表上的 [發案] 文章（由新到舊：PTT 列表最新的在最下面，所以每頁倒過來）
  let url = `${PTT_BASE}/bbs/CodeJob/index.html`;
  const posts = [];
  const closedOnList = [];
  for (let i = 0; i < MAX_PAGES && url; i++) {
    const page = parseIndexPage(await get(url));
    posts.push(...page.items.filter((p) => isJobPost(p.title)).reverse());
    closedOnList.push(...page.items.filter((p) => isClosedTitle(p.title)));
    url = page.prevUrl;
  }

  // 2. 以前抓過、後來發案人把標題改成「已徵到」的，標記為排除（不用重抓文章，也不花 AI 額度）
  for (const p of closedOnList) {
    const r = await env.DB.prepare(
      `UPDATE jobs SET rule_pass = 0, rule_reasons = '["已徵到"]', title = ? WHERE id = ? AND rule_pass = 1`
    ).bind(p.title.replace(/^\s*\[發案\]\s*/, '').trim(), p.id).run();
    stats.closed += r.meta?.changes || 0;
  }

  // 3. 逐篇處理還沒抓過的
  let count = 0;
  for (const p of posts) {
    if (count >= maxArticles) break;
    if (await env.DB.prepare('SELECT 1 FROM jobs WHERE id = ?').bind(p.id).first()) continue;
    count++;
    try {
      await sleep(delayMs); // 對 PTT 有禮貌，不要打太快
      const article = parseArticlePage(await get(p.url));
      // 標題用「列表上的」：發案人改標題（例如加上「[已徵到]」）只會改列表，文章頁裡的標題還是舊的
      const job = buildJob({ id: p.id, url: p.url, title: p.title || article.title, author: article.author || p.author, postedAt: article.postedAt, body: article.body });
      if (job.notes) job.description = `${job.description}\n【附註】${job.notes}`;

      const rule = applyGlobalRules(job);
      const ai = rule.pass ? await scoreJob(env, job) : null;
      if (ai) stats.scored++;

      await env.DB.prepare(
        `INSERT OR IGNORE INTO jobs (id, url, title, author, posted_at, location, remote, budget_text, budget_min, budget_max, budget_period,
          duration_text, duration_days, tags, description, rule_pass, rule_reasons, ai_score, ai_json, raw_text, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).bind(
        job.id, job.url, job.title, job.author, job.posted_at, job.location, job.remote, job.budget_text, job.budget_min, job.budget_max,
        job.budget_period, job.duration_text, job.duration_days, JSON.stringify(job.tags), job.description,
        rule.pass ? 1 : 0, JSON.stringify(rule.reasons), ai?.score ?? null, ai ? JSON.stringify(ai) : null, job.raw_text, Date.now()
      ).run();
      stats.saved++;
    } catch (err) {
      stats.errors++;
      console.error('處理失敗', p.id, err.message);
    }
  }
  return stats;
}

