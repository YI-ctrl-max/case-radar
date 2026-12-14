// 前端：只負責畫面，沒有任何金鑰或密碼。
// 所有從 PTT 抓來的文字都用 textContent 顯示，不用 innerHTML，避免 XSS。

const $ = (s) => document.querySelector(s);
const PREFS_KEY = 'case-radar-prefs';
// 找不到元素就略過（例如瀏覽器還留著舊版網頁時），不要讓整個畫面壞掉
const setText = (sel, text) => { const e = $(sel); if (e) e.textContent = text; };

// 建立元素的小工具：el('p', 'class名', '文字', 子元素...)
function el(tag, className, ...children) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  for (const c of children) if (c != null) e.append(c);
  return e;
}

async function api(method, path) {
  const res = await fetch(path, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : '{}',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '發生錯誤');
  return data;
}

// ---------- 篩選條件（存在瀏覽器的 localStorage，不需要帳號）----------

const EMPTY_PREFS = { minBudget: '', maxBudget: '', includeKeywords: [], excludeKeywords: [] };

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    delete saved.skills; // 舊版存過「技能」，已經拿掉了
    return { ...EMPTY_PREFS, ...saved };
  }
  catch { return { ...EMPTY_PREFS }; } // 無痕模式等情況讀不到也沒關係
}
function savePrefs(p) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* 存不了就只在這次有效 */ }
}

let prefs = loadPrefs();
const split = (s) => s.split(/[,，、]/).map((x) => x.trim()).filter(Boolean);

function fillPrefsForm() {
  const f = $('#form-prefs');
  f.minBudget.value = prefs.minBudget || '';
  f.maxBudget.value = prefs.maxBudget || '';
  f.includeKeywords.value = prefs.includeKeywords.join(', ');
  f.excludeKeywords.value = prefs.excludeKeywords.join(', ');
  // 收合時顯示目前條件的摘要
  const parts = [];
  if (prefs.minBudget || prefs.maxBudget) parts.push(`預算 ${prefs.minBudget || 0}～${prefs.maxBudget || '不限'}`);
  if (prefs.includeKeywords.length) parts.push(`含 ${prefs.includeKeywords.join('、')}`);
  if (prefs.excludeKeywords.length) parts.push(`排除 ${prefs.excludeKeywords.join('、')}`);
  setText('#prefs-summary', parts.join('｜') || '未設定');
}

$('#form-prefs').onsubmit = (e) => {
  e.preventDefault();
  const f = e.target;
  prefs = {
    minBudget: f.minBudget.value,
    maxBudget: f.maxBudget.value,
    includeKeywords: split(f.includeKeywords.value),
    excludeKeywords: split(f.excludeKeywords.value),
  };
  savePrefs(prefs);
  fillPrefsForm();
  $('#prefs-box').open = false;
  loadJobs();
};
$('#show-all').onchange = () => loadJobs();

// ---------- 立即抓取 ----------

let retryTimer = null;
let autoRefreshed = false;

async function refresh() {
  const btn = $('#btn-refresh');
  const status = $('#refresh-status');
  btn.disabled = true;
  document.body.classList.add('scanning');
  status.textContent = '正在從 PTT 抓取案件並請 AI 打分，約需 30 秒……';
  try {
    const r = await api('POST', '/api/refresh');
    status.textContent = r.skipped
      ? `剛剛已經抓過了，${Math.ceil(r.waitSeconds / 60)} 分鐘後可以再抓。`
      : `完成！新增 ${r.saved} 篇案件${r.errors ? `（${r.errors} 篇失敗）` : ''}。`;
  } catch (err) {
    status.textContent = err.message.includes("再試") ? err.message : `抓取失敗：${err.message}`;
  } finally {
    btn.disabled = false;
    document.body.classList.remove('scanning');
  }
}

$('#btn-refresh').onclick = async () => {
  await refresh();
  loadJobs();
};

// ---------- 案件列表 ----------

function budgetText(j) {
  const fmt = (n) => (n >= 10000 ? `${n / 10000} 萬` : `${n} 元`);
  const per = { month: ' / 月', hour: ' / 小時' }[j.budget_period] || ''; // 月薪、時薪要標出來，不然看起來像整案的價錢
  let text = null;
  if (j.budget_min != null && j.budget_max != null && j.budget_min !== j.budget_max) text = `${fmt(j.budget_min)} ~ ${fmt(j.budget_max)}${per}`;
  else if (j.budget_min != null && j.budget_max == null) text = `${fmt(j.budget_min)}${per} 以上`;
  else if (j.budget_max != null && j.budget_min == null) text = `${fmt(j.budget_max)}${per} 以內`;
  else if (j.budget_max != null) text = `${fmt(j.budget_max)}${per}`;
  if (text) return text;
  return /議|報價|討論|面談|再談/.test(j.budget_text || '') ? '面議' : '未標明';
}

// 工期：原文的英文縮寫換成中文，例如「2W」→「2 週」、「1.5M」→「1.5 個月」；沒寫就顯示「未標明」
function durationText(j) {
  if (!j.duration_text) return '未標明';
  return j.duration_text
    .replace(/\s*(weeks?|[wW](?![a-zA-Z]))/i, ' 週')
    .replace(/\s*(months?|[mM](?![a-zA-Z]))/i, ' 個月')
    .replace(/\s*(days?|[dD](?![a-zA-Z]))/i, ' 天');
}

const level = (score) => (score >= 70 ? 'high' : score >= 50 ? 'mid' : 'low');

// 首頁上方的數字
function renderStats(jobs, stored) {
  const passing = jobs.filter((j) => j.match.pass);
  setText('#stat-shown', String(passing.length));
  setText('#stat-stored', String(stored));
  setText('#stat-top', passing.length ? String(Math.max(...passing.map((j) => j.score))) : '—');
}

// 雷達上的光點：分數越高越靠近中心，最多畫 14 個
function renderRadar(jobs) {
  if (!$('#blips')) return;
  const blips = jobs.filter((j) => j.match.pass).slice(0, 14).map((j, i) => {
    const angle = (i * 137.5) % 360; // 黃金角，光點平均散開
    const r = 8 + (100 - j.score) * 0.4; // 0–48%
    const b = el('span', `blip ${level(j.score)}`);
    b.style.setProperty('--x', `${50 + r * Math.cos((angle * Math.PI) / 180)}%`);
    b.style.setProperty('--y', `${50 + r * Math.sin((angle * Math.PI) / 180)}%`);
    b.style.setProperty('--d', `${(angle / 360) * 4}s`);
    return b;
  });
  $('#blips').replaceChildren(...blips);
}

function emptyState(title, text) {
  return el('div', 'empty', el('b', null, title), el('p', null, text));
}

async function loadJobs() {
  clearTimeout(retryTimer);
  const params = new URLSearchParams({
    minBudget: prefs.minBudget || '',
    maxBudget: prefs.maxBudget || '',
    include: prefs.includeKeywords.join(','),
    exclude: prefs.excludeKeywords.join(','),
  });
  params.set('show', 'all'); // 一律拿全部，統計數字才算得出來；畫面上再依勾選決定顯示哪些
  const showAll = $('#show-all').checked;

  let data;
  try {
    data = await api('GET', '/api/jobs?' + params);
  } catch (err) {
    $('#list').replaceChildren(emptyState('讀取失敗', err.message));
    return;
  }
  const { jobs: allJobs, stored } = data;
  renderStats(allJobs, stored);
  renderRadar(allJobs);

  if (stored === 0) {
    // 資料庫還是空的：第一次打開時自動抓一次，之後每 10 秒檢查有沒有資料了
    $('#list').replaceChildren(emptyState('還沒有案件', '正在第一次抓取 PTT，請稍候……'));
    if (!autoRefreshed) {
      autoRefreshed = true;
      await refresh();
      return loadJobs();
    }
    retryTimer = setTimeout(loadJobs, 10000);
    return;
  }
  const jobs = showAll ? allJobs : allJobs.filter((j) => j.match.pass);
  if (!jobs.length) {
    $('#list').replaceChildren(emptyState('目前沒有符合條件的案子', '試著放寬篩選條件，或打開「也顯示不符合條件的案子」。'));
    return;
  }
  $('#list').replaceChildren(...jobs.map(renderJob));
}

// 分數怎麼來的：分數就是 AI 分數（沒接 AI 時是規則估分，並列出每一項加減分）
function scoreExplain(j) {
  const source = j.ai?.source === 'rule' ? '規則估分' : 'AI 分數';
  let text = `分數 ${j.score} ＝ ${source} ${j.ai_score}`;
  if (j.ai?.breakdown) {
    text += `｜規則估分明細：${j.ai.breakdown.map(([k, v]) => (k === '基本分' ? `${k} ${v}` : `${k} ${v > 0 ? '+' : ''}${v}`)).join('、')}`;
  }
  return text;
}

function fact(label, value) {
  return el('div', `fact${value === '未標明' ? ' unknown' : ''}`, el('span', null, label), el('b', null, value));
}

function renderJob(j) {
  const link = el('a', null, j.title);
  link.href = j.url.startsWith('https://www.ptt.cc/') ? j.url : '#'; // 只允許 PTT 網址
  link.target = '_blank';
  link.rel = 'noopener noreferrer';

  const ring = el('div', `score ${level(j.score)}`, el('b', null, String(j.score)), el('span', null, '分'));
  ring.style.setProperty('--p', String(j.score));

  const where = (j.location || '未標明') + (j.remote && !(j.location || '').includes('遠端') ? '・可遠端' : '');
  const posted = j.posted_at ? new Date(j.posted_at).toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric' }) : null;

  return el('article', `job${j.match.pass ? '' : ' miss'}`,
    ring,
    el('div', 'body',
      el('div', 'title-row', el('h2', null, link), posted ? el('time', null, posted) : null),
      j.ai?.summary ? el('p', 'summary', j.ai.summary) : null,
      el('div', 'facts', fact('預算', budgetText(j)), fact('工期', durationText(j)), fact('地區', where)),
      j.tags.length ? el('div', 'tags', ...j.tags.map((t) => el('span', 'tag', t))) : null,
      ...(j.ai?.red_flags || []).map((f) => el('p', 'flag', f)),
      ...j.match.reasons.map((r) => el('p', 'reason', `不符合你的條件：${r}`)),
      el('p', 'score-why', scoreExplain(j)),
    ),
  );
}

// ---------- 啟動 ----------
fillPrefsForm();
loadJobs();
