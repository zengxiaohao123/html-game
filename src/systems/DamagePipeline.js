// src/systems/DamagePipeline.js
// 统一伤害/治疗数值管线（底层系统）
//
// 口径（用户 2026-11-29 裁定）：
//   · 抗性：先加算所有固定值，再乘算所有百分比修正，最终结算时约束到 0~90；
//           0 抗的敌人被减抗没有任何收益（负抗性不产生额外收益）
//   · 伤害乘区：攻击力 → 技能倍率 → 元素伤害加成 → 元素抗性 → 伤害加成
//               → 最终伤害加成（每个来源单独乘区、永不合并）→ 暴击 → 易伤 → 减伤
//   · 真实伤害：无属性，无视抗性 / 减伤 / 闪避 / 护盾 / 层叠护盾；
//               仍享受伤害加成、真实伤害加成、最终伤害加成、易伤，并且吃暴击
//   · 治疗效率加成与受治疗效率加成是两个独立乘区，各自约束到 0%~999%，同名加算
//
// 本模块只做纯计算，不写 hp、不发事件；落血/落治疗由 CombatSystem / HealSystem 负责。
// 便于单测：所有 getter 都接受可选的 buffs 数组（玩家 buff 存在 gs.activeBuffs）。

/** 抗性最终结算区间（百分比） */
export const RESIST_MIN = 0;
export const RESIST_MAX = 90;
/** 抗性原始值区间（设计定义；仅在写入前使用） */
export const RESIST_RAW_MIN = -999;
export const RESIST_RAW_MAX = 999;

/** 暴击（沿用现有实现，不新增暴击率数值） */
export const BASE_CRIT_RATE = 0.05;
export const CRIT_MULTIPLIER = 1.5;

/** 持续时间 99 在此游戏中等同无限 */
export const INFINITE_DURATION = 99;

/** 效率乘区最终结算区间：0 ~ 999% */
export const EFFICIENCY_MIN = 0;
export const EFFICIENCY_MAX = 9.99;

export const DAMAGE_ELEMENTS = ['physical', 'fire', 'water', 'grass', 'thunder', 'ice', 'wind', 'rock'];

/** 数值兜底 */
export function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** 抗性原始值约束到定义区间（-999 ~ 999） */
export function clampRawResistance(v) {
  return Math.min(RESIST_RAW_MAX, Math.max(RESIST_RAW_MIN, num(v)));
}

/** 抗性结算值约束到 0 ~ 90 */
export function clampResistance(v) {
  return Math.min(RESIST_MAX, Math.max(RESIST_MIN, num(v)));
}

/** 效率乘区约束到 0 ~ 9.99（即 0% ~ 999%） */
export function clampEfficiency(v) {
  return Math.min(EFFICIENCY_MAX, Math.max(EFFICIENCY_MIN, num(v, 1)));
}

/**
 * 从单位身上读基础抗性（未做最终约束）。
 * 支持的字段（按优先级）：
 *   unit.resistances / unit.elementResist / unit.elementResistances：{ [element]: number }
 *   unit.resistance：所有元素通用数值
 */
export function readResistanceBase(unit, element) {
  if (!unit) return 0;
  const map = unit.resistances || unit.elementResist || unit.elementResistances;
  if (typeof map === 'number') return num(map);
  if (map && typeof map === 'object') {
    const v = map[element];
    if (Number.isFinite(Number(v))) return Number(v);
    const all = map.all;
    if (Number.isFinite(Number(all))) return Number(all);
    return 0;
  }
  return num(unit.resistance);
}

/**
 * 抗性修正：先把所有固定值加算，再把所有百分比修正乘算（用户 2026-11-29 最终裁定）。
 * 即 (基础抗性 + Σ固定值) × Π百分比修正。
 * resistanceMods: [{ element?: string, mult?: number, add?: number }]
 */
export function applyResistanceMods(base, mods, element) {
  let value = num(base);
  if (!Array.isArray(mods)) return value;
  let mult = 1;
  let add = 0;
  for (const m of mods) {
    if (!m || typeof m !== 'object') continue;
    if (m.element && m.element !== 'all' && m.element !== element) continue;
    mult *= num(m.mult, 1);
    add += num(m.add, 0);
  }
  return (value + add) * mult;
}

/**
 * 单位对某元素的最终抗性（已约束 0~90）。
 * 传入 buffs 时，同名/多来源的抗性修正会按「元素同级」累加进抵抗性修正区。
 */
export function getResistance(unit, element, buffs = []) {
  const base = readResistanceBase(unit, element);
  const mods = Array.isArray(unit?.resistanceMods) ? unit.resistanceMods.slice() : [];
  for (const b of (buffs || [])) {
    const modsArr = b?.params?.resistanceMods;
    if (Array.isArray(modsArr)) {
      for (const m of modsArr) {
        if (m && (!m.element || m.element === 'all' || m.element === element)) mods.push(m);
      }
    }
    const mod = b?.params?.resistanceMod;
    if (!mod) continue;
    if (mod.element && mod.element !== 'all' && mod.element !== element) continue;
    mods.push(mod);
  }
  return clampResistance(applyResistanceMods(base, mods, element));
}

/** 汇总 buffs 里某个数值字段（可限定元素）；同名取最高由调用方按需使用 */
function sumBuffParam(buffs, key, element) {
  let total = 0;
  for (const b of (buffs || [])) {
    const p = b?.params;
    if (!p) continue;
    const v = p[key];
    if (!Number.isFinite(Number(v))) continue;
    if (element && p.element && p.element !== 'all' && p.element !== element) continue;
    total += Number(v);
  }
  return total;
}

/** 元素伤害加成（仅普通元素伤害；真实伤害不吃） */
export function getElementDamageBonus(attacker, element, buffs = []) {
  if (!attacker) return sumBuffParam(buffs, 'elementDamageBonus', element);
  const map = attacker.elementDamageBonus || attacker.elementBonus;
  let base = 0;
  if (typeof map === 'number') base = num(map);
  else if (map && typeof map === 'object') base = num(map[element] ?? map.all);
  return base + sumBuffParam(buffs, 'elementDamageBonus', element);
}

/** 伤害加成（对元素伤害与真实伤害均有效；流失生命值类不吃） */
export function getDamageBonus(attacker, buffs = []) {
  const base = attacker ? num(attacker.damageBonus) : 0;
  return base + sumBuffParam(buffs, 'damageBonus');
}

/** 真实伤害加成（仅真实伤害） */
export function getRealDamageBonus(attacker, buffs = []) {
  const base = attacker ? num(attacker.realDamageBonus) : 0;
  return base + sumBuffParam(buffs, 'realDamageBonus');
}

/**
 * 最终伤害加成列表：每个来源一个独立乘区，永不合并。
 * 返回原始倍率列表（0.5 表示「提升至 150%」→ 乘 1.5）。
 */
export function getFinalDamageBonuses(attacker, buffs = []) {
  const out = [];
  const own = attacker?.finalDamageBonuses;
  if (Array.isArray(own)) {
    for (const v of own) if (Number.isFinite(Number(v))) out.push(Number(v));
  } else if (Number.isFinite(Number(attacker?.finalDamageBonus))) {
    out.push(Number(attacker.finalDamageBonus));
  }
  for (const b of (buffs || [])) {
    const p = b?.params;
    if (!p) continue;
    if (Number.isFinite(Number(p.finalDamageBonus))) out.push(Number(p.finalDamageBonus));
    if (Array.isArray(p.finalDamageBonuses)) {
      for (const v of p.finalDamageBonuses) if (Number.isFinite(Number(v))) out.push(Number(v));
    }
  }
  return out;
}

/** 乘区合并：Π(1 + bonus) */
export function multiplyFinalBonuses(bonuses) {
  let mul = 1;
  for (const b of (bonuses || [])) mul *= (1 + num(b));
  return mul;
}

/** 减伤（仅普通伤害；真实伤害无视） */
export function getDamageReduction(defender, buffs = []) {
  const base = defender ? num(defender.damageReduction) : 0;
  return base + sumBuffParam(buffs, 'damageReduction');
}

/** 治疗效率加成（施治方；默认 1 = 100%） */
export function getHealEfficiency(healer, buffs = []) {
  const base = healer ? num(healer.healEfficiency, 1) : 1;
  return clampEfficiency(base + sumBuffParam(buffs, 'healEfficiency'));
}

/** 受治疗效率加成（受治方；默认 1 = 100%） */
export function getHealReceivedEfficiency(target, buffs = []) {
  const base = target ? num(target.healReceivedEfficiency, 1) : 1;
  return clampEfficiency(base + sumBuffParam(buffs, 'healReceivedEfficiency'));
}

/**
 * 攻击力：基础攻击力 × (1 + 临时攻击力%) + 临时攻击力固定值。
 * 未提供 baseAtk 时回落到 unit.atk（兼容现有角色/生物数据）。
 */
export function resolveAttackPower(unit) {
  if (!unit) return 0;
  if (Number.isFinite(Number(unit.baseAtk))) {
    const pct = num(unit.tempAtkPct);
    const flat = num(unit.tempAtkFlat);
    return num(unit.baseAtk) * (1 + pct) + flat;
  }
  return num(unit.atk);
}

/**
 * 统一伤害乘区结算（不落血、不扣护盾）。
 * @param {object} opts
 * @param {number} opts.amount           已经过攻击力×技能倍率与既有天赋修正的基础伤害
 * @param {string} [opts.element]
 * @param {boolean} [opts.realDamage]
 * @param {object} [opts.attacker]
 * @param {object} [opts.defender]
 * @param {Array}  [opts.attackerBuffs]
 * @param {Array}  [opts.defenderBuffs]
 * @param {number} [opts.critMultiplier=1] 已判定的暴击倍率
 * @param {number} [opts.vulnerableMultiplier=1] 受击方易伤倍率（同名取最高后）
 * @param {boolean} [opts.includeElement=true]
 * @param {boolean} [opts.includeResistance=true]
 * @param {boolean} [opts.includeReduction=true]
 * @returns {{ finalDamage:number, beforeShield:number, elementMul:number, resistMul:number,
 *             damageBonusMul:number, finalMul:number, critMul:number, vulnerableMul:number,
 *             reductionMul:number, realBonusMul:number }}
 */
export function resolveDamage(opts = {}) {
  const {
    amount,
    element = 'physical',
    realDamage = false,
    attacker = null,
    defender = null,
    attackerBuffs = [],
    defenderBuffs = [],
    critMultiplier = 1,
    vulnerableMultiplier = 1,
    includeElement = true,
    includeResistance = true,
    includeReduction = true,
  } = opts;

  let dmg = Math.max(0, num(amount));

  const elementMul = (!realDamage && includeElement)
    ? 1 + getElementDamageBonus(attacker, element, attackerBuffs)
    : 1;
  const resistMul = (!realDamage && includeResistance)
    ? Math.max(0, (100 - getResistance(defender, element, defenderBuffs)) / 100)
    : 1;
  const damageBonusMul = 1 + getDamageBonus(attacker, attackerBuffs);
  const realBonusMul = realDamage ? 1 + getRealDamageBonus(attacker, attackerBuffs) : 1;
  const reductionMul = (!realDamage && includeReduction)
    ? Math.max(0, 1 - getDamageReduction(defender, defenderBuffs))
    : 1;
  // 最终伤害加成：独立乘区，尽可能最后加入（Q6：高贵、不可稀释）
  const finalMul = multiplyFinalBonuses(getFinalDamageBonuses(attacker, attackerBuffs));

  // 乘区顺序（2026-12-30 裁定）：
  // 攻击力 → 元素加成 → 抗性 → 伤害加成 → 暴击 → 易伤 → 真实加成 → 减伤 → 最终伤害加成（最后）
  const beforeShield = Math.max(0, Math.floor(
    dmg * elementMul * resistMul * damageBonusMul
      * num(critMultiplier, 1) * num(vulnerableMultiplier, 1) * realBonusMul * reductionMul
      * finalMul,
  ));

  return {
    finalDamage: beforeShield,
    beforeShield,
    elementMul,
    resistMul,
    damageBonusMul,
    finalMul,
    critMul: num(critMultiplier, 1),
    vulnerableMul: num(vulnerableMultiplier, 1),
    reductionMul,
    realBonusMul,
  };
}

/**
 * 治疗量结算：基础值 × 治疗效率 × 受治疗效率，向下取整。
 * @param {number} amount 基础治疗量
 * @param {object} [opts]
 * @param {object} [opts.healer]
 * @param {object} [opts.target]
 * @param {Array}  [opts.healerBuffs]
 * @param {Array}  [opts.targetBuffs]
 * @returns {{ healed:number, healEfficiency:number, receivedEfficiency:number }}
 */
export function resolveHeal(amount, opts = {}) {
  const {
    healer = null,
    target = null,
    healerBuffs = [],
    targetBuffs = [],
  } = opts;
  const healEfficiency = getHealEfficiency(healer, healerBuffs);
  const receivedEfficiency = getHealReceivedEfficiency(target, targetBuffs);
  const healed = Math.max(0, Math.floor(Math.max(0, num(amount)) * healEfficiency * receivedEfficiency));
  return { healed, healEfficiency, receivedEfficiency };
}

export const DamagePipeline = {
  RESIST_MIN,
  RESIST_MAX,
  RESIST_RAW_MIN,
  RESIST_RAW_MAX,
  BASE_CRIT_RATE,
  CRIT_MULTIPLIER,
  INFINITE_DURATION,
  EFFICIENCY_MIN,
  EFFICIENCY_MAX,
  DAMAGE_ELEMENTS,
  clampRawResistance,
  clampResistance,
  clampEfficiency,
  readResistanceBase,
  applyResistanceMods,
  getResistance,
  getElementDamageBonus,
  getDamageBonus,
  getRealDamageBonus,
  getFinalDamageBonuses,
  multiplyFinalBonuses,
  getDamageReduction,
  getHealEfficiency,
  getHealReceivedEfficiency,
  resolveAttackPower,
  resolveDamage,
  resolveHeal,
};

export default DamagePipeline;
