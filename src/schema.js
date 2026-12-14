// 資料表定義。第一次收到請求時自動建立，不用另外手動執行 SQL。
// （內容和 migrations/0001_init.sql 相同）

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL, author TEXT, posted_at INTEGER,
    location TEXT, remote INTEGER NOT NULL DEFAULT 0, budget_text TEXT, budget_min INTEGER, budget_max INTEGER,
    budget_period TEXT, duration_text TEXT, duration_days INTEGER, tags TEXT NOT NULL DEFAULT '[]', description TEXT,
    rule_pass INTEGER NOT NULL DEFAULT 0, rule_reasons TEXT NOT NULL DEFAULT '[]', ai_score INTEGER, ai_json TEXT,
    raw_text TEXT, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_jobs_posted ON jobs(posted_at DESC)`,
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
];

const readyDbs = new WeakSet(); // 記住哪些資料庫已經檢查過，之後的請求就不用再檢查

export async function ensureSchema(env) {
  if (!env.DB) throw new Error('找不到資料庫：請在 Cloudflare 後台把 D1 資料庫綁定到這個 Worker，變數名稱填 DB');
  if (readyDbs.has(env.DB)) return;
  await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
  // 舊版建立的資料表沒有 raw_text 欄位，補上（已經有的話會出錯，忽略即可）
  try { await env.DB.prepare('ALTER TABLE jobs ADD COLUMN raw_text TEXT').run(); } catch { /* 欄位已存在 */ }
  readyDbs.add(env.DB);
}

