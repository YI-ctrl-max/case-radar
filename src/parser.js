// PTT CodeJob 解析：列表頁、文章頁、欄位抽取（預算 / 工期 / 地區 / 技術標籤）
// 純字串處理，不依賴 Workers 專屬 API，所以能在 Node 直接測試。

export const PTT_BASE = 'https://www.ptt.cc';

// ---------- HTML 小工具 ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lsaquo: '‹', rsaquo: '›' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function stripTags(html) {
  return decodeEntities(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ''));
}

// ---------- 列表頁 ----------

/** 解析看板列表頁，回傳文章清單與「上頁」連結。置底文（r-list-sep 之後）會被略過。 */
export function parseIndexPage(html) {
  const sepIdx = html.indexOf('r-list-sep');
  const body = sepIdx >= 0 ? html.slice(0, sepIdx) : html;
  const items = [];
  const entRe = /<div class="r-ent">([\s\S]*?)<div class="mark">/g;
  let m;
  while ((m = entRe.exec(body))) {
    const block = m[1];
    const link = block.match(/<a href="(\/bbs\/CodeJob\/(M\.\d+\.A\.[0-9A-F]+)\.html)">([\s\S]*?)<\/a>/i);
    if (!link) continue; // 已刪除文章沒有連結
    const author = (block.match(/<div class="author">([^<]*)<\/div>/) || [])[1] || '';
    const date = (block.match(/<div class="date">([^<]*)<\/div>/) || [])[1] || '';
    items.push({
      id: link[2],
      url: PTT_BASE + link[1],
      title: stripTags(link[3]).trim(),
      author: author.trim(),
      date: date.trim(),
    });
  }
  const prev = html.match(/<a class="btn wide" href="(\/bbs\/CodeJob\/index\d+\.html)">[^<]*上頁<\/a>/);
  return { items, prevUrl: prev ? PTT_BASE + prev[1] : null };
}

export function isJobPost(title) {
  return /^\s*\[發案\]/.test(title) && !/^\s*(Re|Fw)\s*:/i.test(title);
}

// ---------- 文章頁 ----------

/** 從文章頁 HTML 取出 meta 與內文（去掉推文與簽名檔）。 */
export function parseArticlePage(html) {
  const meta = {};
  const metaRe = /<span class="article-meta-tag">([^<]*)<\/span><span class="article-meta-value">([^<]*)<\/span>/g;
  let m;
  while ((m = metaRe.exec(html))) meta[m[1].trim()] = decodeEntities(m[2]).trim();

  let main = html;
  const start = html.indexOf('<div id="main-content"');
  if (start >= 0) main = html.slice(start);
  main = main
    .replace(/<div class="article-metaline(?:-right)?">[\s\S]*?<\/div>/g, '')
    .replace(/<div class="push">[\s\S]*?<\/div>/g, '');
  // 先拿掉 <script>、<style>：有些文章沒有「※ 發信站」，內文會一路讀到頁尾的 Google Analytics 程式碼
  main = main.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  let text = stripTags(main);
  // 內文到「※ 發信站」為止；簽名檔分隔線 "--" 也截掉
  const cut = text.search(/\n?※ 發信站/);
  if (cut >= 0) text = text.slice(0, cut);
  text = text.replace(/\n--\s*(\n[\s\S]*)?$/, '\n').replace(/\r/g, '').trim(); // 去掉簽名檔分隔線「--」之後的內容
  text = cleanText(text);

  return {
    author: (meta['作者'] || '').replace(/\s*\(.*\)\s*$/, ''),
    title: meta['標題'] || '',
    postedAt: parsePttDate(meta['時間']),
    body: text,
  };
}

/**
 * 清掉不屬於文章內容的雜訊（從真實資料看到的）：
 *   ・PTT 顏色碼殘留，例如「*[1;35;40m接案者要求*[m」
 *   ・系統行，例如「※ 編輯: xxx (1.2.3.4 臺灣)」
 *   ・發文範本的提示，例如「(必須填寫預算範圍，若無填寫違反板規)」「請使用 Ctrl + y 刪除」
 *   ・簽名檔分隔線「--」
 */
export function cleanText(s) {
  return String(s || '')
    .replace(/\x1b\[[\d;]*m/g, '')
    .replace(/\*\[[\d;]*m/g, '')
    .replace(/^[ \t]*※\s*(編輯|發信站|文章網址|引述|轉錄)[^\n]*$/gm, '')
    .replace(/^[^\n]*Ctrl\s*\+\s*[yY][^\n]*$/gm, '')
    .replace(/^[ \t]*凡是「[^\n]*$/gm, '')
    .replace(/^[^\n]*(可以刪除範本備注|請參考置底文章|發案範例)[^\n]*$/gm, '')
    .replace(/^[ \t]*(請務必填寫預算|以上可刪除)[ \t]*$/gm, '')
    .replace(/^[ \t]+$/gm, '')
    .replace(/[(（]?[ \t]*必須填寫預算範圍[，,]?[ \t]*若無填寫違反板規[ \t]*[)）]?/g, '')
    .replace(/(^|\n)[ \t]*--[ \t]*(?=\n|$)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
/** "Wed Nov 25 10:00:00 2026"（台灣時間）→ epoch ms */
function parsePttDate(s) {
  if (!s) return null;
  const m = s.match(/(\w{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})/);
  if (!m || !(m[1] in MONTHS)) return null;
  return Date.UTC(+m[6], MONTHS[m[1]], +m[2], +m[3] - 8, +m[4], +m[5]);
}

// ---------- 欄位抽取 ----------

const LABELS = {
  poster: ['發案人', '發案者', '聯絡人'],
  contact: ['聯絡方式1', '聯絡方式2', '聯絡方式', '聯絡資訊'],
  location: ['所在地區', '所在地', '地區', '工作地區', '工作地點', '地點', '工作型態', '工作方式'],
  validUntil: ['有效時間', '徵求期限'],
  description: ['專案說明', '需求說明', '案件說明', '工作內容', '專案內容', '發包內容描述', '內容說明', '需求內容', '專案描述'],
  budget: ['預算', '預算範圍', '案件預算', '專案預算', '報酬', '酬勞', '薪資', '費用', '金額'],
  duration: ['工期', '預計工期', '執行期間', '開發時間', '開發期間', '開發時程', '專案期間', '時程', '交期', '期限', '完成期限',
    '預計時間', '完成時間', '預計完成時間', '預計完成', '交件時間', '製作時間', '開發週期', '專案時程', '預計時程', '案件時程', '時程規劃', '工作期間'],
  requirements: ['接案者要求', '接案要求', '需求條件', '條件'],
  notes: ['附註', '備註', '其他'],
};

const SP = '[ \\t\\u3000]*';
const BULLET = '(?:[⊙●◎○■□◆◇★☆▍▌►▶•・*#>\\-]' + SP + ')?';
let sectionRe = null;
let allLabels = null;

function labelRegex() {
  if (sectionRe) return sectionRe;
  allLabels = [];
  for (const [key, names] of Object.entries(LABELS)) for (const n of names) allLabels.push({ key, n });
  allLabels.sort((a, b) => b.n.length - a.n.length); // 長標籤優先，避免「聯絡方式」吃掉「聯絡方式1」
  const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const alt = allLabels.map((x) => [...x.n].map(esc).join(SP)).join('|');
  // 標籤只認「行首」：以前也認「同一行兩個空白後面」的標籤，但碰到整行空白的排版會反覆嘗試、
  // 一篇要跑幾十毫秒，超過 Cloudflare 免費方案的運算時間，整個抓取會被中斷
  const start = `(?:^|\\n)${SP}${BULLET}`;
  const bracket = `【${SP}(${alt})${SP}】${SP}[:：]?`;                         // 【預算】
  const plain = `(${alt})(?:${SP}[/／]${SP}(?:${alt}))?${SP}(?:[(（][^)）\\n]{0,40}[)）])?${SP}[:：]`; // 預算 / 報酬：、預算(必填)：
  sectionRe = new RegExp(`${start}(?:${bracket}|${plain})`, 'g');
  return sectionRe;
}

// 不在標籤清單裡的小標題，例如「【核心技術要求】」「⊙ 開發項目：」，也當成段落分界
const OTHER_HEADING_RE = /(?:^|\n)[ \t\u3000]*(?:【[^】\n]{1,15}】|[⊙●◎■◆★▍▌►▶][ \t\u3000]*[^\n:：]{1,15}[:：])/g;

/** 找出每個段落的位置：[{ key, start, contentStart }]，依出現順序排列 */
function findSections(body) {
  const re = labelRegex();
  re.lastIndex = 0;
  const hits = [];
  let m;
  while ((m = re.exec(body))) {
    const label = (m[1] || m[2]).replace(/[ \t\u3000]/g, '');
    hits.push({ key: allLabels.find((x) => x.n === label).key, start: m.index, contentStart: m.index + m[0].length });
  }
  OTHER_HEADING_RE.lastIndex = 0;
  while ((m = OTHER_HEADING_RE.exec(body))) {
    const pos = m.index + (m[0].startsWith('\n') ? 1 : 0);
    if (!hits.some((h) => Math.abs(h.start - m.index) <= 2 || (pos >= h.start && pos < h.contentStart))) {
      hits.push({ key: 'other', start: m.index, contentStart: m.index }); // 小標題本身也算內容
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

/**
 * 依「標籤:」切分發案範本，回傳 { key: text }。
 * 支援：全形冒號、標籤中間夾空白（「預　算：」）、前面有符號（「⊙ 預算：」）、
 *       【預算】、「預算 / 報酬：」、「預算(必填)：」。
 */
export function extractSections(body) {
  const hits = findSections(body);
  const out = {};
  hits.forEach((h, i) => {
    if (h.key === 'other') return;
    const end = i + 1 < hits.length ? hits[i + 1].start : body.length;
    const text = body.slice(h.contentStart, end).trim();
    if (!text) return;
    out[h.key] = out[h.key] ? out[h.key] + '\n' + text : text;
  });
  return out;
}

/** 把指定段落的內容換成「（已隱藏）」，標籤保留 */
function hideSections(body, keys) {
  const hits = findSections(body);
  let out = '';
  let pos = 0;
  hits.forEach((h, i) => {
    if (!keys.includes(h.key)) return;
    const end = i + 1 < hits.length ? hits[i + 1].start : body.length;
    out += body.slice(pos, h.contentStart) + '（已隱藏）\n';
    pos = end;
  });
  return out + body.slice(pos);
}

/** 去掉指定段落後剩下的文字（沒有標籤的開頭內容、其他小標題的內容都會保留） */
function withoutSections(body, keys) {
  const hits = findSections(body);
  if (!hits.length) return body;
  let out = body.slice(0, hits[0].start);
  hits.forEach((h, i) => {
    const end = i + 1 < hits.length ? hits[i + 1].start : body.length;
    if (!keys.includes(h.key)) out += '\n' + body.slice(h.contentStart, end);
  });
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

// ---- 數字 ----

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 兩: 2, 貳: 2, 三: 3, 參: 3, 四: 4, 肆: 4, 五: 5, 伍: 5, 六: 6, 陸: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9 };
const CN_UNIT = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };

/** 中文數字 → 整數：「三十五萬」→350000、「一萬五」→15000、「十」→10 */
function parseChineseNumber(s) {
  let total = 0, section = 0, digit = 0, lastUnit = 1, sawAny = false;
  for (const ch of s) {
    if (ch in CN_DIGIT) { digit = CN_DIGIT[ch]; sawAny = true; }
    else if (ch in CN_UNIT) { section += (digit || 1) * CN_UNIT[ch]; lastUnit = CN_UNIT[ch]; digit = 0; sawAny = true; }
    else if (ch === '萬') { section += digit; total += (section || 1) * 10000; section = 0; digit = 0; lastUnit = 10000; sawAny = true; }
    else return null;
  }
  if (!sawAny) return null;
  // 「一萬五」：尾數省略單位 → 視為上一位單位的十分之一
  if (digit && lastUnit >= 10) digit *= lastUnit / 10;
  return total + section + digit;
}

function normalizeDigits(s) {
  return s
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)) // 全形數字、英文轉半形，例如「２Ｗ」→「2W」
    .replace(/[～〜]/g, '~').replace(/[－—–]/g, '-').replace(/，/g, ',').replace(/．/g, '.')
    .replace(/(\d),(?=\d{3}\b)/g, '$1');
}

const UNIT_MULT = { 萬: 10000, w: 10000, W: 10000, k: 1000, K: 1000, 千: 1000 };

/** 從文字中找出所有「數字+單位」，回傳 [{value, hasUnit, index, end}] */
function findAmounts(text) {
  const out = [];
  const re = /(\d+(?:\.\d+)?)\s*(萬|千|[wWkK](?![a-zA-Z]))?|([零〇一二兩三四五六七八九十百千壹貳參肆伍陸柒捌玖拾佰仟]+萬[零〇一二兩三四五六七八九十百千]*|[一二兩三四五六七八九十][十百千]?[零〇一二三四五六七八九十百]*千)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1] !== undefined) {
      const n = parseFloat(m[1]);
      const unit = m[2];
      out.push({ value: unit ? n * UNIT_MULT[unit] : n, hasUnit: !!unit, unitMult: unit ? UNIT_MULT[unit] : 1, raw: n, index: m.index, end: m.index + m[0].length });
    } else {
      const v = parseChineseNumber(m[3]);
      if (v) out.push({ value: v, hasUnit: true, unitMult: 1, raw: v, index: m.index, end: m.index + m[0].length });
    }
  }
  return out;
}

/**
 * 解析預算文字 → { min, max, period, negotiable }
 * 例：「至少五萬以上」「500上下」「一萬以內」「35000-50000」「3~5萬」「月薪 6 萬」「時薪800」「面議」
 */
export function parseBudget(raw) {
  const res = { min: null, max: null, period: 'project', negotiable: false };
  if (!raw) return res;
  const text = normalizeDigits(raw);
  if (/面議|再議|可議|議價|可談|討論|報價|估價|開價/.test(text)) res.negotiable = true;
  if (/月薪|每月|每個月|每一個月|\/\s*月|月結|月領/.test(text)) res.period = 'month';
  if (/時薪|每小時|\/\s*(hr|小時|h)\b|per\s*hour/i.test(text)) res.period = 'hour';

  // 排除年份、日期、版本號等雜訊
  const amounts = findAmounts(text).filter((a) => {
    const after = text.slice(a.end, a.end + 2);
    if (/^\s*(年|月|日|號|天|週|周|個月|人|%|歲|頁|支|隻|個|件|小時|hr|秒|分|張|篇|次|台|位|組|吋|寸|格|字|[dD](?![a-zA-Z])|[pP](?![a-zA-Z])|GB|MB)/.test(after) && !a.hasUnit) return false;
    if (!a.hasUnit && a.raw >= 1990 && a.raw <= 2100 && /年|\//.test(text.slice(a.end, a.end + 2))) return false;
    return true;
  });
  if (!amounts.length) return res;

  // 沒有單位又小於 100 的數字，幾乎不可能是台幣預算（例如「30 秒」「3D」），寧可當成「沒寫」，
  // 也不要誤判成超低預算，害案件被「預算過低」規則排除、分數變低。
  // 但「3~5萬」的 3 是借用後面的「萬」，所以範圍要另外處理。
  const plausible = (x) => x.hasUnit || x.raw >= 100;
  let lo = null, hi = null;
  for (let i = 0; i + 1 < amounts.length; i++) {
    const between = text.slice(amounts[i].end, amounts[i + 1].index);
    if (/^\s*(~|-|到|至|～|—)\s*$/.test(between) && plausible(amounts[i + 1])) { lo = amounts[i]; hi = amounts[i + 1]; break; }
  }
  if (!hi) lo = amounts.find(plausible);
  if (!lo) return res;
  let a = lo.value, b = hi ? hi.value : null;
  // 「3~5萬」：前一個數字沒單位，套用後一個的單位
  if (hi && !lo.hasUnit && hi.hasUnit && lo.raw < hi.raw) a = lo.raw * hi.unitMult;

  if (b !== null) {
    res.min = Math.round(Math.min(a, b));
    res.max = Math.round(Math.max(a, b));
  } else {
    const ctxBefore = text.slice(Math.max(0, lo.index - 4), lo.index);
    const ctxAfter = text.slice(lo.end, lo.end + 4);
    const v = Math.round(a);
    // 「4W~」「4W+」「4W以上」都代表「至少 4 萬」
    if (/以上|起跳|起|\+|^\s*[~～\-](?!\s*\d)/.test(ctxAfter) || /至少|最少|最低|起碼/.test(ctxBefore)) res.min = v;
    else if (/以內|以下|內|上限|為限|封頂/.test(ctxAfter) || /不超過|最多|最高|上限|頂多/.test(ctxBefore)) { res.max = v; }
    else { res.min = v; res.max = v; }
  }
  return res;
}

/** 正規化成「總案件金額」概估值，供規則比較用（月薪 × 工期月數、時薪 × 160 小時/月）。 */
export function budgetValue(job, which = 'max') {
  const v = which === 'max' ? (job.budget_max ?? job.budget_min) : (job.budget_min ?? job.budget_max);
  if (v == null) return null;
  if (job.budget_period === 'month') return v * Math.max(1, Math.round((job.duration_days || 30) / 30));
  if (job.budget_period === 'hour') return v * 160;
  return v;
}

// ---- 工期 ----

const DUR_RE = /(\d+(?:\.\d+)?|[一二兩三四五六七八九十半]+)\s*(?:[~\-到至]\s*(\d+(?:\.\d+)?|[一二兩三四五六七八九十]+)\s*)?(個)?\s*(工作天|工作日|天|日|週|周|星期|禮拜|個月|月|年|days?|weeks?|months?)/gi;
const DUR_UNIT_DAYS = { 工作天: 1.4, 工作日: 1.4, 天: 1, 日: 1, 週: 7, 周: 7, 星期: 7, 禮拜: 7, 個月: 30, 月: 30, 年: 365,
  day: 1, days: 1, week: 7, weeks: 7, month: 30, months: 30 };

// 只用在「工期」欄位裡的英文縮寫：2W = 2 週、1.5M = 1.5 個月、10D = 10 天
// （在預算欄位裡 W 是「萬」，所以這個規則只套用在工期欄位）
const DUR_SHORT_RE = /(\d+(?:\.\d+)?)\s*(?:[~\-到至]\s*(\d+(?:\.\d+)?)\s*)?([wWmMdD])(?:ks?|KS?)?(?![a-zA-Z])/;
const DUR_SHORT_DAYS = { w: 7, m: 30, d: 1 };

function toNum(s) {
  if (s === '半') return 0.5;
  if (/^\d/.test(s)) return parseFloat(s);
  return parseChineseNumber(s.replace('半', '')) ?? null;
}

/** 從發文日到「M/D」有幾天（日期已過就算明年） */
function daysUntil(postedAt, month, day) {
  const base = new Date((postedAt ?? Date.now()) + 8 * 3600e3);
  let target = Date.UTC(base.getUTCFullYear(), month - 1, day);
  if (target < base.getTime() - 86400e3) target = Date.UTC(base.getUTCFullYear() + 1, month - 1, day);
  const days = Math.round((target - base.getTime()) / 86400e3);
  return days > 0 && days <= 3 * 365 ? days : null;
}

/**
 * 從工期欄位或內文推估工期。
 * 回傳 { text, days }；找不到則 { text: null, days: null }。
 */
export function parseDuration(sections, body, postedAt = null, title = '') {
  // 工期欄位裡的「2W」「1.5M」
  if (sections.duration) {
    const s = normalizeDigits(sections.duration).match(DUR_SHORT_RE);
    if (s) {
      const n = Math.max(parseFloat(s[1]), s[2] ? parseFloat(s[2]) : 0);
      const days = Math.round(n * DUR_SHORT_DAYS[s[3].toLowerCase()]);
      if (days > 0 && days <= 3 * 365) return { text: s[0].trim(), days };
    }
  }
  const sources = [sections.duration, sections.description, sections.requirements, sections.notes]
    .filter(Boolean)
    .map(normalizeDigits);
  if (body) {
    // 最後從全文找（各種自創的標籤寫法），但先去掉「有效時間」那段
    sources.push(normalizeDigits(body.replace(/有效時間\s*[:：][^\n]*/g, '')));
  }
  if (title) sources.push(normalizeDigits(title)); // 最後才看標題，例如「[發案] 形象網站 一個月內」

  // 明確寫了結案日期，例如「案件預計 7/30 結案」，比內文零散的「持續一個月」更準
  // （PTT 每行約 40 字會自動換行，所以「7/」和「30」中間可能夾著換行）
  for (const text of sources) {
    const end = text.match(/(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*[日號]?\s*(?:前|之前|以前)?\s*(?:結案|完成|上線|交件|交付|截止)/);
    if (end && +end[1] >= 1 && +end[1] <= 12 && +end[2] >= 1 && +end[2] <= 31) {
      const days = daysUntil(postedAt, +end[1], +end[2]);
      if (days) return { text: `${+end[1]}/${+end[2]} ${end[0].match(/結案|完成|上線|交件|交付|截止/)[0]}`, days };
    }
  }

  for (const text of sources) {
    DUR_RE.lastIndex = 0;
    let m;
    while ((m = DUR_RE.exec(text))) {
      const ctx = text.slice(Math.max(0, m.index - 12), m.index + m[0].length + 6);
      // 排除「每天 2 小時」「保固 3 個月」「年資 3 年」「月底」等非工期語境
      if (/保固|維護|保養|年資|經驗|每週|每周|每月|每天|成立|歷史|營運/.test(ctx)) continue;
      // 「2年以上 UI/UX 設計經驗」：「經驗」可能離數字很遠，所以看同一行剩下的字；「N 年以上」幾乎都是經驗要求
      const restOfLine = text.slice(m.index + m[0].length).split('\n')[0].slice(0, 40);
      if (/經驗|年資|資歷|經歷|工作經/.test(restOfLine)) continue;
      if (/^[年]$/.test(m[4]) && /^\s*以上/.test(restOfLine)) continue;
      // 「一周一兩到三天」「一週 2 次」是頻率，不是工期
      if (/^\s*[一二兩三四五六七\d]+\s*(?:[到~\-至]\s*[一二兩三四五六七\d]+\s*)?(?:天|次|日)/.test(text.slice(m.index + m[0].length))) continue;
      if (m[4] === '月' && !m[3] && /^\d+\s*月$/.test(m[0]) && /\d+\s*月\s*\d+\s*[日號]/.test(text.slice(m.index, m.index + 10))) continue;
      if (m[4] === '月' && !m[3] && !/[~\-到至]/.test(m[0])) continue; // 「12月」是月份不是工期
      const n1 = toNum(m[1]);
      const n2 = m[2] ? toNum(m[2]) : null;
      if (n1 == null) continue;
      const n = Math.max(n1, n2 ?? 0);
      const days = Math.round(n * DUR_UNIT_DAYS[m[4].toLowerCase()]);
      if (days <= 0 || days > 3 * 365) continue;
      return { text: m[0].trim(), days };
    }
    // 「月底前」「年底前」「X/Y 前」
    const dl = text.match(/(這個?月底|月底|年底|農曆年前|過年前|(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*[日號]?\s*(?:前|之前|以前))/);
    if (dl) {
      const base = postedAt ? new Date(postedAt + 8 * 3600e3) : new Date(Date.now() + 8 * 3600e3);
      let target;
      if (/月底/.test(dl[1])) target = Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0);
      else if (/年底/.test(dl[1])) target = Date.UTC(base.getUTCFullYear(), 11, 31);
      else if (dl[2]) {
        const days = daysUntil(postedAt, +dl[2], +dl[3]);
        if (days) return { text: dl[0].trim(), days };
      }
      if (target) {
        const days = Math.max(1, Math.round((target - base.getTime()) / 86400e3));
        return { text: dl[0].trim(), days };
      }
    }
  }
  return { text: null, days: null };
}

// ---- 技術標籤 ----

const TAGS = [
  ['Python', /python|django|flask|fastapi/i],
  ['JavaScript', /javascript|\bjs\b|jquery/i],
  ['TypeScript', /typescript|\bts\b/i],
  ['React', /react(?!\s*native)/i],
  ['React Native', /react\s*native/i],
  ['Vue', /\bvue|nuxt/i],
  ['Angular', /angular/i],
  ['Node.js', /node\.?js|express|nestjs/i],
  ['PHP', /\bphp\b/i],
  ['Laravel', /laravel/i],
  ['Java', /\bjava\b(?!\s*script)|spring/i],
  ['C#/.NET', /c#|\.net\b|asp\.net/i],
  ['C/C++', /c\+\+|\bc語言/i],
  ['Go', /[Gg][Oo][Ll][Aa][Nn][Gg]|\bGo\b/], // 大小寫敏感的 Go，避免誤判英文 go
  ['Rust', /\brust\b/i],
  ['Swift/iOS', /swift|\bios\b|iphone/i],
  ['Kotlin/Android', /kotlin|android|安卓/i],
  ['Flutter', /flutter|dart/i],
  ['Unity', /unity/i],
  ['WordPress', /wordpress|\bwp\b/i],
  ['Shopify', /shopify/i],
  ['爬蟲', /爬蟲|crawler|scrap/i],
  ['AI/機器學習', /\bai\b|機器學習|深度學習|machine learning|\bllm\b|gpt|chatgpt|openai|claude|影像辨識|yolo/i],
  ['LINE Bot', /line\s*bot|line\s*官方|liff|line\s*message/i],
  ['小程式', /小程式|小程序|mini\s*program/i],
  ['資料庫', /mysql|postgres|sql\s*server|mongodb|資料庫|\bsql\b|redis/i],
  ['雲端', /\baws\b|\bgcp\b|azure|cloudflare|firebase|docker|k8s|kubernetes/i],
  ['Excel/VBA', /excel|vba|google\s*sheet|試算表|apps\s*script/i],
  ['嵌入式', /嵌入式|arduino|raspberry|樹莓派|stm32|esp32|plc|單晶片|韌體|firmware/i],
  ['區塊鏈', /區塊鏈|blockchain|web3|solidity|智能合約|nft/i],
  ['網站', /網站|網頁|website|landing\s*page|官網|形象網/i],
  ['App', /\bapp\b|手機應用/i],
  ['UI/UX設計', /ui\s*\/?\s*ux|介面設計|figma|視覺設計|切版/i],
  ['金流', /金流|綠界|藍新|newebpay|ecpay|stripe|paypal|line\s*pay/i],
];

export function extractTags(text) {
  return TAGS.filter(([, re]) => re.test(text)).map(([t]) => t);
}

// ---- 地區 / 遠端 ----

const REMOTE_RE = /遠端|遠距|remote|不限地區|不限地點|地點不限|地區不限|在家工作|可在家|居家辦公|線上(協助|討論|會議|溝通|工作|作業|合作|接案)|視訊/i;
const NOT_REMOTE_RE = /(不|無法|不可|不接受|不能|不提供)\s*(遠端|remote)/i;
const isRemote = (text) => REMOTE_RE.test(text) && !NOT_REMOTE_RE.test(text);

// ---- 個資遮蔽：發案人的 email / 電話 / LINE ID 不需要存，也不該送給 LLM ----

export function redactContacts(text) {
  if (!text) return text;
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email已隱藏]')
    .replace(/(?:\+?886[-\s]?|0)9\d{2}[-\s]?\d{3}[-\s]?\d{3}/g, '[電話已隱藏]')
    .replace(/\(?0\d{1,2}\)?[-\s]?\d{3,4}[-\s]?\d{4}/g, '[電話已隱藏]')
    // 只遮「LINE ID: xxx」「LINE：xxx」這種聯絡方式，不能把「LINE Bot」「LINE Messaging API」也遮掉
    .replace(/(line\s*id\s*[:：]?\s*|line\s*@\s*[:：]?\s*|line\s*[:：]\s*)@?[A-Za-z0-9._-]{3,}/gi, '$1[LINE已隱藏]');
}

// ---------- 整合：文章 → 結構化案件 ----------

// ---- 「已徵到」判斷 ----
// 發案人找到人後，常會把標題改成「[發案] xxx (已徵到)」或「[已徵到] xxx」，或在內文補一句
// 也認「(已徵)」「【已徵】」「已經徵到」「(已結束)」「(已關閉)」這些寫法
const CLOSED_TITLE_RE = /已\s*(?:經\s*)?徵\s*[到得滿]|徵到了|已\s*找到|已\s*結案|已\s*結束|已\s*關閉|已\s*截止|已\s*額滿|已\s*成交|已\s*發包|[\[【(（]\s*(?:已\s*)?(?:徵|結案|結束|關閉|截止|暫停|取消|徵到|額滿|滿)\s*[\]】)）]|\bclosed\b/i;
// 內文只認比較明確的說法，避免「已找到設計師，還缺工程師」這種被誤判
const CLOSED_BODY_RE = /已\s*(?:經\s*)?徵\s*[到得滿]|徵到了|已\s*結案|已\s*截止|已\s*額滿|已\s*發包|本案已(徵到|找到|結束)/;

export function isClosedTitle(title) {
  return CLOSED_TITLE_RE.test(title || '');
}
export function isClosed(title, body) {
  return isClosedTitle(title) || CLOSED_BODY_RE.test(body || '');
}

// 標題裡的預算，例如「[發案] 形象網站 預算3W」「[發案] App 5~8萬」。
// 一定要有「預算」或金額單位才算，避免把「3D 動畫」的 3 當成預算
const TITLE_BUDGET_RE = /預算\s*[:：]?\s*[^\s\]】)）]+|\d+(?:\.\d+)?\s*(?:[~\-～到]\s*\d+(?:\.\d+)?\s*)?(?:萬|[wWkK](?![a-zA-Z])|元)/;

export function buildJob({ id, url, title, author, postedAt, body }) {
  body = cleanText(body);
  const sections = extractSections(body);
  let budgetText = sections.budget ? pickBudgetLine(sections.budget) : findBudgetInline(body);
  let budget = parseBudget(budgetText);
  if (budget.min == null && budget.max == null) {
    // 內文找不到金額，改看標題
    const t = normalizeDigits(title).match(TITLE_BUDGET_RE);
    if (t) {
      const fromTitle = parseBudget(t[0]);
      if (fromTitle.min != null || fromTitle.max != null) {
        budgetText = `（標題）${t[0]}`;
        budget = { ...fromTitle, negotiable: budget.negotiable || fromTitle.negotiable };
      }
    }
  }
  const duration = parseDuration(sections, body, postedAt, title);
  // 需求說明：「聯絡方式、地區、預算、工期、附註」以外的全部內容。
  // 很多人不照範本、用【核心技術要求】這種小標題自己分段，只取「專案說明」那段會漏掉內容，
  // 長文章也會被誤判成「需求說明過短」
  const description =
    withoutSections(body, ['poster', 'contact', 'location', 'validUntil', 'budget', 'duration', 'notes']) || sections.description || '';
  const location = sections.location ? firstLines(sections.location, 1) : null;
  const fullText = [title, body].join('\n');
  return {
    id,
    url,
    title: title.replace(/^\s*\[發案\]\s*/, '').trim(),
    author: author || null,
    posted_at: postedAt ?? null,
    location: location ? location.slice(0, 50) : null,
    remote: isRemote([title, location, sections.notes, sections.requirements, description].filter(Boolean).join('\n')) ? 1 : 0,
    budget_text: budgetText ? budgetText.slice(0, 120) : null,
    budget_min: budget.min,
    budget_max: budget.max,
    budget_period: budget.period,
    negotiable: budget.negotiable ? 1 : 0,
    duration_text: duration.text,
    duration_days: duration.days,
    valid_until: sections.validUntil ? firstLines(sections.validUntil, 1).slice(0, 50) : null,
    tags: extractTags(fullText),
    description: redactContacts((description || '').slice(0, 4000)),
    requirements: redactContacts((sections.requirements || '').slice(0, 1000)) || null,
    notes: redactContacts((sections.notes || '').slice(0, 1500)) || null,
    closed: isClosed(title, body),
    raw_text: redactContacts(hideSections(body, ['contact']).slice(0, 6000)), // 原文（聯絡方式整段遮掉），給「資料檢查」頁對照用
  };
}

function firstLines(s, n) {
  return s.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, n).join(' ');
}

// 看起來像金額的寫法：三位數以上、帶「萬千元W K」、NT$、時薪月薪、面議報價。
// 「每週 20 小時」這種只有小數字、沒有金額單位的不算
const MONEY_LIKE_RE = /\d[\d,]{2,}|\d\s*(萬|千|[wWkK](?![a-zA-Z])|元)|[一二兩三四五六七八九十]\s*[萬千]|NT|\$|時薪|月薪|議|報價|討論/;

/** 預算段落裡挑出寫金額的那一行（第一行常常是空的或是範本提示） */
function pickBudgetLine(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.slice(0, 4).find((l) => MONEY_LIKE_RE.test(l)) || lines[0] || null;
}

function findBudgetInline(body) {
  const m = body.match(/[^\n]*(預[ \t　]*算|報酬|酬勞|價格|費用)[^\n]*/);
  return m ? m[0].trim() : null;
}

