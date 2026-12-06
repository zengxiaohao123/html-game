// src/systems/StorageSystem.js
// 田块储存系统（条目化）+ 储存箱数据层
//
// 口径（用户 2026-11-29 裁定）：
//   · 容量按「个数」计算；理论容量 = 30 格 × 每格 99 个（叠放遵循物品本身规则）
//   · 真实容量由田块（设施）的储存上限决定；达到上限后即使箱内还有空格也不再产出/储存
//   · 储存以「条目」表示：{ itemId, qty, value?, tags? }
//     - 新数据写在 tile.contentState.storage（数组）
//     - 旧数据（strawberryStored / potatoStored / eggStored…）通过适配器合并读取，取走时回写旧字段
//   · 「进入时」= 站在该格期间方可取走；「随时采摘」= 任意位置可取走
//   · 啤酒花只有【经过时】自动取走，没有手动取走特性 → 可查看，不可手动取走
//   · 草莓等「满时取走」田块：未满时不可取走，满仓后仅允许整条取走
//   · 查看不设限；取走特性被禁用（压制 / 蘑菇在水面且无顽强生存力）时「可看不可取」

import { getTile, contentEntries, playerRef, refsEqual, isFenceRef, fenceIdxOf } from '../core/TileAccess.js';
import { ITEMS } from '../data/items.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { takeStoredToBag } from './ProduceSystem.js';
import { syncPumpkin } from './PassiveItemSystem.js';
import { syncBlueBreath } from './BlueBreathSystem.js';
import { InventorySystem } from './InventorySystem.js';
import { pickTulip, tulipSettleValueOf, tulipValues } from './TulipSystem.js';
import {
  hasPotatoHardship,
  potatoCapacity,
  potatoStoredOf,
  potatoTotalStored,
  harvestPotato,
  POTATO_ID,
} from './PotatoSystem.js';
import { HOPS_MAX } from '../data/fields/hops.js';
import { MUSHROOM_MAX } from '../data/fields/mushroom.js';
import { strawberryCapacity, takeConnectedStrawberries } from './StrawberryGrimoires.js';
import { hasBook } from './GrimoireUtil.js';
import { isSuppressed } from './SuppressSystem.js';
import { normalizeTerrain } from '../data/terrains.js';
import { drawFromPool } from './RandomPool.js';

/** 储存箱理论格数与每格叠放上限 */
export const STORAGE_SLOTS = 30;
export const STORAGE_SLOT_STACK = 99;
export const STORAGE_THEORETICAL_CAP = STORAGE_SLOTS * STORAGE_SLOT_STACK;

/**
 * 储存类田块元数据。
 * entries[].legacyKey：旧字段名（contentState 上）
 * entries[].feedKey：鸡舍饲料（contentState.henhouseFeed[feedKey]）
 * entries[].capGroup：同一上限分组（鸡舍鸡蛋/优质蛋共用 10，饲料不计入）
 * viewRule / takeRule：'onTile' | 'anytime' | 'full'
 */
export const STORAGE_META = {
  facility_potato: {
    title: '土豆',
    viewRule: 'onTile',
    takeRule: 'onTile',
    shared: 'potato',
    entries: [{ itemId: 'item_potato', legacyKey: 'potatoStored' }],
  },
  facility_strawberry: {
    title: '草莓',
    cap: 5,
    viewRule: 'onTile',
    takeRule: 'full',
    entries: [{ itemId: 'item_strawberry', legacyKey: 'strawberryStored' }],
  },
  facility_pea: {
    title: '豌豆',
    cap: 10,
    viewRule: 'onTile',
    takeRule: 'onTile',
    entries: [{ itemId: 'item_pea', legacyKey: 'peaStored' }],
  },
  facility_hops: {
    title: '啤酒花',
    cap: HOPS_MAX,
    viewRule: 'onTile',
    takeRule: 'none',           // 特性只有【经过时】自动取走，没有手动取走
    takeTrait: '【经过时】自动取走',
    entries: [{ itemId: 'item_hops', legacyKey: 'hopsStored' }],
  },
  facility_mushroom: {
    title: '蘑菇',
    cap: MUSHROOM_MAX,
    viewRule: 'onTile',
    takeRule: 'onTile',
    entries: [{ itemId: 'item_mushroom', legacyKey: 'mushroomStored' }],
  },
  facility_blue_star_fruit: {
    title: '蓝星果',
    cap: 7,
    viewRule: 'onTile',
    takeRule: 'onTile',
    effectOnTake: 'blueBreath',
    entries: [{ itemId: 'item_blue_starfruit', legacyKey: 'blueStored' }],
  },
  facility_henhouse: {
    title: '鸡舍',
    cap: 10,
    viewRule: 'onTile',
    takeRule: 'onTile',
    entries: [
      { itemId: 'item_egg', legacyKey: 'eggStored', capGroup: 'egg' },
      { itemId: 'item_golden_egg', legacyKey: 'eggStoredGolden', capGroup: 'egg' },
      { itemId: 'item_rice_straw', feedKey: 'item_rice_straw' },
      { itemId: 'item_wheat', feedKey: 'item_wheat' },
    ],
  },
  facility_tulip: {
    title: '郁金香',
    cap: 99,
    viewRule: 'anytime',
    takeRule: 'anytime',
    special: 'tulip',
    entries: [{ itemId: 'item_tulip', special: 'tulip' }],
  },
  facility_dandelion: {
    title: '蒲公英',
    viewRule: 'anytime',        // 【可以随时采摘】
    takeRule: 'anytime',
    takeTrait: '可以随时采摘',
    destroyOnEmpty: true,
    entries: [{ itemId: 'item_dandelion', special: 'clearTile' }],
  },
  facility_ghost_grass: {
    title: '幽怜草',
    viewRule: 'onTile',
    takeRule: 'onTile',
    destroyOnEmpty: true,
    entries: [{ itemId: 'item_ghost_grass', special: 'clearTile' }],
  },
  facility_pumpkin: {
    title: '南瓜',
    cap: 1,
    viewRule: 'onTile',
    takeRule: 'onTile',
    destroyOnEmpty: true,
    entries: [{ itemId: 'item_pumpkin', legacyKey: 'pumpkinStored' }],
  },
  facility_fool: {
    title: '呆瓜',
    cap: 1,
    viewRule: 'onTile',
    takeRule: 'onTile',
    destroyOnEmpty: true,
    entries: [{ itemId: 'item_fool_melon', legacyKey: 'foolStored' }],
  },
};

export function storageMetaOf(contentId) {
  return STORAGE_META[contentId] || null;
}

export function isStorageContent(contentId) {
  return !!STORAGE_META[contentId];
}

function csOf(tile) {
  if (!tile) return {};
  return tile.contentState || (tile.contentState = {});
}

/** 理论容量（30 格 × 99） */
export function theoreticalCapacity() {
  return STORAGE_THEORETICAL_CAP;
}

/**
 * 该田块实际储存上限（个数）；无明确上限时取理论上限。
 * 鸡舍的 cap 只约束鸡蛋组，饲料不占鸡蛋上限（但仍占理论格数）。
 */
export function capacityOf(gs, ref) {
  const tile = getTile(gs, ref);
  const meta = storageMetaOf(tile?.contentId);
  if (!meta) return 0;
  if (tile.contentId === POTATO_ID) return potatoCapacity(gs);
  if (tile.contentId === 'facility_strawberry') return strawberryCapacity(gs);
  if (tile.contentId === 'facility_pea') return 10 + (hasBook(gs, 'grimoire_pea_double') ? 10 : 0);
  if (tile.contentId === 'facility_hops' && hasBook(gs, 'grimoire_limited_brew')) {
    return Math.max(0, Number(meta.cap) - 6);
  }
  if (Number.isFinite(meta.cap)) return meta.cap;
  return STORAGE_THEORETICAL_CAP;
}

/**
 * 条目化视图：canonical cs.storage + 旧字段适配 + 薯道难公共池聚合。
 * 每项：{ itemId, qty, value?, tags?, legacyKey?, feedKey?, shared? }
 */
export function getEntries(gs, ref) {
  const tile = getTile(gs, ref);
  const meta = storageMetaOf(tile?.contentId);
  if (!tile || !meta) return [];
  const cs = csOf(tile);

  // 薯道难：所有土豆田块共用一份公共池
  if (meta.shared === 'potato' && hasPotatoHardship(gs)) {
    const total = potatoTotalStored(gs);
    return total > 0
      ? [{ itemId: 'item_potato', qty: total, shared: 'potato' }]
      : [];
  }

  // 郁金香：多株独立价值。按「当前结算价值」分组展示 —— 不同价值不可叠放，
  // 同价值才合并为一条（数量 = 该价值株数）。value 用结算值，不是初始价值。
  if (tile.contentId === 'facility_tulip') {
    const values = tulipValues(tile);
    if (!values.length) return [];
    const groups = new Map();
    for (const raw of values) {
      const settled = tulipSettleValueOf(gs, raw, ref);
      let g = groups.get(settled);
      if (!g) {
        g = {
          itemId: 'item_tulip',
          qty: 0,
          value: settled,
          values: [],
          rawValues: [],
          special: 'tulip',
        };
        groups.set(settled, g);
      }
      g.qty += 1;
      g.values.push(settled);
      g.rawValues.push(raw);
    }
    // 高价值在前，方便玩家优先取走
    return [...groups.values()].sort((a, b) => b.value - a.value);
  }
  if (tile.contentId === 'facility_dandelion') {
    const value = Math.max(0, Math.floor(Number(cs.dandelionValue) || 1));
    return [{ itemId: 'item_dandelion', qty: 1, value, special: 'clearTile' }];
  }
  if (tile.contentId === 'facility_ghost_grass') {
    const value = Math.max(0, Math.floor(Number(cs.ghostValue) || 12));
    return [{ itemId: 'item_ghost_grass', qty: 1, value, special: 'clearTile' }];
  }

  const out = [];
  // 1) 条目化新结构
  if (Array.isArray(cs.storage)) {
    for (const e of cs.storage) {
      if (!e || !e.itemId) continue;
      const qty = Math.max(0, Math.floor(Number(e.qty) || 0));
      if (qty <= 0) continue;
      out.push({
        itemId: e.itemId,
        qty,
        value: e.value,
        tags: Array.isArray(e.tags) ? e.tags.slice() : undefined,
        canonical: true,
      });
    }
  }
  // 2) 旧字段适配
  for (const e of meta.entries) {
    let qty = 0;
    if (e.legacyKey) qty = Math.max(0, Math.floor(Number(cs[e.legacyKey]) || 0));
    else if (e.feedKey) qty = Math.max(0, Math.floor(Number(cs.henhouseFeed?.[e.feedKey]) || 0));
    if (qty <= 0) continue;
    // 已有条目化同物品时合并展示（取走仍按各自来源分别回写）
    const same = out.find((x) => x.itemId === e.itemId && !x.shared);
    if (same && same.canonical) {
      same.qty += qty;
      same.legacyQty = qty;
      same.legacyKey = e.legacyKey;
      same.feedKey = e.feedKey;
      continue;
    }
    out.push({
      itemId: e.itemId,
      qty,
      legacyKey: e.legacyKey,
      feedKey: e.feedKey,
      capGroup: e.capGroup,
    });
  }
  return out;
}

/** 当前总储存个数（不含薯道难共享池的跨块重复计数） */
export function totalStored(gs, ref) {
  return getEntries(gs, ref).reduce((sum, e) => sum + e.qty, 0);
}

/** 鸡蛋组数量（鸡舍专用；饲料不计入） */
export function eggStoredTotal(gs, ref) {
  const meta = storageMetaOf(getTile(gs, ref)?.contentId);
  if (!meta?.entries?.some((e) => e.capGroup === 'egg')) return 0;
  return getEntries(gs, ref)
    .filter((e) => meta.entries.find((m) => m.itemId === e.itemId)?.capGroup === 'egg')
    .reduce((sum, e) => sum + e.qty, 0);
}

/** 是否达到该田块的实际上限（草莓「满时取走」以此判定） */
export function isStorageFull(gs, ref) {
  const tile = getTile(gs, ref);
  const meta = storageMetaOf(tile?.contentId);
  if (!meta) return false;
  const cap = capacityOf(gs, ref);
  if (meta.entries?.some((e) => e.capGroup === 'egg')) {
    return eggStoredTotal(gs, ref) >= cap;
  }
  return totalStored(gs, ref) >= cap;
}

/**
 * 查看规则：任何储存类设施 / 田块都可随时打开查看，不再受站位或【压制】限制。
 * （用户 2026-12-05 裁定：查看不设限制，取走时才校验是否合法）
 */
export function canViewStorage(gs, ref) {
  const tile = getTile(gs, ref);
  return !!tile && !!storageMetaOf(tile.contentId);
}

/**
 * 取走特性是否仍生效。
 * 只检查会禁用田块特性的状态：压制；蘑菇在水面且没有《顽强生存力》。
 * 不影响“查看”——查看始终允许。
 */
function storageTakeTraitDisabled(gs, ref) {
  if (isSuppressed(gs, ref)) return true;
  const tile = getTile(gs, ref);
  if (tile?.contentId === 'facility_mushroom'
    && normalizeTerrain(tile.terrain) === 'terrain_water'
    && !hasBook(gs, 'grimoire_tenacity')) return true;
  return false;
}

/** 取走规则的玩家可读文案 */
export function takeRuleTextOf(gs, ref) {
  const meta = storageMetaOf(getTile(gs, ref)?.contentId);
  if (!meta) return '';
  if (meta.takeRule === 'none') return '只有【经过时】自动取走，不能手动取走';
  if (meta.takeRule === 'anytime') return meta.takeTrait ? `${meta.takeTrait}（任意位置可取走）` : '随时可取走';
  if (meta.takeRule === 'full') return `【进入时】储存满 ${capacityOf(gs, ref)} 个后可整条取走（同箱其它产物不受影响）`;
  return '【进入时】站在该格可取走';
}

/** 基础取走限制：没有手动取走特性 / 取走特性失效 / 需要站格但不在该格 */
function baseTakeBlockReasonOf(gs, ref) {
  const tile = getTile(gs, ref);
  const meta = storageMetaOf(tile?.contentId);
  if (!tile || !meta) return '该地块没有储存内容';
  if (meta.takeRule === 'none') return '该田块没有手动取走特性（啤酒花经过时自动收取）';
  if (storageTakeTraitDisabled(gs, ref)) return '田块特性失效：可查看，不可取走';
  if (meta.viewRule !== 'anytime' && !refsEqual(playerRef(gs), ref)) {
    return '需要站在该田块上才能取走';
  }
  return null;
}

/** 当前是否还有至少一个条目可以取走；用于「一键取走」按钮/状态条 */
export function takeBlockReasonOf(gs, ref) {
  const base = baseTakeBlockReasonOf(gs, ref);
  if (base) return base;
  const meta = storageMetaOf(getTile(gs, ref)?.contentId);
  if (meta?.takeRule === 'full' && !isStorageFull(gs, ref)) {
    const hasOther = getEntries(gs, ref).some((e) => !(meta.takeRule === 'full' && e.itemId === 'item_strawberry'));
    if (!hasOther) return '储存未满，暂时无法取走';
  }
  return null;
}

/** 该储存箱当前是否允许取走（站位 / 特性生效 / 草莓满仓等） */
export function canTakeStorage(gs, ref) {
  return takeBlockReasonOf(gs, ref) === null;
}

/** 取走被拒绝时给出明确反馈（打开窗口时不再拦截） */
function notifyTakeBlocked(gs, ref, reason = null) {
  EventBus.emit(GE.TOAST_SHOW, {
    text: reason || takeBlockReasonOf(gs, ref) || '该储存箱暂时无法取走',
    duration: 1800,
  });
}

/** 单个条目的可叠放上限：遵循物品本身规则（此处默认 99） */
export function stackLimitOf(itemId) {
  const def = ITEMS[itemId];
  const n = Number(def?.stackLimit ?? def?.maxStack);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : STORAGE_SLOT_STACK;
}

function notifyTile(gs, ref) {
  if (typeof ref === 'number') EventBus.emit(GE.TILE_UPDATED, { tileIdx: ref });
  else if (isFenceRef(ref)) {
    EventBus.emit(GE.FENCE_TILE_UPDATED, { tileRef: ref, fenceIdx: fenceIdxOf(gs, ref) });
  }
}

function clearTile(gs, ref, tile) {
  if (!tile) return;
  const oldContentId = tile.contentId;
  tile.contentId = null;
  tile.contentState = {};
  tile.states = [];
  EventBus.emit(GE.TILE_CONTENT_CHANGED, {
    tileIdx: typeof ref === 'number' ? ref : undefined,
    tileRef: ref,
    oldContentId,
    newContentId: null,
  });
  syncPumpkin(gs);
  notifyTile(gs, ref);
}

/**
 * 某条目当前允许的取走方式：
 *   'none'    完全不可取（草莓未满）
 *   'allOnly' 只能整条取走（草莓已满 → 仅 Ctrl+左键 / 一键取走）
 *   'normal'  左键 1 / 右键一半 / Ctrl 全部
 */
export function takeModeOf(gs, ref, entry) {
  if (!entry || !canViewStorage(gs, ref)) return 'none';
  const meta = storageMetaOf(getTile(gs, ref)?.contentId);
  if (!meta || meta.takeRule === 'none' || storageTakeTraitDisabled(gs, ref)) return 'none';
  if (meta.takeRule === 'full' && entry.itemId === 'item_strawberry') {
    return isStorageFull(gs, ref) ? 'allOnly' : 'none';
  }
  // 站位等合法性不在这里禁用：点击取走时由 takeEntry 统一提示
  return 'normal';
}

/**
 * 从储存箱取走某个条目。
 * @param {object} gs
 * @param {number|object} ref
 * @param {object} entry getEntries() 返回的条目
 * @param {number} qty
 * @returns {number} 实际取走数量
 */
export function takeEntry(gs, ref, entry, qty) {
  if (!entry || !canViewStorage(gs, ref)) return 0;
  const tile = getTile(gs, ref);
  if (!tile) return 0;
  // 基础合法性：站位 / 取走特性是否失效 / 该田块有没有手动取走特性
  const baseBlock = baseTakeBlockReasonOf(gs, ref);
  if (baseBlock) { notifyTakeBlocked(gs, ref, baseBlock); return 0; }
  const meta = storageMetaOf(tile.contentId);
  // 草莓等「满时取走」条目单独判定；同箱其它产物不受影响
  if (meta?.takeRule === 'full' && entry.itemId === 'item_strawberry' && !isStorageFull(gs, ref)) {
    notifyTakeBlocked(gs, ref, '储存未满，暂时无法取走');
    return 0;
  }

  let n = Math.max(0, Math.floor(Number(qty) || 0));
  if (n <= 0) return 0;

  // 郁金香：多株独立价值，按条目指定的价值逐株取走（左键 1 / 右键一半 / Ctrl 全部）
  if (entry.special === 'tulip') {
    const all = tulipValues(tile);
    const wanted = Array.isArray(entry.rawValues) ? entry.rawValues.slice() : null;
    const takeN = Math.min(n, wanted ? wanted.length : all.length);
    let picked = 0;
    let itemSum = 0;
    let debt = 0;
    for (let i = 0; i < takeN; i++) {
      const r = pickTulip(gs, tile, {
        ref, silent: true, rawValue: wanted ? wanted[i] : undefined,
      });
      if (!r || r.settled === undefined || r.remain === undefined) break;
      picked += 1;
      itemSum += r.itemValue;
      debt += r.debt;
    }
    if (picked > 0) {
      EventBus.emit(GE.INVENTORY_CHANGE);
      notifyTile(gs, ref);
      EventBus.emit(GE.TOAST_SHOW, {
        text: debt > 0
          ? `🌷 取走 ${picked} 株郁金香，扣除 ${debt} 金币`
          : `🌷 取走 ${picked} 株郁金香（价值合计 ${itemSum}）`,
        duration: 2000,
      });
    }
    return picked;
  }
  // 蒲公英 / 幽怜草：单件实例价值，取走即清空田块
  if (entry.special === 'clearTile') {
    InventorySystem.addItem(gs, entry.itemId, 1, { value: entry.value });
    // 北境之旅：蒲公英价值 >= 50 时，采摘后获得随机 2 个收藏品
    if (tile.contentId === 'facility_dandelion' && hasBook(gs, 'grimoire_northern_journey')
        && Number(entry.value) >= 50) {
      const picks = drawFromPool('POOL-03', 2, { gs });
      for (const p of picks) InventorySystem.addItem(gs, p.id, 1);
      EventBus.emit(GE.TOAST_SHOW, { text: '🌼 北境之旅：获得 2 个收藏品', duration: 1800 });
    }
    clearTile(gs, ref, tile);
    EventBus.emit(GE.INVENTORY_CHANGE);
    return 1;
  }

  // 薯道难公共池
  if (entry.shared === 'potato') {
    const { actual } = harvestPotato(gs, ref, n);
    return actual;
  }

  n = Math.min(n, entry.qty);
  if (n <= 0) return 0;

  // 草莓：满仓才可取，而且只能整条取走（Ctrl+左键 / 一键取走）
  if (meta?.takeRule === 'full' && entry.itemId === 'item_strawberry') {
    if (!isStorageFull(gs, ref)) return 0;
    if (n < entry.qty) return 0;
  }

  const cs = csOf(tile);
  let remain = n;
  // 1) 条目化结构
  if (Array.isArray(cs.storage)) {
    for (const e of cs.storage) {
      if (remain <= 0) break;
      if (e.itemId !== entry.itemId || Number(e.qty) <= 0) continue;
      const take = Math.min(Math.floor(Number(e.qty) || 0), remain);
      e.qty = Number(e.qty) - take;
      remain -= take;
    }
    cs.storage = cs.storage.filter((e) => e && Number(e.qty) > 0);
  }
  // 2) 旧字段回写
  if (remain > 0) {
    if (entry.legacyKey) {
      const have = Math.max(0, Math.floor(Number(cs[entry.legacyKey]) || 0));
      const take = Math.min(have, remain);
      cs[entry.legacyKey] = have - take;
      remain -= take;
    } else if (entry.feedKey) {
      const fed = cs.henhouseFeed || (cs.henhouseFeed = {});
      const have = Math.max(0, Math.floor(Number(fed[entry.feedKey]) || 0));
      const take = Math.min(have, remain);
      fed[entry.feedKey] = have - take;
      remain -= take;
    } else {
      // 条目化同物品还有剩余（未标记 canonical 的合并条目）
      const targetMeta = meta?.entries?.find((m) => m.itemId === entry.itemId);
      if (targetMeta?.legacyKey) {
        const have = Math.max(0, Math.floor(Number(cs[targetMeta.legacyKey]) || 0));
        const take = Math.min(have, remain);
        cs[targetMeta.legacyKey] = have - take;
        remain -= take;
      }
    }
  }

  const actual = n - remain;
  if (actual <= 0) return 0;

  // 草莓：每颗都有独立产出日；取走时同步删除时间戳（取走=腐烂计时结束）
  if (entry.itemId === 'item_strawberry' && Array.isArray(cs.strawberryTimes)) {
    cs.strawberryTimes = cs.strawberryTimes.slice(actual);
  }

  // 星光点点：每颗蓝星果 3% 概率获得 1 个蓝星果田块（直接进背包，不视为产出）
  if (tile.contentId === 'facility_blue_star_fruit' && hasBook(gs, 'grimoire_starlight')) {
    for (let i = 0; i < actual; i++) {
      if (Math.random() < 0.03) InventorySystem.addItem(gs, 'facility_blue_star_fruit', 1);
    }
  }

  // 带实例价值的条目按单价入库；其余走原产出/储存口径
  if (entry.value !== undefined && entry.value !== null) {
    InventorySystem.addItem(gs, entry.itemId, actual, { value: entry.value });
  } else {
    takeStoredToBag(gs, ref, entry.itemId, actual);
  }
  // 并蒂：取走草莓时自动取走全部相连草莓田块的草莓（相连格绕过满仓/压制）
  if (tile.contentId === 'facility_strawberry' && entry.itemId === 'item_strawberry') {
    takeConnectedStrawberries(gs, ref);
  }
  syncPumpkin(gs);
  if (meta?.effectOnTake === 'blueBreath') syncBlueBreath(gs);
  EventBus.emit(GE.INVENTORY_CHANGE);

  // 南瓜等「取完即消失」的田块
  if (meta?.destroyOnEmpty && totalStored(gs, ref) <= 0) {
    clearTile(gs, ref, tile);
  } else {
    notifyTile(gs, ref);
  }
  return actual;
}

/** 一键取走：按规则逐项尝试；规则不允许的条目不会被取走，其它条目照常取走 */
export function takeAll(gs, ref) {
  if (!canViewStorage(gs, ref)) return 0;
  const block = takeBlockReasonOf(gs, ref);
  if (block) { notifyTakeBlocked(gs, ref, block); return 0; }
  const entries = getEntries(gs, ref);
  let total = 0;
  for (const e of entries) {
    total += takeEntry(gs, ref, e, e.qty);
  }
  return total;
}

export const StorageSystem = {
  STORAGE_SLOTS,
  STORAGE_SLOT_STACK,
  STORAGE_THEORETICAL_CAP,
  STORAGE_META,
  storageMetaOf,
  isStorageContent,
  theoreticalCapacity,
  capacityOf,
  getEntries,
  totalStored,
  eggStoredTotal,
  isStorageFull,
  canViewStorage,
  canTakeStorage,
  takeModeOf,
  stackLimitOf,
  takeEntry,
  takeAll,
};

export default StorageSystem;
