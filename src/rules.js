// 規則篩選
//   1. 全站規則：沒通過的不送 AI 打分（省錢）
//   2. 個人規則：使用者在網頁上設定的條件（存在自己的瀏覽器，不需要帳號）

import { budgetValue } from './parser.js';

export const GLOBAL_RULES = {
  minBudget: 3000,                                  // 預算低於 3000 元直接略過
  minDescriptionLength: 30,                         // 說明太短的略過
  excludeKeywords: ['抽成制', '無底薪', '無預算'],   // 出現這些字就略過
};

const text = (job) => [job.title, job.description, (job.tags || []).join(' ')].join('\n').toLowerCase();

export function applyGlobalRules(job, rules = GLOBAL_RULES) {
  const reasons = [];
  if (job.closed) reasons.push('已徵到');
  const budget = budgetValue(job);
  if (budget != null && budget < rules.minBudget) reasons.push(`預算過低（約 ${budget} 元）`);
  if ((job.description || '').replace(/\s/g, '').length < rules.minDescriptionLength) reasons.push('需求說明過短');
  for (const kw of rules.excludeKeywords) if (text(job).includes(kw)) reasons.push(`含「${kw}」`);
  return { pass: reasons.length === 0, reasons };
}

/** 整理使用者送來的設定：只接受這幾個欄位，型別與長度都檢查。 */
export function cleanPrefs(input = {}) {
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.trim().slice(0, 30)).filter(Boolean).slice(0, 20) : []);
  const money = (v) => Math.max(0, Math.min(100_000_000, parseInt(v, 10) || 0));
  let minBudget = money(input.minBudget);
  let maxBudget = money(input.maxBudget);
  if (minBudget && maxBudget && minBudget > maxBudget) [minBudget, maxBudget] = [maxBudget, minBudget]; // 填反了就對調
  return {
    minBudget,
    maxBudget,
    includeKeywords: list(input.includeKeywords),
    excludeKeywords: list(input.excludeKeywords),
  };
}

/** 個人規則：回傳是否符合、不符合的原因 */
export function applyUserRules(job, prefs) {
  const reasons = [];
  const t = text(job);
  // 預算範圍：案子的預算區間只要跟你設定的範圍有重疊就算符合
  //   例如案子「3~5萬」、你設定 4 萬～6 萬 → 有重疊，符合
  if (prefs.minBudget || prefs.maxBudget) {
    // 案子最多給多少（「5 萬以上」沒有上限，所以是無限大）
    const high = job.budget_max == null ? (job.budget_min == null ? null : Infinity) : budgetValue(job, 'max');
    const low = job.budget_min == null ? (high == null ? null : 0) : budgetValue(job, 'min'); // 案子最少給多少（「1萬以內」最少是 0）
    if (high == null) reasons.push('預算未標明'); // 沒寫預算就無法判斷，歸到不符合
    else {
      if (prefs.minBudget && high < prefs.minBudget) reasons.push(`預算低於 ${prefs.minBudget.toLocaleString()}`);
      if (prefs.maxBudget && low > prefs.maxBudget) reasons.push(`預算高於 ${prefs.maxBudget.toLocaleString()}`);
    }
  }
  if (prefs.includeKeywords.length && !prefs.includeKeywords.some((k) => t.includes(k.toLowerCase()))) reasons.push('沒有指定關鍵字');
  for (const k of prefs.excludeKeywords) if (t.includes(k.toLowerCase())) reasons.push(`含「${k}」`);
  return { pass: reasons.length === 0, reasons };
}


