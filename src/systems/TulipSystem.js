// src/systems/TulipSystem.js
// 郁金香价值体系（魔导书 batch：泡沫 / 郁金香，简单！/ 经济上行）
//
// 口径（2026-12-06 用户确认）：
//   · 初始价值：物品库 note「郁金香初始价格为 3」→ 3；经济上行再 +6 → 9；
//   · 泡沫只改波动数值：-11~+18（允许负价值真实结算）；
//   · 简单！改波动节点为【每回合开始时】-4~+9；与泡沫同持时仍为每回合、区间取泡沫的 -11~+18；
//   · 一个郁金香田块可储存多株（至多 99）：cs.tulipValues 数组，每株独立初始价值；
//     波动时同一田块只掷一次结果，所有郁金香加同一个增量（价值差保持不变）；
//   · 叠放（简单！）：储存数量 +1，新郁金香写入自己的初始价值（3 / 经济上行 9），不加到旧株上；
//   · 【受祝福时】立即使价值波动 2 次，两次各自独立掷点；
//   · 结算：持《泡沫》时按真实价值结算（负价值扣金币）；
//     不持《泡沫》时对外显示 / 采摘结算夹 0（不扣金币）；
//   · 价值 < -100（读显示值，严格小于）的郁金香强制拆除；没有《泡沫》时显示值恒 ≥ 0，不会触发。
//   · 永恒的紫色忠贞：对田块内每一株郁金香分别 +4。

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { InventorySystem } from './InventorySystem.js';
import { hasGrimoire, syncPumpkin } from './PassiveItemSystem.js';
import { addGold } from './GoldSystem.js';
import { isSuppressed } from './SuppressSystem.js';
import { isFenceRef, fenceIdxOf } from '../core/TileAccess.js';

export const TULIP_ID = 'facility_tulip';
export const TULIP_BASE_INITIAL = 3;
export const TULIP_ECONOMY_BONUS = 6;
export const TULIP_MAX_STORAGE = 99;
export const TULIP_FORCE_REMOVE_THRESHOLD = -100;

export const GRIMOIRE_BUBBLE = 'grimoire_bubble';
export const GRIMOIRE_TULIP_SIMPLE = 'grimoire_tulip_simple';
export const GRIMOIRE_ECONOMY_UP = 'grimoire_economy_up';

const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

/** 地块事件载荷：外圈沿用旧字段；栅栏格追加 tileRef / fenceIdx */
function tulipPayload(gs, tile, ref) {
  if (ref != null && isFenceRef(ref)) {
    return { tileIdx: null, tileRef: ref, fenceIdx: fenceIdxOf(gs, ref) };
  }
  return { tileIdx: tile.idx };
}

export function hasTulipSimple(gs) {
  return hasGrimoire(gs, GRIMOIRE_TULIP_SIMPLE);
}

export function hasBubble(gs) {
  return hasGrimoire(gs, GRIMOIRE_BUBBLE);
}

/** 《泡沫》的常态性质是否生效：被【压制】时与该地块特性一起失效 */
function bubbleActive(gs, ref = null) {
  if (!hasBubble(gs)) return false;
  if (ref != null && isSuppressed(gs, ref)) return false;
  return true;
}

export function hasEconomyUp(gs) {
  return hasGrimoire(gs, GRIMOIRE_ECONOMY_UP);
}

/** 郁金香初始价值（新放置 / 叠放增量都用它） */
export function tulipInitialValue(gs) {
  return TULIP_BASE_INITIAL + (hasEconomyUp(gs) ? TULIP_ECONOMY_BONUS : 0);
}

/**
 * 田块内每株郁金香的独立价值数组（规范存储：cs.tulipValues）。
 * 旧存档只有单值 cs.tulipValue，首次读取时就地迁移为单元素数组。
 */
export function tulipValues(tile) {
  if (!tile) return [];
  const cs = tile.contentState || (tile.contentState = {});
  if (!Array.isArray(cs.tulipValues)) {
    const legacy = typeof cs.tulipValue === 'number' && Number.isFinite(cs.tulipValue) ? cs.tulipValue : null;
    cs.tulipValues = legacy === null ? [] : [legacy];
    delete cs.tulipValue;
    delete cs.tulipStacks;
  }
  return cs.tulipValues;
}

export function tulipCount(tile) {
  return tulipValues(tile).length;
}

/** 田块内全部郁金香的价值总和（展示 / 兼容旧接口） */
export function tulipValue(tile) {
  return tulipValues(tile).reduce((sum, v) => sum + (Number.isFinite(v) ? v : 0), 0);
}

/** 叠放层数（兼容旧接口）：田块内郁金香数量 - 1 */
export function tulipStacks(tile) {
  return Math.max(0, tulipCount(tile) - 1);
}

/** 新放置 / 叠放的郁金香：标记“下一回合开始”不参与波动（当回合保持初始价值） */
function markNoFluctTurn(gs, tile) {
  const cs = tile.contentState || (tile.contentState = {});
  cs.tulipNoFluctDay = Number(gs.day) || 0;
  cs.tulipNoFluctTurn = (Number(gs.turn) || 0) + 1;
}

/** 到点消费标记：仅跳过紧接着的那一次回合开始波动，之后正常波动 */
export function consumeTulipNoFluct(gs, tile) {
  const cs = tile?.contentState;
  if (!cs) return false;
  if (Number(cs.tulipNoFluctDay) === Number(gs.day)
    && Number(cs.tulipNoFluctTurn) === Number(gs.turn)) {
    cs.tulipNoFluctDay = null;
    cs.tulipNoFluctTurn = null;
    return true;
  }
  return false;
}

/** 新放置的郁金香：写入独立的初始价值 */
export function initTulipTile(gs, tile) {
  if (!tile) return;
  const cs = tile.contentState || (tile.contentState = {});
  cs.tulipValues = [tulipInitialValue(gs)];
  delete cs.tulipValue;
  delete cs.tulipStacks;
  cs.tulipInit = true;
  markNoFluctTurn(gs, tile);
  syncPumpkin(gs);
}

/**
 * 叠放一个郁金香（简单！）：消耗 1 个设施物品由调用方负责，这里只增加一株。
 * 新郁金香拥有自己的初始价值；同一田块波动时共用一次随机结果。
 * @returns {{ ok: boolean, count: number, value: number, values: number[] }}
 */
export function stackTulip(gs, tile) {
  const cs = tile.contentState || (tile.contentState = {});
  const values = tulipValues(tile);
  if (values.length >= TULIP_MAX_STORAGE) {
    return { ok: false, count: values.length, value: 0, values: values.slice() };
  }
  const v = tulipInitialValue(gs);
  values.push(v);
  cs.tulipInit = true;
  markNoFluctTurn(gs, tile);
  syncPumpkin(gs);
  return { ok: true, count: values.length, value: v, values: values.slice() };
}

/**
 * 当前波动区间：[min, max]；返回 null 表示该时点不波动。
 * 泡沫只改数值，简单！只改节点：
 *   未持书 → 日初 -4~+10
 *   只持简单！ → 回合 -4~+9
 *   只持泡沫 → 日初 -11~+18
 *   两书同持 → 回合 -11~+18
 */
function fluctuationRange(gs, mode) {
  const simple = hasTulipSimple(gs);
  if (mode === 'turn' && !simple) return null;
  if (mode === 'daily' && simple) return null;
  if (hasBubble(gs)) return [-11, 18];
  if (simple) return [-4, 9];
  return [-4, 10];
}

/**
 * 应用一次波动（bless 模式一次调用 = 2 次独立波动）。
 * mode: 'daily' | 'turn' | 'bless'
 * @param {number|object} [ref] 地块 ref（外圈 idx / fence ref），仅用于事件载荷
 * @returns {number} 波动后的价值总和
 */
export function applyTulipFluctuation(gs, tile, mode = 'daily', ref = null) {
  if (!tile) return 0;
  const range = fluctuationRange(gs, mode);
  if (!range) return tulipValue(tile);

  const values = tulipValues(tile);
  if (!values.length) return 0;
  const times = mode === 'bless' ? 2 : 1;
  for (let i = 0; i < times; i++) {
    // 同一格只掷一次：田块内所有郁金香加同一个增量
    const delta = randInt(range[0], range[1]);
    for (let j = 0; j < values.length; j++) values[j] += delta;
  }
  EventBus.emit(GE.TILE_UPDATED, tulipPayload(gs, tile, ref));
  maybeForceRemoveTulip(gs, tile, ref);
  return tulipValue(tile);
}

/**
 * 价值 < -100：逐株强制拆除（不产出、不扣金币）；全部拆完才清空田块。
 * 判定读【显示值】：没有《泡沫》时显示值恒为 max(0, 内部值) ≥ 0，永远不会触发。
 */
export function maybeForceRemoveTulip(gs, tile, ref = null) {
  if (!tile || tile.contentId !== TULIP_ID) return false;
  const cs = tile.contentState || (tile.contentState = {});
  const values = tulipValues(tile);
  const keep = [];
  let removed = 0;
  for (const v of values) {
    const display = bubbleActive(gs, ref) ? v : Math.max(0, v);
    if (display < TULIP_FORCE_REMOVE_THRESHOLD) removed += 1;
    else keep.push(v);
  }
  if (removed <= 0) return false;
  cs.tulipValues = keep;
  syncPumpkin(gs);
  if (keep.length === 0) {
    tile.contentId = null;
    tile.contentState = {};
    const payload = tulipPayload(gs, tile, ref);
    EventBus.emit(GE.TILE_CONTENT_CHANGED, payload);
    EventBus.emit(GE.TILE_UPDATED, payload);
  } else {
    EventBus.emit(GE.TILE_UPDATED, tulipPayload(gs, tile, ref));
  }
  EventBus.emit(GE.TOAST_SHOW, {
    text: `🌷 ${removed} 株郁金香价值过低（< ${-TULIP_FORCE_REMOVE_THRESHOLD}），已被强制拆除`,
    duration: 2400,
  });
  return true;
}

/** 结算价值：真实价值四舍五入（是否允许负值由调用方按《泡沫》判定） */
export function settleTulipValue(gs, raw, ref = null) {
  return Math.round(Number(raw) || 0);
}

/**
 * 对外显示值：田块内所有郁金香的总价值；没有《泡沫》时每株夹 0 后求和。
 * 注意只影响显示，不修改内部值。
 */
export function tulipDisplayValue(gs, tile, ref = null) {
  const allowNegative = bubbleActive(gs, ref);
  return tulipValues(tile).reduce((sum, v) => sum + (allowNegative ? v : Math.max(0, v)), 0);
}

/** 单株郁金香的实际结算值（负值是否生效由《泡沫》决定） */
export function tulipSettleValueOf(gs, raw, ref = null) {
  const settled = settleTulipValue(gs, raw, ref);
  return bubbleActive(gs, ref) ? settled : Math.max(0, settled);
}

/**
 * 储存箱里「下一株」的结算值（默认取数组末尾，与左键取走顺序一致）。
 * 没有《泡沫》→ max(0, settled)；有《泡沫》→ 真实 settled（可为负）。
 */
export function tulipSettleValue(gs, tile, ref = null) {
  const values = tulipValues(tile);
  return values.length ? tulipSettleValueOf(gs, values[values.length - 1], ref) : 0;
}

function clearTulipTile(tile) {
  tile.contentId = null;
  tile.contentState = {};
}

/**
 * 采摘/取走一株郁金香：结算该株价值 → 正价值写入花朵物品的 value；
 * 负价值仅在拥有《泡沫》时扣金币（金币可为负），否则按 0 结算、不扣金币。
 * 田块内还有其它郁金香时保留田块内容，只减少一株；最后一株取走才清空田块。
 * @param {{silent?: boolean, ref?: (number|object), rawValue?: number}} [opts]
 *   rawValue：指定取走哪一株（储存箱按当前价值分堆展示时使用；缺省取末尾一株）
 * @returns {{ settled: number, rawSettled: number, debt: number, itemValue: number, remain: number }}
 */
export function pickTulip(gs, tile, opts = {}) {
  const { silent = false, ref = null, rawValue } = opts;
  if (!tile || tile.contentId !== TULIP_ID) {
    return { settled: 0, rawSettled: 0, debt: 0, itemValue: 0, remain: 0 };
  }
  const values = tulipValues(tile);
  if (!values.length) return { settled: 0, rawSettled: 0, debt: 0, itemValue: 0, remain: 0 };

  let raw;
  if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
    const idx = values.findIndex((v) => v === rawValue);
    raw = idx >= 0 ? values.splice(idx, 1)[0] : values.pop();
  } else {
    raw = values.pop();
  }
  const rawSettled = settleTulipValue(gs, raw, ref);
  const settled = bubbleActive(gs, ref) ? rawSettled : Math.max(0, rawSettled);
  let itemValue = 0;
  let debt = 0;
  if (settled < 0) {
    debt = -settled;
    addGold(gs, settled, 'tulip:pick');
  } else {
    itemValue = settled;
  }

  InventorySystem.addItem(gs, 'item_tulip', 1, { value: itemValue });
  const remain = values.length;
  if (remain === 0) {
    clearTulipTile(tile);
    EventBus.emit(GE.TILE_CONTENT_CHANGED, tulipPayload(gs, tile, ref));
  }
  syncPumpkin(gs);
  EventBus.emit(GE.TILE_UPDATED, tulipPayload(gs, tile, ref));
  EventBus.emit(GE.INVENTORY_CHANGE);
  if (silent) return { settled, rawSettled, debt, itemValue, remain };
  if (debt > 0) {
    EventBus.emit(GE.TOAST_SHOW, {
      text: `🌷 采摘负价值郁金香，扣除 ${debt} 金币（获得 0 价值郁金香）`,
      duration: 2400,
    });
  } else {
    EventBus.emit(GE.TOAST_SHOW, {
      text: `🌷 采摘成功！获得价值 ${itemValue} 的郁金香${remain > 0 ? `（田块还剩 ${remain} 株）` : ''}`,
      duration: 2000,
    });
  }
  return { settled, rawSettled, debt, itemValue, remain };
}

/** 永恒的紫色忠贞等：对田块内每一株郁金香分别加值 */
export function bumpTulipValues(tile, delta) {
  const values = tulipValues(tile);
  if (!values.length) return false;
  for (let i = 0; i < values.length; i++) values[i] += delta;
  return true;
}

/** UI 用：总价值 + 对外显示值 + 株数 + 每株独立价值 */
export function tulipInfo(gs, tile, ref = null) {
  const values = tulipValues(tile);
  return {
    value: tulipValue(tile),
    display: tulipDisplayValue(gs, tile, ref),
    count: values.length,
    stacks: Math.max(0, values.length - 1),
    values: values.slice(),
  };
}

export const TulipSystem = {
  TULIP_ID,
  TULIP_BASE_INITIAL,
  TULIP_ECONOMY_BONUS,
  TULIP_MAX_STORAGE,
  TULIP_FORCE_REMOVE_THRESHOLD,
  hasTulipSimple,
  hasBubble,
  hasEconomyUp,
  tulipInitialValue,
  tulipValues,
  tulipCount,
  tulipValue,
  tulipStacks,
  initTulipTile,
  stackTulip,
  consumeTulipNoFluct,
  applyTulipFluctuation,
  maybeForceRemoveTulip,
  settleTulipValue,
  tulipDisplayValue,
  tulipSettleValueOf,
  tulipSettleValue,
  pickTulip,
  bumpTulipValues,
  tulipInfo,
};

export default TulipSystem;
