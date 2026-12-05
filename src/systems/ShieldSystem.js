// src/systems/ShieldSystem.js
// 护盾 / 层叠护盾（底层系统）
//
// 护盾口径（用户 2026-11-29 裁定）：
//   · 伤害乘区全部结算完毕后，优先用护盾抵消等数值伤害；不同来源的护盾数值叠加
//   · 无论是否被使用，护盾持续 1 回合，下回合自动消失
//   · 若护盾完全挡住本次伤害：只视为该单位「受到攻击」，不视为「受到伤害」；
//     本次攻击可视为「命中」，但不视为「造成了伤害」
//   · 真实伤害、流失生命值效果无视护盾且不消耗护盾
//
// 层叠护盾（次数盾）与护盾完全独立，持续时间由具体技能决定；此处只提供通用记账原语。

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';

export const SHIELD_DURATION_TURNS = 1;

/** 护盾变化 → 通知 UI（HUD 血条 / 信息区）刷新 */
function notifyShieldChange() {
  try { EventBus?.emit?.(GE.STAT_CHANGE); } catch { /* 非 UI 环境（断言脚本）忽略 */ }
}

/** 取（必要时创建）单位的护盾池 */
export function shieldPoolOf(unit) {
  if (!unit || typeof unit !== 'object') return null;
  if (!Array.isArray(unit.shields)) unit.shields = [];
  return unit.shields;
}

/** 当前护盾总量 */
export function getShieldTotal(unit) {
  if (!unit || !Array.isArray(unit.shields)) return 0;
  let total = 0;
  for (const s of unit.shields) {
    if (s && Number.isFinite(Number(s.amount)) && Number(s.amount) > 0) total += Number(s.amount);
  }
  return total;
}

/**
 * 添加一份护盾（不同来源可叠加；同一来源重复添加也按独立层记账）
 * @param {object} unit
 * @param {number} amount
 * @param {object} [opts] { source, turns=1 }
 * @returns {object|null} 新建的护盾条目
 */
export function addShield(unit, amount, opts = {}) {
  const pool = shieldPoolOf(unit);
  const value = Math.floor(Number(amount));
  if (!pool || !Number.isFinite(value) || value <= 0) return null;
  const entry = {
    id: opts.id || opts.source || `shield_${pool.length + 1}`,
    source: opts.source || null,
    amount: value,
    remainingTurns: Number.isFinite(Number(opts.turns)) ? Number(opts.turns) : SHIELD_DURATION_TURNS,
  };
  pool.push(entry);
  notifyShieldChange();
  return entry;
}

/**
 * 用护盾吸收伤害。
 * @param {object} unit
 * @param {number} damage 已结算完乘区的伤害
 * @param {object} [opts] { isReal=false }
 * @returns {{ absorbed:number, hpDamage:number, fullyAbsorbed:boolean, hadShield:boolean }}
 */
export function absorbDamage(unit, damage, opts = {}) {
  const dmg = Math.max(0, Math.floor(Number(damage) || 0));
  const hadShield = getShieldTotal(unit) > 0;
  if (opts.isReal || dmg <= 0 || !Array.isArray(unit?.shields) || unit.shields.length === 0) {
    return { absorbed: 0, hpDamage: dmg, fullyAbsorbed: false, hadShield };
  }

  let remaining = dmg;
  let absorbed = 0;
  for (const entry of unit.shields) {
    if (remaining <= 0) break;
    const have = Math.max(0, Math.floor(Number(entry?.amount) || 0));
    if (have <= 0) continue;
    const take = Math.min(have, remaining);
    entry.amount = have - take;
    remaining -= take;
    absorbed += take;
  }
  // 清掉被打空的层
  unit.shields = unit.shields.filter((s) => s && Number(s.amount) > 0);

  if (absorbed > 0) notifyShieldChange();
  return {
    absorbed,
    hpDamage: remaining,
    fullyAbsorbed: absorbed > 0 && remaining === 0,
    hadShield,
  };
}

/** 回合推进：护盾持续时间 -1，到期移除 */
export function tickShields(unit, turns = 1) {
  if (!unit || !Array.isArray(unit.shields)) return [];
  const removed = [];
  for (const entry of unit.shields) {
    if (!entry) continue;
    entry.remainingTurns = (Number(entry.remainingTurns) || 0) - turns;
  }
  unit.shields = unit.shields.filter((s) => {
    const keep = s && Number(s.remainingTurns) > 0 && Number(s.amount) > 0;
    if (!keep) removed.push(s);
    return keep;
  });
  if (removed.length) notifyShieldChange();
  return removed;
}

/** 清空护盾（战斗结束 / 换日等） */
export function clearShields(unit) {
  if (!unit) return;
  const had = getShieldTotal(unit) > 0;
  unit.shields = [];
  unit.shield = 0;
  if (had) notifyShieldChange();
}

/** 护盾总量同步到 unit.shield（供 UI 只读字段使用） */
export function syncShieldField(unit) {
  if (!unit) return 0;
  const total = getShieldTotal(unit);
  unit.shield = total;
  return total;
}

// ── 层叠护盾（次数盾）通用原语 ──

/** 层叠护盾剩余层数 */
export function getLayeredShieldCount(unit) {
  return Math.max(0, Math.floor(Number(unit?.layeredShield) || 0));
}

/** 增加层叠护盾层数 */
export function addLayeredShield(unit, count = 1) {
  if (!unit) return 0;
  const n = Math.max(0, Math.floor(Number(count) || 0));
  unit.layeredShield = getLayeredShieldCount(unit) + n;
  return unit.layeredShield;
}

/** 消耗 1 层层叠护盾；成功返回 true */
export function consumeLayeredShield(unit) {
  const left = getLayeredShieldCount(unit);
  if (left <= 0) return false;
  unit.layeredShield = left - 1;
  return true;
}

/** 清空层叠护盾 */
export function clearLayeredShield(unit) {
  if (unit) unit.layeredShield = 0;
}

export const ShieldSystem = {
  SHIELD_DURATION_TURNS,
  shieldPoolOf,
  getShieldTotal,
  addShield,
  absorbDamage,
  tickShields,
  clearShields,
  syncShieldField,
  getLayeredShieldCount,
  addLayeredShield,
  consumeLayeredShield,
  clearLayeredShield,
};

export default ShieldSystem;
