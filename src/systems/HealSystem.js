// src/systems/HealSystem.js
// 统一的"回复生命值"入口（角色与生物共用一套治疗管线）。
//
// 为什么需要它：v0.5 的【角色回复生命值时】是一个全局触发点（艾草田块依赖它），
// 如果各个回血来源各写一段 `hp = min(max, hp + x)`，就一定会漏订阅。
// 所有回血都必须走 healUnit() / healPlayer()，由它统一：
//   治疗效率加成 × 受治疗效率加成（两个独立乘区，0%~999%，同名加算）→ clamp → 发事件 → fire onHeal。
// 满血被治疗视为「受到治疗」，会记录溢出量（overheal）并照常 fire onHeal。

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { HookDispatcher } from '../core/HookDispatcher.js';
import { devLog } from '../core/Logger.js';
import * as DamagePipeline from './DamagePipeline.js';

/** 取单位实际挂 buff 的数组（玩家 buff 在 gs.activeBuffs） */
function buffsOf(gs, unit) {
  if (!unit || typeof unit !== 'object') return [];
  if (Array.isArray(unit.activeBuffs)) return unit.activeBuffs;
  if (gs && unit === gs.player && Array.isArray(gs.activeBuffs)) return gs.activeBuffs;
  return [];
}

/**
 * 通用治疗：对角色或生物回复生命值。
 * @param {object} gs
 * @param {object} unit 角色（gs.player）或生物
 * @param {number} amount 基础回复量（>0）
 * @param {object} [opts] { source, healer, healerBuffs }
 * @returns {number} 实际回复量（被上限截断后的值；满血时为 0，但仍视为受到治疗）
 */
export function healUnit(gs, unit, amount, opts = {}) {
  if (!unit || !amount || amount <= 0) return 0;

  const healer = opts.healer || (unit === gs?.player ? gs.player : null);
  const { healed: rawHeal } = DamagePipeline.resolveHeal(amount, {
    healer,
    target: unit,
    healerBuffs: opts.healerBuffs || buffsOf(gs, healer),
    targetBuffs: buffsOf(gs, unit),
  });
  if (rawHeal <= 0) return 0;

  const before = Number(unit.hp) || 0;
  const max = Number(unit.maxHp) || 0;
  unit.hp = Math.min(max, before + rawHeal);
  const actual = unit.hp - before;
  const overheal = rawHeal - actual;

  EventBus.emit(GE.HP_CHANGE, {
    newValue: unit.hp,
    delta: actual,
    healed: rawHeal,
    overheal,
    reason: opts.source || 'heal',
  });

  // 【角色治疗时】—— 可追溯到治疗者（天赋/技能），目标可为角色或生物
  if (gs) {
    HookDispatcher.fire('onHealUnit', {
      gs,
      target: unit,
      healer,
      // 治疗者角色 id：技能/天赋治疗时可追溯到施术角色，用于「该角色的技能冷却 -1」
      healerRoleId: opts.healerRoleId || null,
      amount: actual,
      healed: rawHeal,
      overheal,
      source: opts.source || 'heal',
    });
  }

  // 【角色回复生命值时】—— 任意途径都算；满血溢出也视为受到治疗
  if (gs && unit === gs.player) {
    HookDispatcher.fire('onHeal', {
      gs,
      amount: actual,
      healed: rawHeal,
      overheal,
      source: opts.source || 'heal',
    });
  }
  devLog.info('[Heal]', opts.source || 'heal', '+', actual, `(overheal ${overheal}, ${before}→${unit.hp})`);
  return actual;
}

/**
 * 为角色回复生命值
 * @param {object} gs
 * @param {number} amount 回复量（>0）
 * @param {object} opts   { source: string, healer?: object }
 * @returns {number} 实际回复量（被上限截断后的值）
 */
export function healPlayer(gs, amount, opts = {}) {
  return healUnit(gs, gs?.player, amount, opts);
}

/**
 * 按最大生命值百分比回复（基础百分比治疗，仍受两个治疗效率乘区影响）
 */
export function healPlayerByPercent(gs, pct, opts = {}) {
  return healPlayer(gs, Math.max(1, Math.floor(gs.player.maxHp * pct)), opts);
}

/**
 * 生命值上限变化（角色与生物统一口径）：
 *   上限提高 / 下降时，当前生命值按原「当前/上限」百分比同步换算；
 *   上限下降后当前生命值不低于 1，且不超过新上限。
 * @param {object} unit 含 hp / maxHp 的单位（角色或生物）
 * @param {number} newMax 新的上限
 * @returns {number} 当前生命值的变化量
 */
export function applyMaxHp(unit, newMax) {
  if (!unit) return 0;
  const oldMax = Number(unit.maxHp) || 0;
  const oldHp = Number.isFinite(unit.hp) ? unit.hp : oldMax;
  const ratio = oldMax > 0 ? oldHp / oldMax : 1;
  const max = Math.max(1, Math.round(newMax * 10) / 10);
  // 新上限是整数（角色）时当前生命取整；带小数的上限（生物）保留 1 位，且不超过新上限
  const precision = Number.isInteger(max) ? 1 : 10;
  const raw = Math.max(1, Math.min(max, max * ratio));
  const scaled = Math.min(max, Math.round(raw * precision) / precision);
  unit.maxHp = max;
  unit.hp = scaled;
  return scaled - oldHp;
}

export const HealSystem = { healUnit, healPlayer, healPlayerByPercent, applyMaxHp };
