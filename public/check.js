// 資料檢查頁：列出原文 vs 解析後的欄位。所有文字一律用 textContent 顯示（防 XSS）。

const $ = (s) => document.querySelector(s);
let data = null;

function el(tag, className, ...children) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  for (const c of children) if (c != null) e.append(c);
  return e;
}

const money = (n) => (n == null ? '—' : n.toLocaleString('zh-TW'));
const PERIOD = { project: '整案', month: '每月', hour: '每小時' };

// 預算欄位的三種狀態：
//   filled  有填入數字
//   missed  原文有寫金額，但程式沒填進去 → 這才是要修規則的（紅字）
//   none    原文本來就沒寫或寫「面議」→ 標「未標明」就好，不是錯誤
function budgetState(f) {
  if (f.budget_min != null || f.budget_max != null) return 'filled';
  // 原文看起來有金額（三位數以上，或帶「萬千元W K」）才算「沒填進去」；「每週 20 小時」不算
  if (/\d[\d,]{2,}|\d\s*(萬|千|[wWkK](?![a-zA-Z])|元)|[一二兩三四五六七八九十]\s*[萬千]/.test(f.budget_text || '')) return 'missed';
  return 'none';
}
const isNegotiable = (t) => /議|報價|討論|面談|再談/.test(t || '');

function budgetCell(f) {
  const state = budgetState(f);
  if (state === 'filled') return el('td', 'good', `${money(f.budget_min)} ～ ${money(f.budget_max)}（${PERIOD[f.budget_period] || '整案'}）`);
  if (state === 'missed') return el('td', 'bad', '原文有金額，但沒填進去');
  return el('td', 'muted', isNegotiable(f.budget_text) ? '面議' : '未標明');
}

// 工期：「2W」→「2 週」，沒寫就「未標明」
function durationText(t) {
  return t
    .replace(/\s*(weeks?|[wW](?![a-zA-Z]))/i, ' 週')
    .replace(/\s*(months?|[mM](?![a-zA-Z]))/i, ' 個月')
    .replace(/\s*(days?|[dD](?![a-zA-Z]))/i, ' 天');
}
function durationCell(f) {
  if (f.duration_days == null) return el('td', 'muted', '未標明');
  return el('td', 'good', `${durationText(f.duration_text || '')}（${f.duration_days} 天）`);
}

function scoreCell(r) {
  const td = el('td', null);
  if (!r.ai) { td.append(el('span', 'muted', '不打分')); return td; }
  td.append(el('b', null, String(r.ai.score)));
  td.append(el('div', 'muted small', r.ai.source === 'rule' ? '規則估分' : 'AI 打分'));
  if (r.ai.breakdown) {
    td.append(el('div', 'small', r.ai.breakdown.map(([k, v]) => (k === '基本分' ? `${k} ${v}` : `${k} ${v > 0 ? '+' : ''}${v}`)).join('、')));
  }
  return td;
}

function render() {
  const s = data.summary;
  const count = (fn) => data.rows.filter(fn).length;
  const budgetMissed = count((r) => budgetState(r.fields) === 'missed');
  $('#summary').replaceChildren(
    el('div', 'stat', el('b', null, String(s.total)), '總筆數'),
    el('div', 'stat', el('b', null, String(count((r) => budgetState(r.fields) === 'filled'))), '預算已填入'),
    el('div', 'stat', el('b', null, String(count((r) => budgetState(r.fields) === 'none'))), '預算未標明'),
    el('div', 'stat', el('b', budgetMissed ? 'bad-text' : null, String(budgetMissed)), '預算沒填進去（要檢查）'),
    el('div', 'stat', el('b', null, String(count((r) => r.fields.duration_days != null))), '工期已填入'),
    el('div', 'stat', el('b', null, String(count((r) => r.fields.duration_days == null))), '工期未標明'),
    el('div', 'stat', el('b', null, String(s.passed)), '通過規則'),
    el('div', 'stat', el('b', null, String(s.closed)), '已徵到（排除）'),
  );
  $('#count').textContent = `共 ${s.total} 筆（最新 100 筆）`;

  const rows = data.rows.map((r, i) => {
    const link = el('a', null, r.title);
    link.href = r.url.startsWith('https://www.ptt.cc/') ? r.url : '#';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';

    const titleCell = el('td', null, link);
    if (r.raw_text) {
      titleCell.append(el('details', 'raw', el('summary', null, '看原文'), el('pre', null, r.raw_text)));
    } else {
      titleCell.append(el('div', 'muted small', '（舊資料，沒有保存原文）'));
    }

    const f = r.fields;
    return el('tr', r.rule_pass ? null : 'excluded',
      el('td', 'muted', String(i + 1)),
      titleCell,
      el('td', f.budget_text ? null : 'muted', f.budget_text || '未標明'),
      budgetCell(f),
      el('td', f.duration_text ? null : 'muted', f.duration_text || '未標明'),
      durationCell(f),
      el('td', f.location ? null : 'muted', (f.location || '未標明') + (f.remote && !(f.location || '').includes('遠端') ? '・可遠端' : '')),
      el('td', r.rule_pass ? 'good' : 'bad', r.rule_pass ? '通過' : `排除：${r.rule_reasons.join('、')}`),
      scoreCell(r),
    );
  });
  $('#table tbody').replaceChildren(...(rows.length ? rows : [el('tr', null, el('td', 'muted', '還沒有資料，先回首頁按「立即抓取」。'))]));
}

$('#btn-print').onclick = () => window.print();
$('#btn-json').onclick = () => {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = el('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'case-radar-raw-data.json';
  document.body.append(a);
  a.click();
  a.remove();
};

(async () => {
  try {
    const res = await fetch('/api/check');
    data = await res.json();
    if (!res.ok) throw new Error(data.error || '讀取失敗');
    render();
  } catch (err) {
    $('#summary').replaceChildren(el('p', 'bad-text', `讀取失敗：${err.message}`));
  }
})();
