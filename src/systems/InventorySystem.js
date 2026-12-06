// src/systems/InventorySystem.js
// Phase 2A 背包系统：
//   addItem(gs, itemId, qty)
//   removeItem(gs, itemId, qty)
//   addToOutbox(gs, itemId, qty)      出货箱，满 12 格时提示
//   loadFromOutbox(gs)                DaySystem.startNewDay 调用：全部按 items[].value 合计为金币，outbox 清空
//   moveItemBetween(gs, from, to, qty) from/to 为 'items' | 'outbox'
//   countItem(gs, itemId, bag='items') 背包内查询总数
//
// 设计文档 §9：
//   - 同名同价值可叠；不同价值同名占不同格（Phase 2A 简化：背包内只按 itemId 分组，暂不处理 value 差异分堆；
//     郁金香 Phase 2B 再加 value 分堆逻辑）
//   - 替换地块内容：旧内容默认消失（帐篷例外：回背包）
//   - Outbox 上限 12 格（OUTBOX_SLOTS = 12）

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { devLog } from '../core/Logger.js';
import { ITEMS } from '../data/items.js';
import { OUTBOX_SLOTS } from '../utils/constants.js';
import { addGold } from './GoldSystem.js';
import { getItemValue } from './ValueSystem.js';

/** Outbox 格数 = 12；每格一个 itemId（不叠放，符合"最多 12 格"定义） */
const OUTBOX_MAX = OUTBOX_SLOTS;

/**
 * 背包中某个 itemId 总数（含可能多个分堆 —— Phase 2A 简化只一个分堆）
 */
export function countItem(gs, itemId, bag = 'items') {
  const list = gs.inventory[bag] || [];
  // 同名物品可能因价值不同分成多堆（郁金香 / 蒲公英 / 幽怜草），必须全部累加
  let n = 0;
  for (const e of list) if (e.itemId === itemId) n += e.qty;
  return n;
}

/**
 * 增加物品到背包（自动叠放同名）
 * @param {object} gs
 * @param {string} itemId
 * @param {number} qty
 * @returns {number} 实际添加数量
 */
// §9 / §14.3：每格叠加上限 999，超出另开一格（背包容量无限，§16.15）
export const STACK_MAX = 999;

/** 展示词条分堆键：词条不同不视为同种物品（【湛蓝】【违禁品】） */
export function tagKeyOf(tags) {
  if (!Array.isArray(tags) || tags.length === 0) return '';
  return tags.slice().sort().join('|');
}

export function addItem(gs, itemId, qty, extra = {}) {
  if (!itemId || qty <= 0) return 0;
  const list = gs.inventory.items;
  // 带 value 的物品（如郁金香）不能合并到同一 itemId 的堆里 —— 分堆存 value
  const useValue = extra?.value !== undefined;
  const matchValue = useValue ? extra.value : undefined;
  const tags = Array.isArray(extra?.tags) && extra.tags.length > 0 ? extra.tags.slice() : null;
  const wantTagKey = tagKeyOf(tags);
  const matches = list.filter(i =>
    i.itemId === itemId &&
    (useValue ? i.value === matchValue : i.value === undefined) &&
    tagKeyOf(i.tags) === wantTagKey);
  // B-19：先填满已有堆（至 999），剩余按 999 另开新格
  let left = qty;
  for (const e of matches) {
    if (left <= 0) break;
    const space = STACK_MAX - e.qty;
    if (space > 0) {
      const put = Math.min(space, left);
      e.qty += put;
      left -= put;
    }
  }
  while (left > 0) {
    const put = Math.min(STACK_MAX, left);
    const entry = { itemId, qty: put };
    if (useValue) entry.value = matchValue;
    if (tags) entry.tags = tags;
    list.push(entry);
    left -= put;
  }
  EventBus.emit(GE.ITEM_GAINED, { itemId, qty });
  EventBus.emit(GE.INVENTORY_CHANGE, { type: 'add', bag: 'items', itemId, qty });
  devLog.info('[Inventory] addItem', itemId, 'x', qty, 'extra=', extra, '→', countItem(gs, itemId));
  return qty;
}

/**
 * 从背包移除物品
 * @returns {number} 实际移除数量（若不足则只移除现有）
 */
export function removeItem(gs, itemId, qty, opts = {}) {
  if (!itemId || qty <= 0) return 0;
  const list = gs.inventory.items;
  // opts.value 指定时只从该价值堆扣（合成 / 上架需要精确扣某一堆）
  const matches = list.filter(
    (i) => i.itemId === itemId && (opts.value === undefined || i.value === opts.value)
  );
  if (matches.length === 0) return 0;

  let left = qty;
  let removed = 0;
  for (const entry of matches) {
    if (left <= 0) break;
    const take = Math.min(left, entry.qty);
    entry.qty -= take;
    left -= take;
    removed += take;
    if (entry.qty <= 0) {
      const idx = list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
    }
  }
  if (removed > 0) {
    EventBus.emit(GE.INVENTORY_CHANGE, { type: 'remove', bag: 'items', itemId, qty: removed });
  }
  devLog.info('[Inventory] removeItem', itemId, 'x', removed);
  return removed;
}

/**
 * 放入出货箱（Outbox）。设计文档 §9：物品放进去，次日开始自动换成金币。
 * 上限：12 格。满时提示，拒绝放入。
 * Phase 2B：支持 entry.value 透传（郁金香动态价值）
 */
/** 与商店「是否可出售」保持同一口径：魔导书、收藏品、载具、技能等不可放入出货箱 */
function isOutboxAllowed(def) {
  if (!def) return true;
  if (def.tier1 === '载具' || def.tier2 === '技能') return false;
  if (def.tier3 === '魔导书' || def.tier3 === '收藏品') return false;
  if (String(def.notes || '').includes('不可出售')) return false;
  return true;
}

export function addToOutbox(gs, itemId, qty, extra = {}) {
  if (!itemId || qty <= 0) return false;
  if (!isOutboxAllowed(ITEMS[itemId])) {
    EventBus.emit(GE.TOAST_SHOW, { text: '🚫 该物品不可放入出货箱', duration: 2000 });
    devLog.info('[Inventory] reject unsellable item from outbox', itemId);
    return false;
  }
  const outbox = gs.inventory.outbox;
  const useValue = extra?.value !== undefined;
  const tags = Array.isArray(extra?.tags) && extra.tags.length > 0 ? extra.tags.slice() : null;
  const wantTagKey = tagKeyOf(tags);
  let targetIdx = -1;
  if (useValue) {
    targetIdx = outbox.findIndex(i => i.itemId === itemId && i.value === extra.value
      && tagKeyOf(i.tags) === wantTagKey);
  } else {
    targetIdx = outbox.findIndex(i => i.itemId === itemId && i.value === undefined
      && tagKeyOf(i.tags) === wantTagKey);
  }
  if (targetIdx >= 0) {
    outbox[targetIdx].qty += qty;
  } else {
    if (outbox.length >= OUTBOX_MAX) {
      EventBus.emit(GE.TOAST_SHOW, { text: '📦 出货箱已满！', duration: 2000 });
      devLog.info('[Inventory] outbox full, reject', itemId);
      return false;
    }
    const entry = { itemId, qty };
    if (useValue) entry.value = extra.value;
    if (tags) entry.tags = tags;
    outbox.push(entry);
  }
  EventBus.emit(GE.INVENTORY_CHANGE, { type: 'add', bag: 'outbox', itemId, qty });
  devLog.info('[Inventory] addToOutbox', itemId, 'x', qty, 'extra=', extra);
  return true;
}

/**
 * 从出货箱移除物品（玩家手动撤回）
 */
export function removeFromOutbox(gs, itemId, qty) {
  if (!itemId || qty <= 0) return 0;
  const outbox = gs.inventory.outbox;
  const entry = outbox.find(i => i.itemId === itemId);
  if (!entry || entry.qty <= 0) return 0;
  const remove = Math.min(qty, entry.qty);
  entry.qty -= remove;
  if (entry.qty <= 0) {
    const idx = outbox.indexOf(entry);
    outbox.splice(idx, 1);
  }
  EventBus.emit(GE.INVENTORY_CHANGE, { type: 'remove', bag: 'outbox', itemId, qty: remove });
  return remove;
}

/**
 * 次日开始时把出货箱所有物品按 items[].value 合计为金币，然后清空 outbox。
 * 由 DaySystem.startNewDay() 调用。
 * @returns {{ earnedGold: number, clearedItems: Array }}
 */
export function loadFromOutbox(gs) {
  const outbox = gs.inventory.outbox;
  if (outbox.length === 0) return { earnedGold: 0, clearedItems: [] };

  let earnedGold = 0;
  const clearedItems = [];
  for (const entry of outbox) {
    // value 来源：entry.value（郁金香动态 value）> ITEMS[].value；再叠加价值倍率（加算）
    const itemDef = ITEMS[entry.itemId];
    const baseValue = (entry.value !== undefined && entry.value !== null)
      ? entry.value
      : (itemDef ? itemDef.value : 0);
    const unitValue = getItemValue(gs, entry.itemId, { baseValue });
    earnedGold += unitValue * entry.qty;
    clearedItems.push({ itemId: entry.itemId, qty: entry.qty, unitValue });
  }

  // 出货结算沿用既有口径：只结算正收益，负价值物品不会反向扣钱
  if (earnedGold > 0) {
    addGold(gs, earnedGold, 'outbox');
    EventBus.emit(GE.TOAST_SHOW, { text: `📦 出货自动结算 → +${earnedGold} 🪙`, duration: 2200 });
    devLog.info('[Inventory] loadFromOutbox earned gold =', earnedGold);
  } else {
    devLog.info('[Inventory] loadFromOutbox (no items)');
  }

  // 清空
  gs.inventory.outbox = [];
  EventBus.emit(GE.INVENTORY_CHANGE, { type: 'clearOutbox' });

  return { earnedGold, clearedItems };
}

/**
 * 从背包/出货箱里精确搬一批 entry（携带 value 等所有属性）
 * @returns {object|null} { itemId, qty, ...extra } 实际搬走的 entry 快照（qty 已调整）
 */
function _takeEntryFromBag(gs, bagName, itemId, qty, tagKey = '', value = undefined) {
  const list = gs.inventory[bagName];
  if (!list || list.length === 0) return null;
  // 找第一个匹配 entry（同 itemId + 同展示词条键 + 同实例价值；value 由堆自身携带）
  const entryIdx = list.findIndex(e => e.itemId === itemId && e.qty > 0
    && tagKeyOf(e.tags) === tagKey
    && (value === undefined ? e.value === undefined : e.value === value));
  if (entryIdx < 0) return null;
  const entry = list[entryIdx];
  const actualRemove = Math.min(qty, entry.qty);
  entry.qty -= actualRemove;
  if (entry.qty <= 0) list.splice(entryIdx, 1);
  const snapshot = { itemId: entry.itemId, qty: actualRemove };
  if (entry.value !== undefined) snapshot.value = entry.value;
  if (entry.tags !== undefined) snapshot.tags = entry.tags.slice();
  return snapshot;
}

/**
 * 在背包 <-> 出货箱之间搬移物品（完整保留 value / tags 等 entry 属性）
 */
export function moveItemBetween(gs, from, to, itemId, qty, tagKey = '', value = undefined) {
  if (from === to) return false;
  if (qty <= 0) return false;

  // 从 from bag 里拿走完整 entry 快照（带 value / tags）
  const snapshot = _takeEntryFromBag(gs, from, itemId, qty, tagKey, value);
  if (!snapshot) return false;

  EventBus.emit(GE.INVENTORY_CHANGE, { type: 'remove', bag: from, itemId, qty: snapshot.qty });

  // 放到 to bag（保留 value / tags）
  const extra = { value: snapshot.value, tags: snapshot.tags };
  let ok;
  if (to === 'items') {
    ok = addItem(gs, snapshot.itemId, snapshot.qty, extra);
  } else {
    ok = addToOutbox(gs, snapshot.itemId, snapshot.qty, extra);
    if (!ok) {
      // 回滚
      addItem(gs, snapshot.itemId, snapshot.qty, extra);
      EventBus.emit(GE.INVENTORY_CHANGE, { type: 'add', bag: from, itemId: snapshot.itemId, qty: snapshot.qty });
    }
  }
  return ok;
}

export const InventorySystem = {
  countItem,
  addItem,
  removeItem,
  addToOutbox,
  removeFromOutbox,
  loadFromOutbox,
  moveItemBetween,
  tagKeyOf,
};
