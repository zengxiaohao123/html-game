// src/systems/CombatSystem.js
// Phase 3 —— 伤害计算核心
// 设计文档 §12.5 + §13 元素免疫
// Agent 3 天赋接入：
//   - passive: 烹饪 +maxHp（TalentSystem.firePassive 在游戏启动时 fire）
//              蹁跹 +dodgeRate（同 passive）
//   - damage_flat_bonus: 无所畏惧 +5 物理/火（onDamageDeal 返回 flatBonus 数组）
//   - element_switcher: 何以为我物理/元素乘算（onDamageDeal 返回 physicalMul/elementMul）
//   - wind_crit_bonus: 风息 +20 风元素 / 陆悠悠 +30% 暴击率 / 暴击改风
//   - team_crit_chain: 比翼 陆悠悠暴击后队友下次 +100% 暴击率
//   - death_immunity: 涅槃 致命时 50% HP + 25% atk + 3 天冷却
//   - hp_regen_dodge_bonus: 蹁跹 闪避时主角 +12HP

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { devLog } from '../core/Logger.js';
import { getBuff, isBuffExpired } from '../data/buffs.js';
import { TalentSystem } from './TalentSystem.js';
import { FieldEffects } from './FieldEffects.js';
import { AllyBonusSystem } from './AllyBonusSystem.js';
import { addGold, getGold } from './GoldSystem.js';
import * as DamagePipeline from './DamagePipeline.js';
import * as ShieldSystem from './ShieldSystem.js';
import { ElementBarSystem } from './ElementBarSystem.js';

// 注：CombatSystem 不直接 import LinkSkillSystem（循环依赖），
// 而是 emit GE.ELEMENT_DAMAGE_APPLIED 事件，由 LinkSkillSystem 在 main.js 里订阅

// ── 暴击（沿用现有实现：5% 基础概率 ×1.5；不新增暴击率数值） ──
const BASE_CRIT_RATE = DamagePipeline.BASE_CRIT_RATE;
const CRIT_MULTIPLIER = DamagePipeline.CRIT_MULTIPLIER;
const INFINITE_DURATION = DamagePipeline.INFINITE_DURATION; // 暴击伤害 ×1.5

/**
 * 判定元素免疫
 */
export function elementImmuneCheck(target, element) {
  if (!element || !target) return false;
  if (target.elementImmune && target.elementImmune === element) return true;
  return false;
}

/**
 * 受击方【易伤】倍率。
 * 易伤是**受击方属性**（「受到的伤害增加对应百分比」），与是否有攻击者无关：
 * 角色技能、地块投掷（卷心菜）、场上实体（土豆地雷）统一走这里。
 * §15 同名效果取最高，不叠加；返回 1 + max(strength)，由调用方在最后统一 floor。
 */
export function vulnerableMultiplier(target, extraBuffs = []) {
  let strength = 0;
  const lists = [target?.activeBuffs, extraBuffs];
  for (const list of lists) {
    for (const b of (Array.isArray(list) ? list : [])) {
      if (!b || b.id !== 'vulnerable') continue;
      const def = getBuff('vulnerable');
      const s = b.params?.strength ?? def?.strength ?? 0.30;
      if (typeof s === 'number' && s > strength) strength = s;
    }
  }
  return 1 + Math.max(0, strength);
}

/** 取单位实际挂 buff 的数组：玩家 buff 存在 gs.activeBuffs，其余单位存在自身 activeBuffs */
export function buffListFor(gs, unit) {
  if (!unit || typeof unit !== 'object') return [];
  if (Array.isArray(unit.activeBuffs)) return unit.activeBuffs;
  if (gs && unit === gs.player && Array.isArray(gs.activeBuffs)) return gs.activeBuffs;
  return [];
}

/**
 * 计算并应用伤害（完整天赋接入版）
 * @param {object} opts
 * @returns {{ rawDamage: number, finalDamage: number, dodged: boolean, immune: boolean, isCrit: boolean, finalElement: string }}
 */
export function calculateDamage(opts) {
  const {
    atk, skill, defender, element, realDamage = false, player, gs,
    roleId: attackerRoleId,     // 攻击者角色 id（TalentSystem 需要）
    attacker,                  // 攻击者对象（预留）
  } = opts || {};

  // ── 0. §5.4 停战解除：玩家主动攻击任意生物时，生物停战状态即告结束 ──
  // （player 存在 = 攻击者是我方；defender.kind 存在 = 目标是生物）
  if (gs && player && defender && defender !== player && defender.kind && gs.flags?.creatureTruce) {
    gs.flags.creatureTruce = false;
    devLog.info('[CombatSystem] 玩家主动攻击生物 → 解除生物停战');
  }

  // ── 0.5 连携技汲取（SKL-L-005）：余默下一次攻击元素改写 ──
  // yumoNextElementOverride 由 LinkSkillSystem.onElementDamage 写入，这里消费（一次性）
  let effectiveElement = element;
  if (gs && !realDamage && attackerRoleId === 'yumo' && gs.team?.yumoNextElementOverride) {
    effectiveElement = gs.team.yumoNextElementOverride;
    delete gs.team.yumoNextElementOverride;
    EventBus.emit(GE.TOAST_SHOW, { text: `💧 汲取：余默本次攻击转为 ${effectiveElement} 元素`, duration: 1500 });
    devLog.info('[CombatSystem] 汲取：余默攻击元素 →', effectiveElement);
  }

  // ── 1. 元素免疫 ──
  if (!realDamage && elementImmuneCheck(defender, effectiveElement)) {
    EventBus.emit(GE.ELEMENT_IMMUNE_HIT, { element: effectiveElement, target: defender });
    EventBus.emit(GE.TOAST_SHOW, { text: `🛡️ ${defender.name || defender.kind || '单位'} 免疫 ${effectiveElement} 伤害`, duration: 1500 });
    devLog.info('[CombatSystem] element immune! target=', defender.kind || defender.name, 'element=', effectiveElement);
    return { rawDamage: 0, finalDamage: 0, dodged: false, immune: true, isCrit: false, finalElement: effectiveElement };
  }

  // ── 2. 基础伤害 ──
  const effAtk = atk ?? (player ? player.atk : 0);
  const dmgMul = skill ? skill.damageMultiplier : 1;
  let dmgElement = effectiveElement || (skill ? skill.element : 'physical');

  let rawDamage = effAtk * dmgMul;

  // ── 2.1 §15 / ITM-CON-003：【暴躁】攻击力 +25%，持续 1 天，不可叠加 ──
  // 加成在伤害结算时统一乘算（buff 本体挂在 gs.activeBuffs，由 DaySystem 每日衰减移除），
  // 不永久修改 gs.player.atk。
  if (gs && player && Array.isArray(gs.activeBuffs) && gs.activeBuffs.some(b => b.id === 'grumpy')) {
    rawDamage *= 1.25;
  }

  // ── 2.2 众愿（SKL-A-007）：本日内我方火元素伤害 +20%，其余元素及物理 -10% ──
  // gs.team.allWishesActive 由 SkillSystem 在技能结算前置位，DaySystem 跨天清除
  if (gs && !realDamage && gs.team?.allWishesActive) {
    rawDamage *= (dmgElement === 'fire') ? 1.2 : 0.9;
  }

  // ── 2.3 春光好（魔导书）：我方单位造成的草元素伤害 +（2% × 水稻田块数量）──
  // 只作用于"我方打出去"的伤害（defender 不是玩家本人），真实伤害不受影响。
  // 倍率可为小数，最终伤害在下面统一 Math.floor。
  if (gs && !realDamage && dmgElement === 'grass' && defender !== player) {
    rawDamage *= FieldEffects.grassElementMultiplier(gs);
  }

  // ── 2.4 幽怜草【彩虹般的未来】：我方的水/草/冰/风元素伤害加成（多块取最高）──
  if (gs && !realDamage && defender !== player) {
    const rainbow = AllyBonusSystem.ghostRainbowBonus(gs, dmgElement, { unit: player });
    if (rainbow > 0) rawDamage *= (1 + rainbow);
  }

  // ── 2.5 天赋 onDamageDeal 接入 ──
  // 无所畏惧 / 何以为我 / 风息 —— 影响 rawDamage 和暴击率
  let talentOpts = null;
  let talentFlatBonus = 0;
  let talentPhysicalMul = 1;
  let talentElementMul = 1;
  let talentWindFlatBonus = 0;
  let talentCritRateBonus = 0;
  let talentCritElementOverride = null;

  if (gs && !realDamage) {
    talentOpts = TalentSystem.onDamageDeal(gs, {
      attackerRoleId: attackerRoleId,
      element: dmgElement,
      defender,
    });
    talentFlatBonus = talentOpts.flatBonus || 0;
    talentPhysicalMul = talentOpts.physicalMul || 1;
    talentElementMul = talentOpts.elementMul || 1;
    talentWindFlatBonus = talentOpts.windFlatBonus || 0;
    talentCritRateBonus = talentOpts.critRateBonusForAttacker || 0;
    talentCritElementOverride = talentOpts.elementOverrideOnCrit || null;

    // 应用何以为我乘算 + 风息 flat bonus + 无所畏惧 flat
    if (dmgElement === 'physical') {
      rawDamage *= talentPhysicalMul;
    } else {
      rawDamage *= talentElementMul;
    }
    if (dmgElement === 'wind') {
      rawDamage += talentWindFlatBonus;
    }
    rawDamage += talentFlatBonus;
  }

  // ── 3. 虚弱（攻击者侧）── §15：同名效果取最高，不叠乘
  // 虚弱属于「造成伤害」的一方：谁出手就读谁身上的 weakened（我方角色或生物攻击者）
  const attackerUnit = attacker || player;
  const attackerBuffs = buffListFor(gs, attackerUnit);
  let weakenedStrength = 0;
  for (const b of attackerBuffs) {
    if (b.id !== 'weakened') continue;
    const def = getBuff('weakened');
    const strength = b.params?.strength ?? def?.strength ?? 0.30;
    if (strength > weakenedStrength) weakenedStrength = strength;
  }
  if (weakenedStrength > 0) rawDamage *= (1 - weakenedStrength);

  // ── 4. 暴击判定（普通伤害与真实伤害都吃暴击；沿用现有 5% 基础概率） ──
  let isCrit = false;
  let critRateBonus = talentCritRateBonus;
  if (gs && realDamage) {
    // 真实伤害不走天赋伤害加成，但暴击率/暴击触发仍按现有天赋口径读取
    const critOpts = TalentSystem.onDamageDeal(gs, {
      attackerRoleId,
      element: dmgElement,
      defender,
    });
    critRateBonus = critOpts.critRateBonusForAttacker || 0;
  }
  {
    let critRate = BASE_CRIT_RATE + critRateBonus;

    // 屏息瞄准（SKL-A-010）：陆悠悠下一次攻击暴击率 +100%（一次性消费）
    if (gs && attackerRoleId === 'luyouyou' && gs.team?.luyouyouNextCritBonus) {
      critRate += gs.team.luyouyouNextCritBonus;
      gs.team.luyouyouNextCritBonus = 0;
      devLog.info('[CombatSystem] 屏息瞄准消耗 → 本次暴击率 =', (critRate * 100).toFixed(1) + '%');
    }

    // 比翼（§12.9）：陆悠悠暴击后，其余我方角色下一次攻击暴击率 +100 百分点（加算；陆悠悠本人不享受）
    if (gs && attackerRoleId !== 'luyouyou') {
      const twin = TalentSystem.consumeTwinBuffIfAny(gs, attackerRoleId);
      if (twin.consumed) {
        critRate += twin.add;
        devLog.info('[CombatSystem] 比翼 buff 消耗，本次暴击率 =', (critRate * 100).toFixed(1) + '%');
      }
    }

    if (Math.random() < critRate) {
      isCrit = true;
      rawDamage *= CRIT_MULTIPLIER;
      devLog.info('[CombatSystem] CRIT! rate=', (critRate * 100).toFixed(1) + '%');
      // 风息：暴击时本次技能伤害类型改为风元素（真实伤害保持真实伤害，不改属性）
      if (talentCritElementOverride && !realDamage) {
        dmgElement = talentCritElementOverride;
        devLog.info('[CombatSystem] 风息暴击 → 伤害类型改为', dmgElement);
      }
      // 比翼：陆悠悠暴击 fire TalentSystem.onCrit
      if (gs && attackerRoleId === 'luyouyou') {
        TalentSystem.onCrit(gs, { attackerRoleId });
      }
    }
  }

  // ── 4.5 统一乘区：元素加成 / 抗性 / 护盾 / 伤害加成 / 最终伤害加成 / 易伤 / 减伤 ──
  // 元素条·反应预判（2026-12-30 裁定：每段独立判定、立即生效）：
  // 在伤害结算前，基于当前爆发状态判定本段是否触发反应；触发则立即扣量清零，本段 +50%。
  const reactionTriggered = !realDamage && defender
    ? ElementBarSystem.previewReaction(defender, dmgElement) : false;

  const defenderBuffs = buffListFor(gs, defender);
  // 元素条·侵蚀减抗（潮涌爆发期间）：作为 add 注入抗性修正
  const erosionMods = ElementBarSystem.erosionResistMods(gs, defender);
  if (erosionMods) {
    for (const [el, add] of Object.entries(erosionMods)) {
      defenderBuffs.push({ id: 'erosion_resist', params: { resistanceMod: { element: el, add } } });
    }
  }
  const rawFinal = DamagePipeline.resolveDamage({
    amount: rawDamage,
    element: dmgElement,
    realDamage,
    attacker: attackerUnit,
    defender,
    attackerBuffs,
    defenderBuffs,
    critMultiplier: 1, // rawDamage 已含暴击倍率
    vulnerableMultiplier: vulnerableMultiplier(defender, defenderBuffs),
  });
  let finalDamage = rawFinal.finalDamage;

  // 【冻结】：火/雷元素技能命中时 +50%，随后清除寒冷/冻结
  if (!realDamage && (dmgElement === 'fire' || dmgElement === 'thunder')) {
    const frozenBonus = consumeFrozenOnHit(defender);
    if (frozenBonus > 0) finalDamage = Math.floor(finalDamage * (1 + frozenBonus));
  }

  // 元素条·反应 +50%（本段已在上面预判触发）
  if (reactionTriggered) {
    finalDamage = Math.floor(finalDamage * 1.5);
    devLog.info('[ElementBar] 反应 +50% →', finalDamage);
  }

  // ── 5. 真实伤害：无视抗性 / 减伤 / 闪避 / 护盾，但吃伤害加成、真实伤害加成、最终加成、易伤、暴击 ──
  if (realDamage) {
    const applied = applyDamage(defender, finalDamage, { isReal: true, element: dmgElement });
    return {
      rawDamage,
      finalDamage,
      dodged: false,
      immune: false,
      isCrit,
      finalElement: dmgElement,
      absorbed: applied.absorbed,
      hpDamage: applied.hpDamage,
      damaged: applied.damaged,
    };
  }

  // ── 6. 闪避（多个来源乘算） ──
  let totalDodgeRate = 1; // 乘算初始 1（100% 不闪避）
  let hasDodgeSource = false;

  // 来源 A：defender 直接字段（蹁跹 +32% 设置到 player.dodgeRate）
  if (defender && typeof defender.dodgeRate === 'number' && defender.dodgeRate > 0) {
    totalDodgeRate *= (1 - defender.dodgeRate);
    hasDodgeSource = true;
  }
  // 来源 B：defender 身上的 dodge_ 前缀 buff（玩家 buff 在 gs.activeBuffs）
  for (const b of defenderBuffs) {
    if (b.id && b.id.startsWith('dodge_')) {
      const s = b.params?.strength ?? 0;
      if (s > 0) { totalDodgeRate *= (1 - s); hasDodgeSource = true; }
    }
  }
  // 来源 C：opts.talentDodgeRates[]（预留）
  if (Array.isArray(opts.talentDodgeRates)) {
    for (const r of opts.talentDodgeRates) {
      if (typeof r === 'number' && r > 0) { totalDodgeRate *= (1 - r); hasDodgeSource = true; }
    }
  }

  if (hasDodgeSource) {
    const finalDodgeRate = 1 - totalDodgeRate;
    if (Math.random() < finalDodgeRate) {
      devLog.info('[CombatSystem] DODGED! totalDodgeRate=', (finalDodgeRate * 100).toFixed(1) + '%');
      EventBus.emit(GE.DAMAGE_DODGED, { target: defender, attacker: player, skill });
      EventBus.emit(GE.TOAST_SHOW, { text: `💨 ${defender.name || defender.kind || '单位'} 闪避了攻击！`, duration: 1200 });
      // 蹁跹：闪避时主角 +12HP
      if (gs) TalentSystem.onDodge(gs);
      return { rawDamage, finalDamage: 0, dodged: true, immune: false, isCrit, finalElement: dmgElement, absorbed: 0, hpDamage: 0, damaged: false };
    }
  }

  // ── 7.5 涅槃 death immunity ──
  // 仅当受击者就是玩家本人时判定：玩家攻击生物时 player 是攻击方，
  // 若用「对生物的最终伤害 >= 玩家当前生命」判定，会在玩家低血量时
  // 误触发涅槃并吞掉本次攻击伤害（表现为攻击无效）。
  if (gs && player && defender === player && finalDamage >= player.hp) {
    // 攻击者是我方角色时（skill 里 player=gs.player），检查涅槃
    // 涅槃是属于夏阳的天赋 —— 如果 player.hp 是最终会被打到 0，夏阳在不在 activeGroup？
    // 按设计：涅槃是"角色受到致命伤害时"的天赋 —— 简化：player 就是主角余默，涅槃应该是在我方角色任意一个受到致命伤害时触发？
    // 再看文档 §12.8："夏阳 · 涅槃" → 角色受到致命伤害时 —— 意思是夏阳自己？还是主角？
    // 文档说"回复 50% 生命值且攻击力 +25%" —— 看起来是主角的 hp 和 atk（我们整个游戏共用 player.hp/atk）。
    // 所以检查：player hp 要被打到 0 时，activeGroup 里有没有夏阳且有涅槃天赋 → 触发
    // TalentSystem.onHPDeath(gs, { roleId: 'xiayang' }) 就是检查 activeGroup 里夏阳有没有涅槃
    const saved = TalentSystem.onHPDeath(gs, { roleId: 'xiayang' });
    if (saved) {
      // 不扣 hp、不扣金币、不扣行动力
      // 已经在 onHPDeath 里设置了 hp 和 atk
      EventBus.emit(GE.HP_CHANGE, { newValue: player.hp, reason: 'talent_reborn_saved' });
      EventBus.emit(GE.TOAST_SHOW, { text: `🔥 涅槃触发！致命伤害被免疫`, duration: 2000 });
      // emit DAMAGE_DEALT 但 finalDamage 改为 0（其实改了 hp，不扣血）
      EventBus.emit(GE.DAMAGE_DEALT, {
        targetRef: { type: 'player' }, damage: 0, element: dmgElement, isReal: false, rebornTriggered: true,
      });
      return { rawDamage, finalDamage: 0, dodged: false, immune: false, isCrit, finalElement: dmgElement, absorbed: 0, hpDamage: 0, damaged: false };
    }
  }

  // ── 8. 应用伤害（先扣护盾，再落血） ──
  const applied = applyDamage(defender, finalDamage, { isReal: false, element: dmgElement });

  // ── 9. 天赋 recordElementDamage ──
  if (gs && dmgElement && dmgElement !== 'physical') {
    TalentSystem.recordElementDamage(gs, dmgElement);
    // LinkSkill 解耦：emit ELEMENT_DAMAGE_APPLIED —— 由 LinkSkillSystem 订阅处理风起/汲取
    EventBus.emit(GE.ELEMENT_DAMAGE_APPLIED, {
      gs,
      element: dmgElement,
      byRoleId: attackerRoleId,
      target: defender,
    });
  }

  // ── 9.5 元素条附着（2026-12-30）──
  // 技能伤害命中 → 按攻击表附着对应元素量；物理/真实不附着。
  // skill.libCode 由 SkillSystem 传入（opts.skill.libCode），缺省则不附着。
  if (gs && defender && !realDamage && dmgElement && dmgElement !== 'physical') {
    const attackCode = opts.skill?.libCode || opts.attackCode;
    if (attackCode) {
      ElementBarSystem.applyAttachment(gs, defender, dmgElement, undefined, { attackCode });
    }
  }

  // ── 10. 生命归 0 惩罚（§5.4，如果最终还是打到 0） ──
  if (defender === player && player.hp <= 0 && !opts._skipDeathPenalty) {
    applyDeathPenalty(gs, player);
  }

  return {
    rawDamage,
    finalDamage,
    dodged: false,
    immune: false,
    isCrit,
    finalElement: dmgElement,
    absorbed: applied.absorbed,
    hpDamage: applied.hpDamage,
    damaged: applied.damaged,
  };
}

/**
 * §5.4 生命归 0 惩罚：
 *   - 行动力变为 0（已为负数的不变）
 *   - 生命回到 1
 *   - 扣除 10% 金币（扣除额限制在 0~1000）
 *   - 所有生物停止主动攻击，直到玩家下次主动攻击任意生物
 */
export function applyDeathPenalty(gs, player) {
  if (!player) return;
  if (player.hp <= 0) {
    player.hp = 1;
    EventBus.emit(GE.HP_CHANGE, { newValue: 1, reason: 'death_penalty' });
  }
  // §5.4：行动力变为 0；已为负数的不变
  if (player.stamina > 0) {
    player.stamina = 0;
    EventBus.emit(GE.STAMINA_CHANGE, { newValue: 0, reason: 'death_penalty' });
  }
  // 金币允许为负：负金币时 10% 只会更负，按 0 处理（不额外扣）
  const state = gs || { player };
  const goldLoss = Math.max(0, Math.min(1000, Math.floor(getGold(state) * 0.1)));
  if (goldLoss > 0) {
    addGold(state, -goldLoss, 'death_penalty');
  }
  if (gs) {
    gs.flags = gs.flags || {};
    gs.flags.creatureTruce = true;
  }
  EventBus.emit(GE.TOAST_SHOW, { text: `💀 生命归 0！生命回 1，扣 🪙 ${goldLoss}，生物停战`, duration: 2500 });
  devLog.info('[CombatSystem] death penalty applied: gold -', goldLoss, ', creatureTruce = true');
}

/**
 * 对玩家施加真实伤害（粘液、容量超载等不走常规伤害结算的来源）。
 * 生命归 0 时：先检查夏阳【涅槃】天赋（与常规伤害同路径），未获救则走 §5.4 惩罚。
 */
export function applyTrueDamageToPlayer(gs, player, amount, extra = {}) {
  if (!player || amount <= 0) return;
  amount = Math.floor(amount);
  player.hp -= amount;
  if (player.hp < 0) player.hp = 0;
  EventBus.emit(GE.HP_CHANGE, { newValue: player.hp, delta: -amount, ...extra });
  EventBus.emit(GE.DAMAGE_TAKEN, { target: 'player', damage: amount, isReal: true, ...extra });
  devLog.info('[CombatSystem] player takes true damage', amount, 'hp now', player.hp);

  if (player.hp <= 0) {
    const saved = gs ? TalentSystem.onHPDeath(gs, { roleId: 'xiayang' }) : false;
    if (saved) {
      EventBus.emit(GE.HP_CHANGE, { newValue: player.hp, reason: 'talent_reborn_saved' });
      EventBus.emit(GE.TOAST_SHOW, { text: '🔥 涅槃触发！致命伤害被免疫', duration: 2000 });
    } else {
      applyDeathPenalty(gs, player);
    }
  }
}

function applyDamage(defender, finalDamage, opts = {}) {
  if (!defender) return { absorbed: 0, hpDamage: 0, damaged: false };

  // 伤害乘区结算完毕 → 先扣护盾（真实伤害 / 流失生命值无视护盾且不消耗）
  const shield = (opts.isReal || opts.bypassShield)
    ? { absorbed: 0, hpDamage: Math.max(0, finalDamage), fullyAbsorbed: false }
    : ShieldSystem.absorbDamage(defender, finalDamage, { isReal: !!opts.isReal });
  ShieldSystem.syncShieldField(defender);

  if (shield.absorbed > 0) {
    EventBus.emit(GE.SHIELD_ABSORB, {
      target: defender,
      absorbed: shield.absorbed,
      element: opts.element,
      remainingShield: ShieldSystem.getShieldTotal(defender),
    });
    devLog.info('[CombatSystem] shield absorbed', shield.absorbed, '→ hp damage', shield.hpDamage);
  }

  const hpDamage = shield.hpDamage;
  if (hpDamage <= 0) {
    // 完全被护盾挡下：只视为「受到攻击」，不视为「受到伤害」
    EventBus.emit(GE.ATTACK_HIT, { target: defender, element: opts.element, absorbed: shield.absorbed });
    return { absorbed: shield.absorbed, hpDamage: 0, damaged: false };
  }

  defender.hp -= hpDamage;
  if (defender.hp < 0) defender.hp = 0;

  EventBus.emit(GE.DAMAGE_DEALT, {
    targetRef: defender.id ? { type: 'creature', creatureId: defender.id } : { type: 'player' },
    damage: hpDamage,
    absorbed: shield.absorbed,
    element: opts.element,
    isReal: !!opts.isReal,
  });

  if (defender.kind) {
    devLog.info('[CombatSystem] creature', defender.kind, 'hp -', hpDamage, '→', defender.hp, '/', defender.maxHp);
  }
  return { absorbed: shield.absorbed, hpDamage, damaged: true };
}

/**
 * 对生物施加一次元素伤害 —— 设施 / 地块等「非技能、非角色」来源使用。
 * 例：卷心菜田块【每一日开始时】投掷 20 点草元素伤害。
 *
 * 与角色技能伤害的区别（有意为之）：
 *   · 不参与暴击 / 闪避 / 角色天赋 onDamageDeal —— 这些属于角色出手，地块投掷没有角色归属；
 *   · 仍走元素免疫判定，并享受「我方单位」通用的元素伤害加成（如魔导书【春光好】）；
 *   · 受击方【易伤】照常生效（受击方属性，与攻击者无关）；同名取最高，最后统一 floor；
 *   · 最终伤害向下取整，再交给 applyDamage 落血并广播 DAMAGE_DEALT。
 * 击杀处理不在这里做：调用方（如每日结算）负责把 hp 归 0 的目标交给 PendingDeathQueue flush。
 *
 * @param {object} gs
 * @param {object} target 生物实例
 * @param {number} amount 基础伤害（未加成）
 * @param {string} [element] 元素，缺省物理
 * @param {object} [extra] 附加到 DAMAGE_DEALT / 免疫事件上的信息（如 { source }）
 * @returns {{finalDamage:number, finalElement:string, immune:boolean}|null}
 */
export function applyElementalDamageToCreature(gs, target, amount, element = 'physical', extra = {}) {
  if (!gs || !target || typeof target !== 'object') return null;
  if (typeof target.hp === 'number' && target.hp <= 0) return null;

  let dmg = Math.max(0, Math.floor(Number(amount) || 0));
  if (extra.attackerElementBonus) dmg = Math.floor(dmg * (1 + (Number(extra.attackerElementBonus) || 0)));
  const rainbow = AllyBonusSystem.ghostRainbowBonus(gs, element,
    extra.sourceRef !== undefined && extra.sourceRef !== null ? { ref: extra.sourceRef } : null);
  if (rainbow > 0) dmg = Math.floor(dmg * (1 + rainbow));
  if (dmg <= 0) return null;

  // 【冻结】：受到火/雷元素伤害时本次伤害 +50%，随后清除寒冷/冻结
  let frozenBonus = 0;
  if (element === 'fire' || element === 'thunder') frozenBonus = consumeFrozenOnHit(target);
  if (frozenBonus > 0) dmg = Math.floor(dmg * (1 + frozenBonus));

  // 元素免疫：与技能走同一条判定
  if (elementImmuneCheck(target, element)) {
    EventBus.emit(GE.ELEMENT_IMMUNE_HIT, { element, target });
    EventBus.emit(GE.TOAST_SHOW, { text: `🛡️ ${target.name || target.kind || '单位'} 免疫 ${element} 伤害`, duration: 1500 });
    devLog.info('[CombatSystem] facility elemental damage immune:', target.kind || target.name, element);
    return { finalDamage: 0, finalElement: element, immune: true };
  }

  // 魔导书【春光好】：我方单位造成的草元素伤害 +（2% × 水稻田块数量）
  if (element === 'grass') dmg = Math.floor(dmg * FieldEffects.grassElementMultiplier(gs));

  // 统一乘区：抗性 / 伤害加成 / 最终伤害加成 / 易伤 / 减伤（设施伤害没有角色归属，不读攻击方加成 / 暴击 / 闪避）
  // 元素条·反应预判（每段独立、立即生效）
  const reactionTriggered = !extra.realDamage
    ? ElementBarSystem.previewReaction(target, element) : false;

  const defenderBuffs = buffListFor(gs, target);
  // 元素条·侵蚀减抗（潮涌爆发期间）
  const erosionMods = ElementBarSystem.erosionResistMods(gs, target);
  if (erosionMods) {
    for (const [el, add] of Object.entries(erosionMods)) {
      defenderBuffs.push({ id: 'erosion_resist', params: { resistanceMod: { element: el, add } } });
    }
  }
  const resolved = DamagePipeline.resolveDamage({
    amount: dmg,
    element,
    realDamage: !!extra.realDamage,
    defender: target,
    defenderBuffs,
    vulnerableMultiplier: vulnerableMultiplier(target, defenderBuffs),
  });

  let finalDamage = resolved.finalDamage;
  // 元素条·反应 +50%（本段已预判触发）
  if (reactionTriggered) finalDamage = Math.floor(finalDamage * 1.5);

  const applied = applyDamage(target, finalDamage, { element, isReal: !!extra.realDamage, ...extra });

  // 元素条附着（2026-12-30）：设施/投射物命中 → 按攻击表附着
  // extra.attackCode 由 ProjectileSystem / MineSystem 传入（ATK-F-*）；物理/真实不附着。
  if (gs && target && !extra.realDamage && element && element !== 'physical' && extra.attackCode) {
    ElementBarSystem.applyAttachment(gs, target, element, undefined, { attackCode: extra.attackCode });
  }

  return {
    finalDamage,
    finalElement: element,
    immune: false,
    absorbed: applied.absorbed,
    hpDamage: applied.hpDamage,
    damaged: applied.damaged,
  };
}

/**
 * 应用 / 刷新 buff。
 * @param {object} opts
 * @param {string} opts.buffId
 * @param {object} opts.target 单位（生物实例，或 gs.player）
 * @param {object} [opts.gs] 目标为玩家时必须传，用于定位 gs.activeBuffs
 * @param {number} [opts.duration] 回合数（remainingTurns）
 * @param {number} [opts.days]     天数（remainingDays）
 * @param {number} [opts.seconds]  实时秒数（remainingSeconds）
 * @param {object} [opts.params]
 * @param {string} [opts.auraId] 结界来源标记；离开结界时按该标记统一移除
 */
export function applyBuff({ buffId, target, gs, duration, days, seconds, params = {}, creatureId, player, auraId }) {
  const def = getBuff(buffId);
  if (!def) {
    devLog.warn('[CombatSystem.applyBuff] unknown buff id:', buffId);
    return null;
  }

  let targetBuffs = null;
  if (target && typeof target === 'object' && Array.isArray(target.activeBuffs)) {
    targetBuffs = target.activeBuffs;
  } else if (gs && target && target === gs.player) {
    if (!Array.isArray(gs.activeBuffs)) gs.activeBuffs = [];
    targetBuffs = gs.activeBuffs;
  } else if (player) {
    devLog.warn('[CombatSystem.applyBuff] player target 请传 gs 或 creature；当前调用路径跳过');
    return null;
  }
  if (!targetBuffs) return null;

  // 三时间轴各自独立；缺省时回落到 buff 定义的 duration
  const provided = {};
  if (duration != null) provided.remainingTurns = Math.min(INFINITE_DURATION, duration);
  if (days != null) provided.remainingDays = Math.min(INFINITE_DURATION, days);
  if (seconds != null) provided.remainingSeconds = Math.min(INFINITE_DURATION, seconds);
  if (Object.keys(provided).length === 0) {
    if (def.duration != null) provided.remainingTurns = Math.min(INFINITE_DURATION, def.duration);
    else provided.remainingTurns = 1;
  }

  const existing = targetBuffs.find(b => b.id === buffId);
  if (existing) {
    // 【燃烧】层数 = 持续回合：再次施加时叠加持续时间，而不是取较长者
    if (buffId === 'burn') {
      const addTurns = provided.remainingTurns || 0;
      existing.remainingTurns = Math.min(INFINITE_DURATION, (existing.remainingTurns || 0) + addTurns);
      existing.params = { ...(existing.params || {}), ...params, layers: existing.remainingTurns };
      EventBus.emit(GE.BUFF_APPLIED, { buffId, target, refreshed: true });
      return existing;
    }
    // 同名效果：强度取最高；各时间轴独立取较长者（同方式同时长可简化为刷新）
    for (const [key, value] of Object.entries(provided)) {
      existing[key] = Math.max(existing[key] || 0, value);
    }
    const oldStrength = existing.params?.strength;
    existing.params = { ...(existing.params || {}), ...params };
    if (typeof oldStrength === 'number' && typeof params?.strength === 'number') {
      existing.params.strength = Math.max(oldStrength, params.strength);
    }
    if (auraId && !existing.auraId) existing.auraId = auraId;
    EventBus.emit(GE.BUFF_APPLIED, { buffId, target, refreshed: true });
    devLog.info('[CombatSystem.applyBuff] buff refreshed', buffId);
    return existing;
  }

  const instance = {
    id: buffId,
    creatureId: creatureId || (target && target.id) || undefined,
    params: buffId === 'burn'
      ? { ...params, layers: params?.layers ?? (provided.remainingTurns || 0) }
      : params,
    ...provided,
  };
  if (auraId) instance.auraId = auraId;
  targetBuffs.push(instance);
  EventBus.emit(GE.BUFF_APPLIED, { buffId, target, refreshed: false, duration: provided.remainingTurns, params });
  devLog.info('[CombatSystem.applyBuff] applied', buffId, 'timelines=', Object.keys(provided).join(','));
  return instance;
}

/** 施加【寒冷】：每层独立计时；达到 2 层时同步【冻结】 */
export function applyCold(target, gs, turns = 2) {
  if (!target || !Array.isArray(target.activeBuffs)) return null;
  if ((target.activeBuffs || []).some((b) => b.id === 'immune_cold')) return null;
  let cold = target.activeBuffs.find((b) => b.id === 'cold');
  if (!cold) {
    cold = { id: 'cold', params: { layers: [turns] }, remainingTurns: turns };
    target.activeBuffs.push(cold);
  } else {
    if (!Array.isArray(cold.params?.layers)) cold.params = { layers: [] };
    cold.params.layers.push(turns);
    cold.remainingTurns = Math.max(cold.remainingTurns || 0, turns);
  }
  syncFreeze(target, gs);
  return cold;
}

/** 依据【寒冷】层数同步【冻结】（层数归零时解除并给免疫寒冷） */
export function syncFreeze(target, gs = null) {
  if (!target || !Array.isArray(target.activeBuffs)) return;
  const cold = target.activeBuffs.find((b) => b.id === 'cold');
  const layers = Array.isArray(cold?.params?.layers) ? cold.params.layers.filter((t) => t > 0) : [];
  if (cold) cold.params.layers = layers;
  const freezeIdx = target.activeBuffs.findIndex((b) => b.id === 'freeze');
  if (layers.length >= 2) {
    if (freezeIdx < 0) {
      target.activeBuffs.push({ id: 'freeze', params: {}, remainingTurns: 99 });
      EventBus.emit(GE.BUFF_APPLIED, { buffId: 'freeze', target, refreshed: false });
    }
  } else if (freezeIdx >= 0) {
    target.activeBuffs.splice(freezeIdx, 1);
    EventBus.emit(GE.BUFF_REMOVED, { buffId: 'freeze', target, expired: false });
    // 任何方式解除冻结 → 获得 2 回合免疫寒冷
    const hasImmune = target.activeBuffs.some((b) => b.id === 'immune_cold');
    if (!hasImmune) applyBuff({ buffId: 'immune_cold', target, duration: 2 });
  }
  if (cold && layers.length === 0) {
    const i = target.activeBuffs.indexOf(cold);
    if (i >= 0) target.activeBuffs.splice(i, 1);
  }
}

/** 火/雷命中冻结目标时：本次伤害 +50%，并清除寒冷/冻结 → 获得免疫寒冷 */
export function consumeFrozenOnHit(target) {
  if (!target || !Array.isArray(target.activeBuffs)) return 0;
  const frozen = target.activeBuffs.some((b) => b.id === 'freeze');
  if (!frozen) return 0;
  target.activeBuffs = target.activeBuffs.filter((b) => b.id !== 'cold' && b.id !== 'freeze');
  if (!target.activeBuffs.some((b) => b.id === 'immune_cold')) {
    applyBuff({ buffId: 'immune_cold', target, duration: 2 });
  }
  return 0.5;
}

export function removeBuff(target, buffId) {
  if (!target || !Array.isArray(target.activeBuffs)) return;
  const idx = target.activeBuffs.findIndex(b => b.id === buffId);
  if (idx >= 0) {
    target.activeBuffs.splice(idx, 1);
    EventBus.emit(GE.BUFF_REMOVED, { buffId, target });
  }
}

/**
 * 按指定时间轴推进 buff；到期后整体移除（所有存在的时间轴都归零才移除）。
 * @param {Array} list buff 实例数组
 * @param {'remainingTurns'|'remainingDays'|'remainingSeconds'} timeline
 * @param {number} amount
 * @param {object} [owner] 归属单位（用于移除事件）
 */
export function tickBuffTimeline(list, timeline, amount = 1, owner = null) {
  if (!Array.isArray(list)) return [];
  const removed = [];
  for (const b of [...list]) {
    if (!b || typeof b[timeline] !== 'number') continue;
    // 【寒冷】各层独立计时，统一在 tickBuffsOnTarget 中处理
    if (b.id === 'cold' && timeline === 'remainingTurns') continue;
    // 99 等同于无限，不参与倒计时
    if (b[timeline] >= INFINITE_DURATION) continue;
    b[timeline] -= amount;
    if (isBuffExpired(b)) {
      const idx = list.indexOf(b);
      if (idx >= 0) list.splice(idx, 1);
      removed.push(b);
      EventBus.emit(GE.BUFF_REMOVED, { buffId: b.id, target: owner, expired: true });
    }
  }
  return removed;
}

export function tickBuffsOnTarget(target, opts = {}) {
  if (!target || !Array.isArray(target.activeBuffs)) return [];
  const timeline = opts.timeline || 'remainingTurns';
  const removed = [];
  const burnDef = getBuff('burn');
  // 【寒冷】逐层倒计时（各层独立）
  if (timeline === 'remainingTurns') {
    const cold = target.activeBuffs.find((b) => b.id === 'cold');
    if (cold && Array.isArray(cold.params?.layers)) {
      cold.params.layers = cold.params.layers.map((t) => t - 1).filter((t) => t > 0);
      cold.remainingTurns = Math.max(0, ...cold.params.layers);
      if (cold.params.layers.length === 0) {
        const i = target.activeBuffs.indexOf(cold);
        if (i >= 0) target.activeBuffs.splice(i, 1);
        removed.push(cold);
      }
      syncFreeze(target);
    }
  }
  for (const b of [...target.activeBuffs]) {
    if (timeline === 'remainingTurns' && b.id === 'burn' && burnDef) {
      const loss = Math.max(1, Math.floor((target.maxHp || target.hp) * 0.03));
      target.hp -= loss;
      if (target.hp < 0) target.hp = 0;
      EventBus.emit(GE.DAMAGE_TAKEN, {
        target: target.id ? { type: 'creature', creatureId: target.id } : { type: 'player' },
        damage: loss, element: 'fire', isBurn: true,
      });
      devLog.info('[CombatSystem.tickBuffs] burn drain', target.kind || target.name, '-', loss, 'hp→', target.hp);
    }
  }
  removed.push(...tickBuffTimeline(target.activeBuffs, timeline, 1, target));
  // 【燃烧】层数 = 剩余回合，随回合推进同步（层数只影响持续时间）
  if (timeline === 'remainingTurns') {
    const burn = target.activeBuffs.find((b) => b.id === 'burn');
    if (burn) burn.params = { ...(burn.params || {}), layers: Math.max(0, Number(burn.remainingTurns) || 0) };
  }
  return removed;
}

/** 每日推进：只动 remainingDays，不碰回合/实时时间轴 */
export function tickBuffsByDays(list, owner = null) {
  return tickBuffTimeline(list, 'remainingDays', 1, owner);
}

/** 实时推进：只动 remainingSeconds */
export function tickBuffsBySeconds(list, seconds, owner = null) {
  return tickBuffTimeline(list, 'remainingSeconds', seconds, owner);
}

/** 移除某结界来源留下的全部 buff（离开结界 / 结界消失） */
export function removeAuraBuffs(list, auraId) {
  if (!Array.isArray(list) || !auraId) return [];
  const removed = [];
  for (const b of [...list]) {
    if (!b || b.auraId !== auraId) continue;
    const idx = list.indexOf(b);
    if (idx >= 0) list.splice(idx, 1);
    removed.push(b);
    EventBus.emit(GE.BUFF_REMOVED, { buffId: b.id, auraId, expired: false });
  }
  return removed;
}

export const CombatSystem = {
  elementImmuneCheck,
  vulnerableMultiplier,
  buffListFor,
  calculateDamage,
  applyDeathPenalty,
  applyTrueDamageToPlayer,
  applyElementalDamageToCreature,
  applyBuff,
  applyCold,
  syncFreeze,
  consumeFrozenOnHit,
  removeBuff,
  tickBuffsOnTarget,
  tickBuffTimeline,
  tickBuffsByDays,
  tickBuffsBySeconds,
  removeAuraBuffs,
};
