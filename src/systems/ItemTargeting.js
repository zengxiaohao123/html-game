// src/systems/ItemTargeting.js
// 消耗道具的"指向模式"（v0.5 §16.15 的补充交互）
//
// 问题：初级肥料 / 陷阱 / 艾草熏香都必须指明目标地块，而它们是在背包里点的。
// 做法：点「使用」后自动关闭背包，进入指向模式 —— 地图上合法地块高亮，
//       不合法地块变暗；点合法地块即结算，ESC 或点空白取消。
//
// 合法性：
//   初级肥料   → 必须是具有【每一日开始时】特性的田块（按物品库触发时点判定）
//   陷阱       → 任意外圈地块（无内容也可以；同一地块不能放同名陷阱）
//   艾草熏香   → 任意外圈地块（同上）

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { devLog } from '../core/Logger.js';
import { POTIONS } from '../data/potions.js';
import { isPlantTarget, useItem } from './UseItemSystem.js';
import { ForgeSystem } from './ForgeSystem.js';
import { getTile, effectivePathRefs, isFenceRef, isEffectiveOuterRef } from '../core/TileAccess.js';

let state = { active: false, itemId: null, gs: null, custom: null };
const CUSTOM_ID = '__custom_action__';

/** 该道具是否需要玩家指定目标地块 */
export function needsTarget(itemId) {
  const eff = POTIONS[itemId]?.useEffect;
  if (!eff) return false;
  return eff.type === 'facility_trigger_twice'
    || eff.type === 'placed_daily_roll'
    || eff.type === 'placed_sleep_heal';
}

/** 判断某格是否是合法目标（ref：外圈 idx / 栅栏格 ref） */
export function isValidTarget(gs, itemId, target) {
  if (itemId === CUSTOM_ID && state.active && state.custom) {
    return state.custom.validSet.has(String(target))
      || state.custom.validSet.has(target);
  }
  const eff = POTIONS[itemId]?.useEffect;
  if (!eff) return false;
  const tile = getTile(gs, target);
  if (!tile) return false;
  // 栅栏格仅「生效小径格」（临时外圈）可被指定 —— 与信息区 / 前往共用单一判定
  if (!isEffectiveOuterRef(gs, target)) return false;

  if (eff.type === 'facility_trigger_twice') return isPlantTarget(gs, target);

  // 放置型：任意外圈地块，但同一地块不能重复放同名道具
  const placed = tile.placedItems || [];
  return !placed.some((p) => p.itemId === itemId);
}

/** 所有合法目标格（外圈 idx + 生效小径格 ref） */
export function validTiles(gs, itemId) {
  const out = [];
  for (const t of gs.map.outerTiles) {
    if (isValidTarget(gs, itemId, t.idx)) out.push(t.idx);
  }
  for (const ref of effectivePathRefs(gs)) {
    if (isValidTarget(gs, itemId, ref)) out.push(ref);
  }
  return out;
}

/** 进入指向模式（背包会自动关闭） */
export function start(gs, itemId) {
  if (!needsTarget(itemId)) {
    // 不需要目标的道具直接使用
    return useItem(gs, itemId, {});
  }
  const valid = validTiles(gs, itemId);
  if (valid.length === 0) {
    EventBus.emit(GE.TOAST_SHOW, { text: '没有可指定的地块', duration: 1600 });
    return { ok: false, reason: 'noValidTile' };
  }
  state = { active: true, itemId, gs };
  EventBus.emit(GE.TARGETING_START, { itemId, valid });
  EventBus.emit(GE.TOAST_SHOW, {
    text: `${POTIONS[itemId]?.emoji || '📦'} 请点击高亮地块使用（ESC 取消）`,
    duration: 2600,
  });
  devLog.info('[Targeting] start', itemId, 'valid tiles =', valid);
  return { ok: true, pending: true };
}

/**
 * 进入「魔导书功能」指向模式（如玉米加农炮）。
 * @param {object} gs
 * @param {{valid:Array, onTile:(gs, target)=>void, label?:string}} opts
 */
export function startCustom(gs, opts = {}) {
  const valid = Array.isArray(opts.valid) ? opts.valid : [];
  if (!valid.length) {
    EventBus.emit(GE.TOAST_SHOW, { text: '没有可指定的位置', duration: 1600 });
    return { ok: false, reason: 'noValidTile' };
  }
  state = {
    active: true,
    itemId: CUSTOM_ID,
    gs,
    custom: { valid, validSet: new Set(valid.map(String)), onTile: opts.onTile, label: opts.label || '' },
  };
  EventBus.emit(GE.TARGETING_START, { itemId: CUSTOM_ID, valid });
  EventBus.emit(GE.TOAST_SHOW, {
    text: `🎯 ${opts.label || '请点击高亮地块'}（ESC 取消）`,
    duration: 2600,
  });
  return { ok: true, pending: true };
}

/**
 * 进入「任意坐标」指向模式（玉米加农炮：农场内任意一点，不绑定地块）。
 * 不做地块高亮 → 地图不显示金光指示，只把点击坐标交给回调。
 */
export function startCustomPoint(gs, opts = {}) {
  state = {
    active: true,
    itemId: CUSTOM_ID,
    gs,
    custom: { pointMode: true, onPoint: opts.onPoint, label: opts.label || '' },
  };
  EventBus.emit(GE.TARGETING_START, { itemId: CUSTOM_ID, valid: [], pointMode: true });
  EventBus.emit(GE.TOAST_SHOW, {
    text: `🎯 ${opts.label || '请点击农场内任意位置'}（ESC 取消）`,
    duration: 2600,
  });
  return { ok: true, pending: true };
}

export function isPointMode() {
  return !!(state.active && state.custom?.pointMode);
}

/** 地图点击入口（坐标指向模式） */
export function handlePointClick(gs, x, y) {
  if (!isPointMode()) return { ok: false, reason: 'inactive' };
  const fn = state.custom.onPoint;
  cancel('done');
  try { fn?.(gs, x, y); } catch (e) { console.error('[Targeting] point action failed', e); }
  return { ok: true };
}

/** 退出指向模式 */
export function cancel(reason = 'manual') {
  if (!state.active) return;
  const { itemId } = state;
  state = { active: false, itemId: null, gs: null, custom: null };
  EventBus.emit(GE.TARGETING_END, { itemId, reason });
  devLog.info('[Targeting] end', itemId, reason);
}

export function isActive() {
  return state.active;
}

export function currentItem() {
  return state.active ? state.itemId : null;
}

/**
 * 在指定地块使用「需要目标」的地块道具（点击指向 / 背包拖拽共用）
 * 合法性判定与失败提示只此一份，拖拽只是多一条输入路径，不改任何规则。
 * @returns {{ok:boolean, reason?:string}}
 */
export function useAtTile(gs, itemId, target) {
  if (!isValidTarget(gs, itemId, target)) {
    EventBus.emit(GE.TOAST_SHOW, { text: '🚫 这里不能使用该道具', duration: 1500 });
    return { ok: false, reason: 'invalidTarget' };
  }
  // 快捷栏「数量为 0 但可合成」：结算前自动消耗材料合成 1 次（合法目标才合成，避免白扣材料）
  ForgeSystem.ensureStockForPlace(gs, itemId);
  return useItem(gs, itemId, isFenceRef(target) ? { tileRef: target } : { tileIdx: target });
}

/**
 * 地图点击入口（MapView 在指向模式下把点击交给这里）
 * @returns {{ok:boolean, reason?:string}}
 */
export function handleTileClick(gs, tileIdx) {
  if (!state.active) return { ok: false, reason: 'inactive' };
  const itemId = state.itemId;

  if (itemId === CUSTOM_ID && state.custom) {
    if (!isValidTarget(gs, itemId, tileIdx)) return { ok: false, reason: 'invalidTarget' };
    const fn = state.custom.onTile;
    cancel('done');
    try { fn?.(gs, tileIdx); } catch (e) { console.error('[Targeting] custom action failed', e); }
    return { ok: true };
  }

  const res = useAtTile(gs, itemId, tileIdx);
  if (res.ok) {
    cancel('done');
  } else if (res.reason === 'noItem' || res.reason === 'cooldown') {
    cancel('aborted');
  }
  return res;
}

export const ItemTargeting = {
  needsTarget,
  isValidTarget,
  validTiles,
  start,
  startCustom,
  startCustomPoint,
  cancel,
  isActive,
  isPointMode,
  currentItem,
  handleTileClick,
  handlePointClick,
  useAtTile,
};
