// 單元測試：只測「純函式」，不需要網路、資料庫或 AI。執行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBudget, parseDuration, extractSections, isJobPost, isClosedTitle, isClosed, buildJob, budgetValue, redactContacts, parseIndexPage, parseArticlePage } from '../src/parser.js';
import { applyGlobalRules, applyUserRules, cleanPrefs } from '../src/rules.js';
import { simpleScore, parseAiJson } from '../src/ai.js';

// ---------- 預算 ----------
test('預算：各種寫法', () => {
  const cases = [
    ['4W', 40000, 40000, 'project'],
    ['3~5萬', 30000, 50000, 'project'],
    ['35000-50000', 35000, 50000, 'project'],
    ['30,000', 30000, 30000, 'project'],
    ['至少五萬以上', 50000, null, 'project'],
    ['一萬以內', null, 10000, 'project'],
    ['4W以上', 40000, null, 'project'],
    ['月薪 6 萬', 60000, 60000, 'month'],
    ['時薪800', 800, 800, 'hour'],
    ['８０００元', 8000, 8000, 'project'],
  ];
  for (const [raw, min, max, period] of cases) {
    const b = parseBudget(raw);
    assert.deepEqual([b.min, b.max, b.period], [min, max, period], raw);
  }
});

test('預算：面議、沒寫、年份不算金額', () => {
  assert.equal(parseBudget('面議').negotiable, true);
  assert.equal(parseBudget('面議').min, null);
  assert.equal(parseBudget('').min, null);
  assert.equal(parseBudget('2026年').min, null);
});

// ---------- 工期 ----------
test('工期：工期欄位的英文縮寫', () => {
  assert.deepEqual(parseDuration({ duration: '2W' }, ''), { text: '2W', days: 14 });
  assert.deepEqual(parseDuration({ duration: '1.5M' }, ''), { text: '1.5M', days: 45 });
  assert.deepEqual(parseDuration({ duration: '10D' }, ''), { text: '10D', days: 10 });
});

test('工期：中文寫法', () => {
  assert.equal(parseDuration({ duration: '2週' }, '').days, 14);
  assert.equal(parseDuration({ duration: '一個月' }, '').days, 30);
  assert.equal(parseDuration({ duration: '2~3週' }, '').days, 21);
});

test('工期：經驗要求、保固不算工期', () => {
  assert.equal(parseDuration({ requirements: '2年以上 UI/UX 設計經驗' }, '').days, null);
  assert.equal(parseDuration({ notes: '保固 3 個月' }, '').days, null);
});

// ---------- 已徵到 ----------
test('已徵到：標題判斷', () => {
  assert.equal(isClosedTitle('[發案] LINE Bot (已徵到)'), true);
  assert.equal(isClosedTitle('[已徵到] LINE Bot'), true);
  assert.equal(isClosedTitle('[發案] 已結案 網站'), true);
  assert.equal(isClosedTitle('[發案] LINE Bot 查詢訂單'), false);
  assert.equal(isClosed('[發案] x', '本案已徵到，謝謝'), true);
  assert.equal(isClosed('[發案] x', '已找到設計師，還缺工程師'), false); // 內文只認明確說法
});

test('發案文判斷：只收 [發案]，不收回文', () => {
  assert.equal(isJobPost('[發案] 網站'), true);
  assert.equal(isJobPost('Re: [發案] 網站'), false);
  assert.equal(isJobPost('[徵才] 工程師'), false);
});

// ---------- 欄位切割 ----------
test('欄位切割：全形冒號、字中間有空白', () => {
  const s = extractSections('預　算：3萬\n工期：2週\n專案說明：做網站');
  assert.equal(s.budget, '3萬');
  assert.equal(s.duration, '2週');
  assert.equal(s.description, '做網站');
});

// ---------- 文件裡的例子 ----------
const EXAMPLE = '發案人：小明\n聯絡方式：站內信\n有效時間：徵到為止\n專案說明：做一個 LINE Bot，讓客人用 LINE 查詢訂單狀態，需要串接現有的 Google 試算表。\n工期：2W\n預算：4W\n接案者要求：會 Python';
const exampleJob = (title) => buildJob({ id: 'M.1765000000.A.ABC', url: 'https://www.ptt.cc/x', title, author: 'x', postedAt: 1765000000000, body: EXAMPLE });

test('ARCHITECTURE.md 的例子：4W、2W', () => {
  const job = exampleJob('[發案] LINE Bot 查詢訂單');
  assert.equal(job.budget_text, '4W');
  assert.equal(job.budget_min, 40000);
  assert.equal(job.budget_max, 40000);
  assert.equal(job.budget_period, 'project');
  assert.equal(job.duration_text, '2W');
  assert.equal(job.duration_days, 14);
  assert.deepEqual(applyGlobalRules(job), { pass: true, reasons: [] });
  assert.equal(simpleScore(job).score, 55); // 50 + 5 + 5 − 5
});

test('ARCHITECTURE.md 的例子：一開始就已徵到會被排除', () => {
  const job = exampleJob('[發案] LINE Bot 查詢訂單 (已徵到)');
  assert.deepEqual(applyGlobalRules(job).reasons, ['已徵到']);
});

// ---------- 全站規則 ----------
test('全站規則：預算過低、說明過短、排除字', () => {
  const base = { title: 't', description: 'x'.repeat(40), tags: [], budget_min: 50000, budget_max: 50000, budget_period: 'project' };
  assert.equal(applyGlobalRules(base).pass, true);
  assert.match(applyGlobalRules({ ...base, budget_min: 2000, budget_max: 2000 }).reasons[0], /預算過低/);
  assert.deepEqual(applyGlobalRules({ ...base, description: '太短' }).reasons, ['需求說明過短']);
  assert.deepEqual(applyGlobalRules({ ...base, description: base.description + '抽成制' }).reasons, ['含「抽成制」']);
});

test('月薪、時薪換算成總金額再比較', () => {
  assert.equal(budgetValue({ budget_min: 30000, budget_max: 30000, budget_period: 'month', duration_days: 90 }), 90000);
  assert.equal(budgetValue({ budget_min: 500, budget_max: 500, budget_period: 'hour' }), 80000);
});

// ---------- 使用者自己的條件 ----------
test('使用者條件：預算範圍有重疊就算符合', () => {
  const job = { title: 'Python 爬蟲', description: '', tags: [], budget_min: 30000, budget_max: 50000, budget_period: 'project' };
  const p = (x) => cleanPrefs(x);
  assert.equal(applyUserRules(job, p({ minBudget: 40000, maxBudget: 60000 })).pass, true);
  assert.equal(applyUserRules(job, p({ minBudget: 60000 })).pass, false);
  assert.equal(applyUserRules(job, p({ maxBudget: 20000 })).pass, false);
  assert.equal(applyUserRules(job, p({ includeKeywords: ['python'] })).pass, true);
  assert.equal(applyUserRules(job, p({ excludeKeywords: ['爬蟲'] })).pass, false);
  assert.deepEqual(applyUserRules({ ...job, budget_min: null, budget_max: null }, p({ minBudget: 1 })).reasons, ['預算未標明']);
});

test('使用者條件：清理亂填的輸入', () => {
  assert.deepEqual(cleanPrefs({ minBudget: '9000', maxBudget: '1000' }), { minBudget: 1000, maxBudget: 9000, includeKeywords: [], excludeKeywords: [] });
  assert.equal(cleanPrefs({ minBudget: '-5' }).minBudget, 0);
  assert.equal(cleanPrefs({ includeKeywords: [1, ' a ', ''] }).includeKeywords.join(), 'a');
});

// ---------- 打分 ----------
test('AI 回覆檢查：分數限制在 0–100，壞掉的回覆不採用', () => {
  assert.equal(parseAiJson('{"score": 150, "summary": "s", "red_flags": []}').score, 100);
  assert.equal(parseAiJson('說明文字 {"score": 72.6} 結尾').score, 73);
  assert.equal(parseAiJson('{"score": "很高"}'), null);
  assert.equal(parseAiJson('沒有 JSON'), null);
});

test('規則估分：上下限 0–100、免費試做扣分', () => {
  const s = simpleScore({ budget_min: null, budget_max: null, duration_days: null, description: '先免費試做' });
  assert.equal(s.score, 50 - 10 - 5 - 5 - 15);
  assert.ok(s.red_flags.includes('要求免費試做'));
  const hi = simpleScore({ budget_max: 100000, duration_days: 7, description: 'x'.repeat(300) });
  assert.equal(hi.score, 80);
});

// ---------- 個資遮蔽 ----------
test('個資遮蔽：Email、手機、LINE ID 遮掉，LINE Bot 不遮', () => {
  const t = redactContacts('信箱 a.b@test.com 手機 0912-345-678 LINE ID: abc123 要做 LINE Bot');
  assert.ok(!t.includes('a.b@test.com') && !t.includes('0912') && !t.includes('abc123'));
  assert.ok(t.includes('LINE Bot'));
});

// ---------- PTT 網頁解析 ----------
test('列表頁：抓文章、略過置底公告、找上頁', () => {
  const html = `<div class="r-ent"><div class="nrec"></div><div class="title"><a href="/bbs/CodeJob/M.1765000000.A.ABC.html">[發案] 網站</a></div><div class="meta"><div class="author">amy</div><div class="date">12/14</div></div><div class="mark"></div></div>
<a class="btn wide" href="/bbs/CodeJob/index99.html">&lsaquo; 上頁</a>
<div class="r-list-sep"></div><div class="r-ent"><div class="title"><a href="/bbs/CodeJob/M.1.A.FFF.html">[公告] 板規</a></div><div class="mark"></div></div>`;
  const page = parseIndexPage(html);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].id, 'M.1765000000.A.ABC');
  assert.equal(page.prevUrl, 'https://www.ptt.cc/bbs/CodeJob/index99.html');
});

test('文章頁：去掉推文和發信站，取出作者與時間', () => {
  const html = `<div id="main-content"><div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">amy (Amy)</span></div><div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Mon Dec 14 10:00:00 2026</span></div>預算：4W
※ 發信站: 批踢踢實業坊(ptt.cc)
<div class="push">推 x: 好</div></div>`;
  const a = parseArticlePage(html);
  assert.equal(a.author, 'amy');
  assert.equal(a.body, '預算：4W');
  assert.equal(new Date(a.postedAt).toISOString(), '2026-12-14T02:00:00.000Z');
});

// ---- 本次作業：兩個回報的問題 ----

test('問題 1：標題被改成各種「已徵到」寫法，都要被排除', () => {
  const closed = [
    '[發案] 形象網站 (已徵到)', '[發案] 形象網站(已徵)', '[發案] 形象網站【已徵】', '[發案] 形象網站 [已徵]',
    '[發案] 形象網站 已經徵到', '[發案] 形象網站 (已結束)', '[發案] 形象網站 (已關閉)', '[發案] 形象網站（已額滿）',
  ];
  for (const t of closed) {
    assert.equal(isClosedTitle(t), true, `應判為已徵到：${t}`);
    const job = buildJob({ id: 'M.1.A.1', url: 'u', title: t, author: 'a', postedAt: Date.now(), body: '' });
    assert.ok(applyGlobalRules(job).reasons.includes('已徵到'), `應被規則排除：${t}`);
  }
  // 不能誤判：還在徵人的
  for (const t of ['[發案] 徵 PHP 工程師', '[發案] 已有設計稿，徵前端', '[發案] 徵到府教學']) {
    assert.equal(isClosedTitle(t), false, `不應判為已徵到：${t}`);
  }
});

test('問題 2：工期「2W」的各種寫法都要解析成 14 天', () => {
  for (const d of ['2W', '2w', '２Ｗ', '2 W', '2wk', '2wks', '約 2W 內']) {
    assert.deepEqual(parseDuration({ duration: d }, '', null, '').days, 14, `工期「${d}」`);
  }
  // 欄位名稱不是「工期」，而是「預計時程」「案件時程」，也要找得到
  for (const label of ['預計時程', '案件時程']) {
    const body = `【預算】4W\n【${label}】2W\n【需求說明】做一個形象網站，大約五頁，需要 RWD，後台可以自己改文字和圖片。`;
    const job = buildJob({ id: 'M.1.A.1', url: 'u', title: '[發案] 形象網站', author: 'a', postedAt: Date.now(), body });
    assert.equal(job.duration_days, 14, `【${label}】2W`);
    assert.equal(job.budget_min, 40000, '預算的 4W 還是 4 萬，不是 4 週');
  }
});
