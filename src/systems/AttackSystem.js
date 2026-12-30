// src/systems/AttackSystem.js
// ═══════════════════════════════════════════════════════════════════════════
// 攻击系统 —— 2026-12-30 基础框架（当前为骨架，运行时附着尚未接线）
//
// 【为什么需要攻击系统】
// 技能既属于物品系统、又属于攻击系统，是同一实体的两种视角：
//   · 物品系统（§16）把技能当「物品」：编号、稀有度、叠放、获取途径、触发时点、
//     玩家可见描述、进不进随机池——管的是"这个东西是什么、从哪来、怎么展示"。
//   · 攻击系统把技能当「一次出手」：攻击来源、来源阵营、被攻击者、被攻击阵营、
//     伤害量、附着元素量、范围、索敌逻辑、段数——管的是"这一次打出去发生什么"。
//
// 攻击系统不只覆盖技能，还覆盖所有"一次出手"：
//   · 技能（SKL-*）——走 CombatSystem.calculateDamage
//   · 设施/地块投射物与实体（ATK-F-*）——豌豆 / 卷心菜 / 土豆地雷 / 玉米轰炸，
//     走 ProjectileSystem / MineSystem / CombatSystem.applyElementalDamageToCreature
//   · 未来敌人攻击（ATK-E-*）——§7.3 敌人攻击系统实现后接入
//
// 【统一攻击管线（2026-12-30 新增）】
// 历史上技能与设施投射物是两套独立实现。现在统一为一条管线：
//   resolveAttack(gs, ctx)
//     1. 从 ATTACKS 表查攻击定义（ctx.code）
//     2. 取目标段（ctx.segment）的伤害/范围/索敌/附着
//     3. 调 ctx.execDamage() —— 由调用方传入实际伤害结算（技能走完整管线，设施走简化管线）
//     4. 附着由 execDamage 内部走 ElementBarSystem.processHit 完成（唯一入口），本函数不再二次附着
// 技能与设施的伤害逻辑差异保留（技能有暴击/天赋/闪避，设施没有），
// 但"附着"这一步强制统一到 processHit，不再各写一套。
//
// 【本骨架提供什么】
//   · lookup(code)：按攻击编号取攻击定义（ATTACKS，来自数据库「攻击附着」表）
//   · resolveAttack(gs, ctx)：统一攻击管线（查定义 → 结算伤害 → 附着）
//   · resolveAttachment(code, segIdx)：取某一段的附着元素量（供未来元素条系统调用）
//   · describeTarget(code)：返回该攻击的来源/目标/范围/索敌摘要（供信息区/日志）
//
// 【当前边界】
//   · 不做伤害结算（伤害仍走 CombatSystem / DamagePipeline）
//   · 不接线元素条（元素条运行时系统尚未实现，本文件只做数据侧入口）
// ═══════════════════════════════════════════════════════════════════════════
import { ATTACKS, ELEMENT_BAR_PARAMS } from '../data/generated/library.js';

/**
 * 取攻击定义。
 * @param {string} code 攻击编号（SKL-* / ATK-F-* / ATK-E-*）
 * @returns {object|null}
 */
export function lookupAttack(code) {
  return ATTACKS[code] || null;
}

/**
 * 统一攻击管线（2026-12-30）。
 * @param {object} gs 游戏状态
 * @param {object} ctx { code, segment, target, execDamage }
 *   - code: 攻击编号（SKL-*/ATK-F-*/ATK-E-*）
 *   - segment: 段序号（默认 1）
 *   - target: 受击单位
 *   - execDamage: () => object —— 实际伤害结算回调（由调用方决定走哪套伤害逻辑）
 * @returns {object|null} { damageResult, bar }
 */
export function resolveAttack(gs, ctx) {
  const def = ATTACKS[ctx.code];
  if (!def) return null;
  const segIdx = ctx.segment || 1;
  const seg = def.segments.find(s => s.segment === segIdx) || def.segments[0];
  if (!seg) return null;

  // 1. 结算伤害（调用方传入，技能走完整管线、设施走简化管线）
  //    【附着唯一入口】execDamage 内部必须走 ElementBarSystem.processHit 完成附着，
  //    本函数不再二次附着 —— 否则会双重附着（2026-12-30 整改）。
  let damageResult = null;
  if (typeof ctx.execDamage === 'function') {
    damageResult = ctx.execDamage(seg) || null;
  }

  // 2. 取回当前目标元素条状态（只读，附着已由 execDamage→processHit 完成）
  const bar = ctx.target ? ctx.target.elementBar : null;

  return { damageResult, bar };
}

/**
 * 取某一段的附着数据。
 * @param {string} code 攻击编号
 * @param {number} segIdx 段序号（从 1 开始）
 * @returns {{element:string|null, attach:number}|null}
 */
export function resolveAttachment(code, segIdx = 1) {
  const def = ATTACKS[code];
  if (!def) return null;
  const seg = def.segments.find(s => s.segment === segIdx) || def.segments[0];
  if (!seg) return null;
  return { element: seg.element, attach: seg.attach || 0 };
}

/**
 * 攻击摘要（信息区 / 日志用）。
 */
export function describeAttack(code) {
  const def = ATTACKS[code];
  if (!def) return null;
  const first = def.segments[0] || {};
  return {
    code,
    name: def.name,
    sourceType: def.sourceType,
    source: def.source,
    sourceFaction: def.sourceFaction,
    targetType: first.targetType,
    targetFaction: first.targetFaction,
    range: first.range,
    targeting: first.targeting,
    segmentCount: def.segments.length,
  };
}

/**
 * 元素条参数快捷读取（供未来元素条系统）。
 * @param {string} key 参数键（bar.max / burst.decay …）
 * @returns {*}
 */
export function barParam(key) {
  const row = ELEMENT_BAR_PARAMS[key];
  return row ? row.value : undefined;
}

export const AttackSystem = {
  lookupAttack,
  resolveAttack,
  resolveAttachment,
  describeAttack,
  barParam,
};
export default AttackSystem;
