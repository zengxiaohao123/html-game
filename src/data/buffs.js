// src/data/buffs.js
// Phase 3 —— 扩展到完整 6 种 debuff/buff
// 设计文档 §14

/**
 * 每 buff 对象通用形状：
 * { id, name, emoji, type: 'debuff'|'buff', target, description,
 *   strength,       // 虚弱/易伤的百分比值（0.25 = 25%）
 *   duration,       // 默认持续时间（回合计数/天数，不同 buff 计量不同）
 *   phase2AImplemented,
 *   phase3Implemented: true  // Phase 3 生效
 * }
 *
 * activeBuffs[] 实例形状：
 *   { id, targetRef, remainingTurns/remainingDays, params }
 *     targetRef  —— 'player' / { type: 'creature', creatureId } / { type: 'tile', tileIdx }
 */

export const BUFFS = {
  exhausted: {
    id: 'exhausted',
    name: '心力交瘁',
    emoji: '💫',
    type: 'debuff',
    target: 'player',
    description: '行动力 <0 时获得，持续 1 天；\n睡觉固定回复上限一半且所有睡觉增益失效。',
    duration: 1,
    phase2AImplemented: true,
    phase3Implemented: true,
  },

  slime: {
    id: 'slime',
    name: '粘液',
    emoji: '🟢',
    type: 'debuff',
    target: 'player',
    description: '玩家进入该格时生命 -5、行动力 -1，然后移除。',
    duration: 1,
    oneShot: true,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  burn: {
    id: 'burn',
    name: '燃烧',
    emoji: '🔥',
    type: 'debuff',
    target: 'creature',
    description: '每回合结束时，流失3%生命值（可致死），燃烧层数-1。层数只影响持续时间，可叠加，不影响效果强弱。',
    duration: 3,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  cold: {
    id: 'cold',
    name: '寒冷',
    emoji: '❄️',
    type: 'debuff',
    target: 'creature',
    description: '叠加至两层及以上时，该单位获得【冻结】。可叠加，各层持续时间独立计算。',
    duration: 2,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  freeze: {
    id: 'freeze',
    name: '冻结',
    emoji: '🧊',
    type: 'debuff',
    target: 'creature',
    description: '无法行动。当【寒冷】层数降至0层时自动解除。受到火/雷元素伤害时使本次伤害+50%并立即清除所有【寒冷】【冻结】，并获得持续2回合的【免疫寒冷】。',
    duration: 99,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  immune_cold: {
    id: 'immune_cold',
    name: '免疫寒冷',
    emoji: '🛡️',
    type: 'buff',
    target: 'creature',
    description: '立即清除，且期间无法被施加【寒冷】或【冻结】。',
    duration: 2,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  mugwort_ward: {
    id: 'mugwort_ward',
    name: '悠长的守望',
    emoji: '🍃',
    type: 'buff',
    target: 'any',
    description: '受到的伤害减少25%，受治疗效率+50%。',
    duration: 99,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  violet_perfume: {
    id: 'violet_perfume',
    name: '紫罗兰香气',
    emoji: '💜',
    type: 'debuff',
    target: 'creature',
    description: '移速-50%，攻击力-30%，全元素抗性-30%。',
    duration: 99,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  help: {
    id: 'help',
    name: '助力',
    emoji: '🌻',
    type: 'buff',
    target: 'player',
    description: '地块上的我方角色攻击力+45%。同名效果取最高，持续时间独立。',
    duration: 1,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  alcohol_addiction: {
    id: 'alcohol_addiction',
    name: '酒精成瘾',
    emoji: '🍺',
    type: 'debuff',
    special: true,
    target: 'player',
    description: '特殊debuff。每一日开始时，所有物品的价值-8%，至多叠加7层，每次喝酒后重置。连续14天不喝酒或其他特殊途径消除。',
    duration: 99,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  peel_layers: {
    id: 'peel_layers',
    name: '逐层剥开',
    emoji: '🥬',
    type: 'debuff',
    target: 'creature',
    description: '草元素抗性-6/层（至多-30），其余元素抗性-2/层（至多-10），持续2天。',
    duration: 2,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  weakened: {
    id: 'weakened',
    name: '虚弱',
    emoji: '😵',
    type: 'debuff',
    target: 'creature',
    description: '造成的伤害减少对应百分比。\n同名效果取最高，持续时间独立。',
    strength: 0.30,
    duration: 5,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  vulnerable: {
    id: 'vulnerable',
    name: '易伤',
    emoji: '💔',
    type: 'debuff',
    target: 'creature',
    description: '受到的伤害增加对应百分比。\n同名效果取最高，持续时间独立。',
    strength: 0.30,
    duration: 3,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  grumpy: {
    id: 'grumpy',
    name: '暴躁',
    emoji: '😠',
    type: 'buff',
    target: 'player',
    description: '角色攻击力 +25%，持续 1 天，不可叠加。',
    duration: 1,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  charge: {
    id: 'charge',
    name: '蓄力',
    emoji: '⚡',
    type: 'buff',
    target: 'creature',
    description: '敌人专属状态，具体在敌人技能介绍中说明。',
    duration: 1,
    phase2AImplemented: false,
    phase3Implemented: true,
  },

  // 魔导书《土豆地雷》附带状态：词条字典已定义，此处登记为真实生效的 debuff
  stunned: {
    id: 'stunned',
    name: '晕眩',
    emoji: '🌀',
    type: 'debuff',
    target: 'creature',
    description: '该单位无法行动，持续对应回合数。',
    duration: 1,
    phase2AImplemented: false,
    phase3Implemented: true,
  },
};

export const ALL_BUFF_IDS = Object.keys(BUFFS);

export function getBuff(id) {
  return BUFFS[id] || null;
}

// ── 三时间轴（回合 / 天 / 实时秒）──────────────────────────────
// 一个 buff 实例可同时拥有多条时间轴，各自独立倒计时；
// 只有「所有存在的时间轴都归零」时才整体移除。
export const BUFF_TIMELINES = ['remainingTurns', 'remainingDays', 'remainingSeconds'];

/** 该实例实际拥有的时间轴 */
export function buffTimelineKeys(buff) {
  if (!buff) return [];
  return BUFF_TIMELINES.filter((k) => typeof buff[k] === 'number');
}

/** 是否整体到期（无任何时间轴的 buff 视为永久，不在声明式倒计时中到期） */
export function isBuffExpired(buff) {
  const keys = buffTimelineKeys(buff);
  if (keys.length === 0) return false;
  return keys.every((k) => buff[k] <= 0);
}

/** 同名效果取最高：返回该实例数组中某 buff 的强度最大值 */
export function maxStrengthOf(list, buffId) {
  let strength = 0;
  for (const b of (Array.isArray(list) ? list : [])) {
    if (!b || b.id !== buffId) continue;
    const def = getBuff(buffId);
    const s = b.params?.strength ?? def?.strength ?? 0;
    if (typeof s === 'number' && s > strength) strength = s;
  }
  return strength;
}
