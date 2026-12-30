// src/systems/ElementBarSystem.js
// ═══════════════════════════════════════════════════════════════════════════
// 元素条系统 —— 运行时运行时元素条 / 元素附着 / 爆发 / 反应（2026-12-30 基础框架）
//
// 【数据来源】全部机制数值读 ELEMENT_BAR_PARAMS（数据库「元素条参数」表），
//            攻击附着量读 ATTACKS（数据库「攻击附着」表）。数值未定项留 status=「待定」，
//            本系统用占位值跑通逻辑，用户给数后只改表不改代码。
//
// 【单位元素条形状】unit.elementBar = {
//   kind: null | 'fire' | 'water' | 'grass' | 'ice',   // 当前元素类型（水冰共条，分量分开记）
//   water: 0, ice: 0,                                  // 水冰分量（其他元素只存 amount）
//   amount: 0,                                         // 当前元素量（0~100）
//   noChangeTurns: 0,                                  // 无变化累计回合（≥7 清零）
//   solidify: 0,                                       // 固化层数
//   burst: null | { kind, sinceTurn },                 // 爆发态
//   wreath: 0, wreathFlags: {ignite,douse,empower}    // 花环层数与状态
// }
//
// 【挂接】ensureElementBar(gs, unit) 幂等创建；玩家挂在 gs.player.elementBar，
//         生物挂在 creature.elementBar。进日初基线（深拷贝自动带），跨日继承。
// ═══════════════════════════════════════════════════════════════════════════
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { devLog } from '../core/Logger.js';
import { Random } from '../core/Random.js';
import { ELEMENT_BAR_PARAMS, ATTACKS } from '../data/generated/library.js';
import { factionOf as baseFactionOf } from '../data/factions.js';
import { CombatSystem } from './CombatSystem.js';

const P = (key) => (ELEMENT_BAR_PARAMS[key] ? ELEMENT_BAR_PARAMS[key].value : undefined);
const KINDS = () => {
  const v = P('bar.kinds');
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return v.split('、').map(s => s.trim());
  return ['fire', 'water', 'grass', 'ice'];
};

/** 幂等确保单位有元素条对象 */
export function ensureElementBar(gs, unit) {
  if (!unit || typeof unit !== 'object') return null;
  if (!unit.elementBar) {
    unit.elementBar = {
      kind: null,
      amount: 0,
      water: 0,
      ice: 0,
      noChangeTurns: 0,
      solidify: 0,
      burst: null,
      wreath: 0,
      wreathFlags: { ignite: false, douse: false, empower: false },
    };
  }
  return unit.elementBar;
}

/** 取攻击某段的附着量（数据库驱动；缺省返回 0） */
function attackAttach(code, segIdx = 1) {
  const def = ATTACKS[code];
  if (!def) return { element: null, attach: 0 };
  const seg = def.segments.find(s => s.segment === segIdx) || def.segments[0];
  if (!seg) return { element: null, attach: 0 };
  return { element: seg.element, attach: seg.attach || 0 };
}

/**
 * 【核心】对目标附着一次元素量。
 * @param {object} gs
 * @param {object} target 受击单位（player 或 creature）
 * @param {string} element 附着元素
 * @param {number} amount 附着量（从攻击表读；0 = 无附着）
 * @param {object} [opts] { sourceAttack, segIdx, isDamageHit=true }
 */
export function applyAttachment(gs, target, element, amount, opts = {}) {
  if (!target || typeof target !== 'object') return null;

  // 攻击表驱动：若给了 attackCode，从 ATTACKS 查元素与附着量（优先于显式参数）
  if (opts.attackCode) {
    const seg = attackAttach(opts.attackCode, opts.segment || 1);
    element = seg.element || element;
    amount = seg.attach;
  }
  // 回退：显式 amount 优先；无 attackCode 且无 amount 时用默认附着量（占位）
  if (typeof amount !== 'number' || amount <= 0) {
    amount = opts.defaultAttach ?? 25;
  }

  if (!element || element === 'physical' || element === 'true') return null; // 物理/真实不附着
  if (!(amount > 0)) return null;

  // 免疫口径：bar.immuneElement = 不免疫附着（已定）
  const bar = ensureElementBar(gs, target);
  const max = P('bar.max') ?? 100;

  // ── 爆发期间：禁止类型转化（burst.noConvertDuring），元素量可增减 ──
  // 反应判定已移到伤害结算前 previewReaction（每段独立、立即生效），此处只做附着增减
  if (bar.burst) {
    adjustAmount(bar, element, amount, /* duringBurst = */ true);
    devLog.info('[ElementBar] 爆发期附着', element, amount, '→', target.kind || 'player');
    return bar;
  }

  // ── 空条：直接成条 ──
  if (!bar.kind) {
    bar.kind = mapToKind(element);
    adjustAmount(bar, element, amount, false);
    bar.noChangeTurns = 0;
    devLog.info('[ElementBar] 成条', bar.kind, bar.amount, '→', target.kind || 'player');
  } else {
    // ── 已有条：按元素规则增减 ──
    const before = bar.amount;
    adjustAmount(bar, element, amount, false);
    if (bar.amount !== before || element !== bar.kind) bar.noChangeTurns = 0;
    // 风附着 → 触发扩散
    if (element === 'wind') triggerSwirl(gs, target, bar);
    // 岩附着 → 1 层固化
    if (element === 'rock') bar.solidify = Math.min(1, (bar.solidify || 0) + 1);
  }

  // 达到上限 → 进爆发
  if (bar.amount >= max) enterBurst(gs, target, bar);
  return bar;
}

/** 把附着元素映射成条类型（水冰共条；雷/风/岩不成条） */
function mapToKind(element) {
  if (element === 'water' || element === 'ice') return element;
  if (['fire', 'grass'].includes(element)) return element;
  return null; // 雷/风/岩不单独成条
}

/** 增减元素量（含固化抵消、水冰分量分摊、克制方向判断） */
function adjustAmount(bar, element, amount, duringBurst) {
  // 爆发衰减专用标记：element='decay' 表示纯减少，不做克制判断
  let delta = amount;
  if (element !== 'decay') {
    // 克制方向：附着元素对当前条是"增加"还是"减少"
    delta = signedAmount(bar.kind, element, amount);
  }
  const isIncrease = delta > 0;

  // 固化抵消：只抵消"减少"；反应造成的 -100 也走这里（solidify.consumeOn 待定）
  if (!isIncrease && bar.solidify > 0) {
    bar.solidify -= 1; // 抵消本次减少
    bar.noChangeTurns = 0; // 固化抵消也算变化
    return;
  }

  // 水/冰条：分量分开记（bar.waterIceSplit：水冰附着直接加分量，其他元素按当前比例分摊）
  if (bar.kind === 'water' || bar.kind === 'ice') {
    if (element === 'water' || element === 'ice') {
      // 水/冰附着：直接加对应分量（总数值共用，区分分量）
      bar[element] = clamp0100(bar[element] + Math.abs(amount));
    } else {
      // 火/草/雷/风/岩：按当前水冰比例分摊（delta 已含正负方向；岩为 0 不变）
      const total = Math.max(1, bar.water + bar.ice);
      bar.water = clamp0100(bar.water + delta * (bar.water / total));
      bar.ice = clamp0100(bar.ice + delta * (bar.ice / total));
    }
    bar.amount = clamp0100(bar.water + bar.ice);
    // 任意时刻：冰>水 → 转冰条；水>冰 → 转水条
    if (bar.ice > bar.water && bar.kind !== 'ice') bar.kind = 'ice';
    if (bar.water > bar.ice && bar.kind !== 'water') bar.kind = 'water';
    return;
  }

  bar.amount = clamp0100(bar.amount + delta);
}

/**
 * 按克制规则把附着量换算成 signed delta（规范原文，2026-12-30 定稿）。
 *
 * 火条：受水/冰减少、风减少、岩不变(+固化)、火/草/雷增加。
 * 水条：受火/草减少、水/冰增加、雷增加、风减少、岩不变。
 * 草条：受火/冰减少、水/草增加、雷增加、风减少、岩不变。
 * 冰条：受火/草减少、水/冰增加、雷增加、风减少、岩不变。
 *
 * 雷附着 → 一律增加（各元素条规则不变）。
 * 风附着 → 一律减少并触发扩散（已在 applyAttachment 处理）。
 * 岩附着 → 元素量不变，只给固化（已在 applyAttachment 处理）。
 *
 * 水/冰条分量换算在 adjustAmount 里单独处理（按水冰分量记）。
 */
function signedAmount(barKind, attachEl, amount) {
  const a = Math.abs(amount);
  // 雷：一律增加
  if (attachEl === 'thunder') return a;
  // 风：一律减少（扩散另算）
  if (attachEl === 'wind') return -a;
  // 岩：不变
  if (attachEl === 'rock') return 0;

  if (barKind === 'fire') {
    if (attachEl === 'water' || attachEl === 'ice') return -a;
    return a; // fire/grass 增加
  }
  if (barKind === 'water') {
    if (attachEl === 'fire' || attachEl === 'grass') return -a;
    return a; // water/ice 增加
  }
  if (barKind === 'grass') {
    if (attachEl === 'fire' || attachEl === 'ice') return -a;
    return a; // water/grass 增加
  }
  if (barKind === 'ice') {
    if (attachEl === 'fire' || attachEl === 'grass') return -a;
    return a; // water/ice 增加
  }
  return a;
}

function clamp0100(v) {
  return Math.max(0, Math.min(100, Math.round(v)));
}

/** 进爆发 */
function enterBurst(gs, target, bar) {
  const kind = bar.kind;
  bar.burst = { kind, sinceTurn: gs.turn || 0 };
  bar.noChangeTurns = 0;
  // 各爆发的初始效果
  if (kind === 'grass') {
    bar.wreath = Math.max(1, bar.wreath || 1); // 自然爆发 → 花环
  }
  if (kind === 'ice') {
    // 冰冻爆发 → 【冻结】：不能行动（由 TurnSystem 读 bar.burst.kind==='ice' 拦截行动）
    CombatSystem.applyBuff({ buffId: 'freeze', target, gs, duration: 99 });
  }
  if (kind === 'fire') {
    // 灼燃爆发：对该单位及周围同阵营单位造成角色 20% 攻击力的火元素伤害
    burstFireDamage(gs, target, bar);
  }
  EventBus.emit(GE.TOAST_SHOW, { text: `✨ ${target.name || target.kind || '单位'} 进入【${burstName(kind)}】`, duration: 1800 });
  devLog.info('[ElementBar] 爆发', kind, '→', target.kind || 'player');
}

/** 灼燃爆发的入场伤害：角色 20% 攻击力火伤，打该单位 + 周围同阵营单位 */
function burstFireDamage(gs, target, bar) {
  const atk = gs.player?.atk || 0;
  const dmg = Math.floor(atk * 0.20);
  if (dmg <= 0) return;
  const targetFaction = factionOf(gs, target);
  // 对周围同阵营单位（含自身）结算；同阵营=我方或同为生物
  for (const u of allUnits(gs)) {
    if (factionOf(gs, u) !== targetFaction) continue;
    if (!u.pos || !target.pos) continue;
    const dist = Math.hypot(u.pos.x - target.pos.x, u.pos.y - target.pos.y);
    if (dist > 1.5) continue; // 占位范围（同扩散半径）
    // 同阵营伤害：走纯伤害管线，不触发附着（避免自己触发自己的反应）
    CombatSystem.applyElementalDamageToCreature(gs, u, dmg, 'fire', {
      source: 'burst_fire', attackCode: null,
    });
  }
  devLog.info('[ElementBar] 灼燃爆发入场伤害', dmg, '→ 同阵营周围');
}

/**
 * 阵营三分（Q8 裁定 2026-12-30）：我方 / 中立 / 敌人。
 *   · 我方：玩家角色、我方召唤物（未来）
 *   · 中立：友善生物
 *   · 敌人：危险生物、高危生物
 *
 * 【唯一真相源】2026-12-30 整改：判定收敛到 data/factions.js 的 factionOf
 *   （返回 party/friendly/hostile），此处只做语义映射。
 *   原实现读 unit.dangerLevel 字段，但生物实体实际用 category 字段，
 *   导致所有生物被误判为 neutral。现修正。
 */
function factionOf(gs, unit) {
  if (!unit) return 'neutral';
  // gs.player 显式带 faction:'party'，直接交给 baseFactionOf 处理
  const f = baseFactionOf(unit);
  if (f === 'party') return 'ally';
  if (f === 'friendly') return 'neutral';
  if (f === 'hostile') return 'enemy';
  return 'neutral';
}

function burstName(kind) {
  return { fire: '灼燃爆发', water: '潮涌爆发', grass: '自然爆发', ice: '冰冻爆发' }[kind] || kind;
}

/**
 * 【伤害前预判反应】（2026-12-30 裁定：每段独立判定、立即生效）
 * 在本段伤害结算前调用：若目标处于爆发期且本段伤害元素克制该爆发类型，
 * 则立即扣元素量 -100、清零退出爆发，返回 true（本段伤害 +50%）。
 * 下一段基于已更新的"无元素"状态判定。
 * @returns {boolean} 本段是否触发反应
 */
export function previewReaction(target, element) {
  const bar = target?.elementBar;
  if (!bar?.burst) return false;
  if (!element || element === 'true') return false;
  const kind = bar.burst.kind;
  // 碎冰含物理命中；蒸发/融化只吃元素附着
  const counter = { fire: ['water', 'ice'], water: ['fire'], ice: ['fire', 'thunder', 'physical'], grass: [] };
  if (!(counter[kind] || []).includes(element)) return false;

  const cost = P('reaction.elementCost') ?? 100;
  bar.amount = clamp0100(bar.amount - cost);
  // 立即清零 → 退出爆发（下一段基于无元素状态）
  if (bar.amount <= 0) {
    bar.kind = null;
    bar.water = 0; bar.ice = 0;
    endBurstImmediate(bar);
  }
  devLog.info('[ElementBar] 反应(预判)', kind, element, '→ 元素量 -100', bar.amount);
  return true;
}

/** 立即结束爆发（不清零 kind 由调用方决定） */
function endBurstImmediate(bar) {
  bar.burst = null;
  bar.wreath = 0;
  bar.wreathFlags = { ignite: false, douse: false, empower: false };
  bar.solidify = 0;
  bar.noChangeTurns = 0;
}

/**
 * 【命中结算统一入口】（2026-12-30 裁定：附着优先于伤害）
 * 把"命中"抽象成可被动画驱动的入口（未来多段伤害有动画时，逐段调本函数）。
 *
 * 顺序（严格按用户口径）：
 *   ① 先读当前爆发状态下的侵蚀减抗（本段伤害要吃侵蚀，即使本段会打破爆发）
 *   ② 再判定反应（附着触发）：若克制爆发类型 → 直接 -100、退出爆发，跳过普通附着增减
 *   ③ 若未触发反应 → 普通附着增减（成条/加量/克制减少）
 *   ④ 返回本段伤害所需的修饰 { erosionMods, reactionTriggered }
 *
 * 调用方（CombatSystem）拿到修饰后再结算伤害。下一段命中时，元素条已是本段结算后的新状态。
 *
 * @returns {{erosionMods:object|null, reactionTriggered:boolean}}
 */
export function processHit(gs, target, element, opts = {}) {
  if (!target?.elementBar) return { erosionMods: null, reactionTriggered: false };

  // ① 先读侵蚀（爆发还在时读；若本段打破爆发，侵蚀已被本段"读到"并生效于本段伤害）
  const erosionMods = erosionResistMods(gs, target);

  // ② 反应判定（附着触发）
  const reactionTriggered = previewReaction(target, element);

  // ③ 若未触发反应 → 普通附着增减（成条/加量/克制减少）
  if (!reactionTriggered && element && element !== 'physical' && element !== 'true') {
    applyAttachment(gs, target, element, undefined, {
      isDamageHit: true,
      attackCode: opts.attackCode,
    });
  }

  return { erosionMods, reactionTriggered };
}

/** 风附着 → 扩散（swirl.range=半径 1 米 / swirl.damage=角色10%攻击力 / swirl.attach=25） */
function triggerSwirl(gs, target, bar) {
  const range = P('swirl.range') ?? '半径 1 米';
  const attach = P('swirl.attach') ?? 25;
  const srcPos = target.pos;
  if (!srcPos || !bar.kind) return;
  // Q11：扩散吃对应元素伤害加成、吃暴击（本质就是对应元素类型的伤害）
  // 2026-12-30 裁定：扩散目标 = 与触发者同阵营的单位（含自身），半径 1 米
  const dmgRate = 0.10; // swirl.damage = 角色 10% 攻击力
  const atk = gs.player?.atk || 0;
  let dmg = Math.floor(atk * dmgRate);
  // 暴击（用角色基础暴击率）——走核心 Random.chance，保留种子化扩展空间
  const critRate = 0.05; // BASE_CRIT_RATE
  let isCrit = false;
  if (Random.chance(critRate)) { dmg = Math.floor(dmg * 1.5); isCrit = true; }
  const triggerFaction = factionOf(gs, target);
  for (const u of allUnits(gs)) {
    if (u === target) continue;
    if (!u.pos) continue;
    if (factionOf(gs, u) !== triggerFaction) continue; // 只打同阵营
    const dist = Math.hypot(u.pos.x - srcPos.x, u.pos.y - srcPos.y);
    if (dist > 1.0) continue; // 半径 1 米
    // 走设施管线（吃元素加成、侵蚀减抗）；暴击已在上面算好
    CombatSystem.applyElementalDamageToCreature(gs, u, dmg, bar.kind, {
      source: 'swirl', attackCode: null,
    });
    applyAttachment(gs, u, bar.kind, attach, { isDamageHit: true });
  }
  devLog.info('[ElementBar] 扩散', bar.kind, '伤害', dmg, '暴击', isCrit, '附着', attach, '同阵营', triggerFaction);
}

/** 取全部单位（玩家 + 生物）——扩散目标 */
function allUnits(gs) {
  const list = [];
  if (gs.player) list.push(gs.player);
  for (const c of gs.creatures || []) {
    if (c && c.hp > 0 && !c.dead) list.push(c);
  }
  return list;
}

// ═══════════════════════════════════════════════════════════════════════════
// 回合 tick（挂在 TurnSystem.onTurnStart 之后 / DaySystem）
// ═══════════════════════════════════════════════════════════════════════════

/** 每回合开始时 tick 所有单位的元素条 */
export function tickElementBars(gs) {
  const decay = P('burst.decay') ?? 20;
  const reset = P('bar.noChangeReset') ?? 7;
  for (const u of allUnits(gs)) {
    const bar = ensureElementBar(gs, u);
    if (!bar) continue;

    // ── 爆发 tick ──
    if (bar.burst) {
      // 衰减（burst.firstTurnDecay=否：进入当回合不衰减，这里 onTurnStart 已过当回合，正常减）
      adjustAmount(bar, 'decay', -decay, true);
      // 自然爆发花环：每回合开始对花环内所有单位 5 草伤害 + 附着 5
      if (bar.burst.kind === 'grass' && bar.wreath > 0) tickWreath(gs, u, bar);
      if (bar.amount <= 0) endBurst(gs, u, bar);
      continue;
    }

    // ── 非爆发：7 回合无变化清零 ──
    if (bar.kind) {
      bar.noChangeTurns += 1;
      if (bar.noChangeTurns >= reset) {
        resetBar(gs, u, bar);
      }
    }
  }
}

/** 自然爆发花环 tick */
function tickWreath(gs, host, bar) {
  const tickDmg = P('wreath.tickDamage') ?? 5;
  const tickAttach = P('wreath.tickAttach') ?? 5;
  for (const u of allUnits(gs)) {
    if (u === host || !u.pos || !host.pos) continue;
    const dist = Math.hypot(u.pos.x - host.pos.x, u.pos.y - host.pos.y);
    if (dist > 1.5) continue; // 占位范围
    CombatSystem.applyElementalDamageToCreature(gs, u, tickDmg * bar.wreath, 'grass', { source: 'wreath' });
    applyAttachment(gs, u, 'grass', tickAttach * bar.wreath);
  }
}

/** 结束爆发 → 无元素 */
function endBurst(gs, u, bar) {
  bar.burst = null;
  bar.wreath = 0;
  bar.wreathFlags = { ignite: false, douse: false, empower: false };
  // 潮涌爆发：侵蚀移除（erosion.removeOnEnd=是）
  clearErosion(gs, u);
  // 冰冻爆发：冻结解除
  CombatSystem.applyBuff({ buffId: 'freeze', target: u, gs, duration: 0 });
  devLog.info('[ElementBar] 爆发结束', u.kind || 'player');
}

/** 7 回合强制清零（连带清除冻结/侵蚀/花环） */
function resetBar(gs, u, bar) {
  bar.kind = null;
  bar.amount = 0;
  bar.water = 0;
  bar.ice = 0;
  bar.noChangeTurns = 0;
  bar.solidify = 0;
  endBurst(gs, u, bar);
  devLog.info('[ElementBar] 7 回合无变化清零', u.kind || 'player');
}

// ═══════════════════════════════════════════════════════════════════════════
// 侵蚀（潮涌爆发）—— 占位接口，由 DamagePipeline 读
// ═══════════════════════════════════════════════════════════════════════════

/** 取单位当前侵蚀减抗（潮涌爆发期间）；返回 {element: mult} 或 null */
export function erosionResistMods(gs, unit) {
  const bar = ensureElementBar(gs, unit);
  if (!bar.burst || bar.burst.kind !== 'water') return null;
  const start = P('erosion.resistStart') ?? '24%';
  const step = P('erosion.resistStep') ?? '8%';
  const maxR = P('erosion.resistMax') ?? '56%';
  // 占位：第 1 回合 24%，每回合 +8%，封顶 56%（具体跳数待定）
  const turnIn = (gs.turn || 0) - (bar.burst.sinceTurn || 0);
  let pct = pctOf(start) + turnIn * pctOf(step);
  pct = Math.min(pct, pctOf(maxR));
  const mods = {};
  for (const el of ['fire', 'water', 'grass', 'ice', 'thunder', 'wind', 'rock']) {
    mods[el] = -pct; // 减抗 = 负数 add
  }
  return mods;
}

function pctOf(v) {
  if (typeof v === 'number') return v / 100;
  if (typeof v === 'string' && v.endsWith('%')) return parseFloat(v) / 100;
  return 0.24;
}

function clearErosion(gs, u) {
  // 侵蚀是运行时派生态（从 bar.burst 读），无需显式清除
}

/** 冻结拦截（冰冻爆发期间不能行动）—— TurnSystem / SkillSystem 调用 */
export function isFrozen(unit) {
  const bar = unit?.elementBar;
  return !!(bar?.burst && bar.burst.kind === 'ice');
}

export const ElementBarSystem = {
  ensureElementBar,
  applyAttachment,
  previewReaction,
  processHit,
  tickElementBars,
  erosionResistMods,
  isFrozen,
};
export default ElementBarSystem;
