// src/systems/ValueSystem.js
// 价值倍率（底层系统）
//
// 口径（用户 2026-11-29）：
//   · 所有关于价值的乘区均为「加算」：一切以基础价值计算增加量
//   · 例：玉米酒同时享受「玉米及合成物 +25%」与「酒类 +25%」→ 总 +50%
//   · 价格（商店买入）与价值（卖出）完全独立，本模块只管价值
//   · 实例价值（郁金香 / 蒲公英 / 幽怜草等）以实例值为基础，再叠加倍率
//
// 倍率来源统一登记在 gs.valueMultipliers：
//   { id, mult, items?: string[], match?: (itemId, ctx) => boolean }
//   items 命中或 match 返回 true 时，该来源生效。

import { ITEMS } from '../data/items.js';

/** 取（必要时初始化）倍率登记表 */
export function ensureValueMultipliers(gs) {
  if (!gs || typeof gs !== 'object') return [];
  if (!Array.isArray(gs.valueMultipliers)) gs.valueMultipliers = [];
  return gs.valueMultipliers;
}

/**
 * 登记 / 覆盖一个价值倍率来源（同一 id 幂等）
 * @param {object} gs
 * @param {{id:string, mult:number, items?:string[], match?:Function}} source
 */
export function setValueMultiplier(gs, source) {
  if (!source || !source.id) return null;
  const list = ensureValueMultipliers(gs);
  const entry = {
    id: source.id,
    mult: Number(source.mult) || 0,
    items: Array.isArray(source.items) ? source.items.slice() : null,
    match: typeof source.match === 'function' ? source.match : null,
  };
  const idx = list.findIndex((e) => e && e.id === entry.id);
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
  return entry;
}

/** 移除某个来源 */
export function clearValueMultiplier(gs, id) {
  if (!gs || !Array.isArray(gs.valueMultipliers)) return;
  gs.valueMultipliers = gs.valueMultipliers.filter((e) => e && e.id !== id);
}

/** 某物品命中的全部倍率来源 */
export function matchingValueSources(gs, itemId, ctx = {}) {
  const out = [];
  for (const e of (gs?.valueMultipliers || [])) {
    if (!e) continue;
    if (Array.isArray(e.items) && e.items.includes(itemId)) { out.push(e); continue; }
    if (typeof e.match === 'function') {
      try {
        if (e.match(itemId, ctx)) out.push(e);
      } catch (err) {
        // 匹配函数异常不影响其它来源
      }
    }
  }
  return out;
}

/**
 * 某物品的价值倍率总和（加算）
 * @returns {number} 0.5 表示 +50%
 */
export function getValueMultiplier(gs, itemId, ctx = {}) {
  let total = 0;
  for (const e of matchingValueSources(gs, itemId, ctx)) total += Number(e.mult) || 0;
  return total;
}

/**
 * 结算物品价值：round2(基础价值 × (1 + Σ倍率))
 * 口径（2026-12-05 用户确认）：价值、价格以两位小数参与计算；UI 显示时四舍五入取整。
 * @param {object} gs
 * @param {string} itemId
 * @param {object} [opts] { baseValue } 实例价值优先；缺省用 ITEMS[itemId].value
 * @returns {number}
 */
export function getItemValue(gs, itemId, opts = {}) {
  const base = (opts.baseValue !== undefined && opts.baseValue !== null)
    ? Number(opts.baseValue)
    : Number(ITEMS[itemId]?.value ?? 0);
  if (!Number.isFinite(base)) return 0;
  const mult = getValueMultiplier(gs, itemId, opts.ctx || {});
  return Math.round(base * (1 + mult) * 100) / 100;
}

/** UI 展示口径：四舍五入取整，不显示小数 */
export function displayValue(v) {
  return Math.round(Number(v) || 0);
}

export const ValueSystem = {
  ensureValueMultipliers,
  setValueMultiplier,
  clearValueMultiplier,
  matchingValueSources,
  getValueMultiplier,
  getItemValue,
  displayValue,
};

export default ValueSystem;
