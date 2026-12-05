// src/data/fields/mushroom.js
// 蘑菇田块（FAC-022）
// 【每一日开始时】储存蘑菇*2（至多6）。储存超出上限时向相邻空地块扩散1个蘑菇田块
// 【进入时】可以取走储存的蘑菇
// 【受祝福时】储存蘑菇*5。储存超出上限扩散
// 蘑菇田块所在地块地形为水面时，其余所有特性失效
//
// 扩散口径：目标必须是外圈地块（小径不算）且地块内容为空；多个候选随机 1 个；
//           一次超上限只扩散 1 块，多余丢弃。
//           储存已满（本次一个都存不进）不产出、【产出时】不触发；但可直接扩散一次。
//           只有本次真的存入了一部分、且总量超过上限时，才算「溢出」并扩散。
//           扩散生成的田块与「一手放置」完全等同：同一条 onPlace 初始化 + 同一套地块标识，
//           扩建时随地块对象一起重映射（不得因扩建消失）。

import { HookDispatcher } from '../../core/HookDispatcher.js';
import { EventBus } from '../../core/EventBus.js';
import { GE } from '../../core/GameEvents.js';
import { Random } from '../../core/Random.js';
import { getTile, isOuterRef, neighborRefs } from '../../core/TileAccess.js';
import { normalizeTerrain } from '../terrains.js';
import { produce, CHANNEL, hasProduceBonus, grantProduceBonus, SUNFLOWER_ID } from '../../systems/ProduceSystem.js';
import { hasBook } from '../../systems/GrimoireUtil.js';
import { isSuppressed } from '../../systems/SuppressSystem.js';
import { gainVehicle } from '../../systems/VehicleSystem.js';
import {
  defineField, afterStorageChange, eachOwnTile, flagKey, ITEMS, refreshTile, registerSelfHook, stateOf, tileOf, toast,
} from './fieldKit.js';

export const MUSHROOM_ID = 'facility_mushroom';
export const MUSHROOM_MAX = 6;
export const MUSHROOM_DAILY = 2;
export const MUSHROOM_BLESS = 5;

export function mushroomStoredOf(tile) {
  const n = Number(tile?.contentState?.mushroomStored);
  return Number.isFinite(n) ? Math.max(0, Math.min(MUSHROOM_MAX, Math.floor(n))) : 0;
}

export function isWaterTile(tile) {
  return normalizeTerrain(tile?.terrain) === 'terrain_water';
}

/** 储存蘑菇；返回 { added, overflow }（overflow = 本次按上限截断过） */
export function addMushroomStored(tile, n) {
  const cs = stateOf(tile);
  const before = mushroomStoredOf(tile);
  const raw = before + Math.max(0, Math.floor(n));
  cs.mushroomStored = Math.min(MUSHROOM_MAX, raw);
  return { added: cs.mushroomStored - before, overflow: raw > MUSHROOM_MAX };
}

export const MUSHROOM_VARIANTS = [
  { itemId: 'item_mushroom', chance: 0.40, vehicle: false },
  { itemId: 'item_red_mushroom', chance: 0.40, vehicle: false },
  { itemId: 'item_purple_mushroom', chance: 0.10, vehicle: false },
  { itemId: 'item_walking_mushroom', chance: 0.10, vehicle: true },
];

export function mushroomTotalStored(tile) {
  const cs = tile?.contentState || {};
  let total = Math.max(0, Math.floor(Number(cs.mushroomStored) || 0));
  if (Array.isArray(cs.storage)) {
    for (const e of cs.storage) if (e?.itemId && e.itemId !== 'item_walking_mushroom') total += Math.max(0, Math.floor(Number(e.qty) || 0));
  }
  return total;
}

function addMushroomType(tile, itemId, qty) {
  const cs = stateOf(tile);
  if (itemId === 'item_mushroom') {
    const before = Math.max(0, Math.floor(Number(cs.mushroomStored) || 0));
    const total = mushroomTotalStored(tile);
    const add = Math.min(Math.max(0, qty), Math.max(0, MUSHROOM_MAX - total));
    cs.mushroomStored = before + add;
    return add;
  }
  if (!Array.isArray(cs.storage)) cs.storage = [];
  const total = mushroomTotalStored(tile);
  const add = Math.min(Math.max(0, qty), Math.max(0, MUSHROOM_MAX - total));
  if (add <= 0) return 0;
  const e = cs.storage.find((x) => x?.itemId === itemId);
  if (e) e.qty = Math.max(0, Number(e.qty) || 0) + add;
  else cs.storage.push({ itemId, qty: add });
  return add;
}

function rollMushroomVariant() {
  let r = Math.random();
  for (const v of MUSHROOM_VARIANTS) {
    if (r <= v.chance) return v;
    r -= v.chance;
  }
  return MUSHROOM_VARIANTS[0];
}

/**
 * 异色蘑菇产出：一次产出事件内逐件独立判定；载具不占储存；总体只算 1 次产出。
 * 满储（事件开始时已满）→ 本次不产出，直接尝试扩散一次。
 */
export function growMixedMushrooms(gs, ref, tile, amount) {
  if (mushroomTotalStored(tile) >= MUSHROOM_MAX) {
    spreadMushroom(gs, ref);
    return 0;
  }
  let qty = Math.max(0, Math.floor(amount));
  if (hasProduceBonus(gs, ref)) qty += 1;
  const legacyOverflow = mushroomTotalStored(tile) + qty > MUSHROOM_MAX;
  const outs = [];
  for (let i = 0; i < qty; i++) outs.push(rollMushroomVariant());
  let storedAdded = 0;
  let vehicles = 0;
  let firstItem = null;
  for (const o of outs) {
    if (o.vehicle) {
      gainVehicle(gs, 'vehicle_walking_mushroom');
      vehicles += 1;
      firstItem = firstItem || o.itemId;
    } else {
      const add = addMushroomType(tile, o.itemId, 1);
      storedAdded += add;
      if (add > 0) firstItem = firstItem || o.itemId;
    }
  }
  const produced = storedAdded + vehicles;
  if (produced > 0) {
    HookDispatcher.fire('onProduce', { gs, ref, itemId: firstItem || 'item_mushroom', qty: produced, channel: CHANNEL.STORE });
    if (legacyOverflow && storedAdded > 0) spreadMushroom(gs, ref);
    // 向日葵【产出时】10% 递归
    if (Random.chance(0.10)) produce(gs, { ref, itemId: SUNFLOWER_ID, qty: 1 });
    if (vehicles > 0) toast(`🍄 会走路的蘑菇 ×${vehicles} 已进入载具页面`, 2200);
  }
  afterStorageChange(gs, ref);
  return produced;
}

/** 向相邻（4 方向）外圈空地扩散 1 个蘑菇田块 */
export function spreadMushroom(gs, ref) {
  const candidates = [];
  for (const nb of neighborRefs(gs, ref)) {
    if (!isOuterRef(gs, nb)) continue; // 小径格不算扩散目标
    const tile = getTile(gs, nb);      // 以地块位置（数组下标）为准，避免旧 idx 失配
    if (tile && !tile.contentId) candidates.push({ tile, ref: nb });
  }
  if (candidates.length === 0) return null;
  const { tile: target, ref: targetRef } = Random.pick(candidates);
  target.contentId = MUSHROOM_ID;
  target.contentState = {};
  target.states = [];
  target.dailyFlags = {};
  // 与 BuildSystem.placeContent 同一条初始化链路：扩散出的田块与手放田块完全等同
  HookDispatcher.fire('onPlace', { gs, tileIdx: targetRef, tileRef: targetRef, contentId: MUSHROOM_ID });
  EventBus.emit(GE.TILE_CONTENT_CHANGED, {
    tileIdx: targetRef, tileRef: targetRef, newContentId: MUSHROOM_ID, oldContentId: null,
  });
  EventBus.emit(GE.TOAST_SHOW, {
    text: `🍄 蘑菇田块向相邻空地扩散了 1 个（${ITEMS[MUSHROOM_ID]?.name || '蘑菇田块'}）`, duration: 2400,
  });
  return target;
}

export const MushroomField = defineField({
  id: MUSHROOM_ID,
  emoji: '🍄',
  value: 8,

  register() {
    HookDispatcher.register('onPlace', ({ gs, tileIdx, tileRef, contentId }) => {
      if (contentId !== this.id) return;
      const tile = tileOf(gs, tileRef ?? tileIdx);
      if (tile) stateOf(tile).mushroomStored = mushroomStoredOf(tile);
      // 快速适应力：【放置时】储存蘑菇*2（视为一次产出，可触发异色/产出时）
      // 这是特性，不是魔导书直接效果：田块被【压制】时不触发。
      if (tile && hasBook(gs, 'grimoire_quick_adapt') && !isSuppressed(gs, tileRef ?? tileIdx)) {
        const ref = tileRef ?? tileIdx;
        if (hasBook(gs, 'grimoire_color_mushroom')) growMixedMushrooms(gs, ref, tile, 2);
        else {
          produce(gs, {
            ref, itemId: 'item_mushroom', qty: 2, channel: CHANNEL.STORE,
            apply: (k) => addMushroomStored(tile, k).added,
          });
        }
      }
    }, this);

    const grow = (amount, hook) => ({ gs }) => {
      eachOwnTile(gs, this.id, (ref, tile) => {
        if (isWaterTile(tile) && !hasBook(gs, 'grimoire_tenacity')) return; // 水面：其余所有特性失效（顽强生存力无视地形）
        if (hasBook(gs, 'grimoire_color_mushroom')) {
          const key = flagKey(this.id, hook);
          if (tile.dailyFlags?.[key]) return;
          if (tile.dailyFlags) tile.dailyFlags[key] = true;
          growMixedMushrooms(gs, ref, tile, amount);
          return;
        }
        let overflow = false;
        let added = 0;
        const wasFull = mushroomTotalStored(tile) >= MUSHROOM_MAX;
        produce(gs, {
          ref, itemId: 'item_mushroom', qty: amount, channel: CHANNEL.STORE,
          apply: (k) => {
            const r = addMushroomStored(tile, k);
            if (r.overflow) overflow = true;
            added += r.added;
            return r.added;
          },
        });
        // 已满：本次不产出，但可直接扩散一次（用户最终口径）
        if ((added > 0 && overflow) || (added === 0 && wasFull)) spreadMushroom(gs, ref);
        afterStorageChange(gs, ref);
      });
    };

    HookDispatcher.register('onDailyStart', grow(MUSHROOM_DAILY, 'dailyStart'), this);

    registerSelfHook('onBlessed', this, ({ gs }, ref) => {
      const tile = tileOf(gs, ref);
      if (!tile || (isWaterTile(tile) && !hasBook(gs, 'grimoire_tenacity'))) return;
      if (hasBook(gs, 'grimoire_color_mushroom')) {
        growMixedMushrooms(gs, ref, tile, MUSHROOM_BLESS);
        toast(`✨ 储存蘑菇（${mushroomTotalStored(tile)}/${MUSHROOM_MAX}）`, 2000);
        refreshTile(gs, ref);
        return;
      }
      let overflow = false;
      let added = 0;
      const wasFull = mushroomTotalStored(tile) >= MUSHROOM_MAX;
      produce(gs, {
        ref, itemId: 'item_mushroom', qty: MUSHROOM_BLESS, channel: CHANNEL.STORE,
        apply: (k) => {
          const r = addMushroomStored(tile, k);
          if (r.overflow) overflow = true;
          added += r.added;
          return r.added;
        },
      });
      if ((added > 0 && overflow) || (added === 0 && wasFull)) spreadMushroom(gs, ref);
      afterStorageChange(gs, ref);
      toast(`✨ 储存蘑菇（${mushroomStoredOf(tile)}/${MUSHROOM_MAX}）`, 2000);
      refreshTile(gs, ref);
    });
  },
});
