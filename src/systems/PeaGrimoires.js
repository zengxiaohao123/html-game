// src/systems/PeaGrimoires.js
// 豌豆本批魔导书：射手（发射投射物）、双发（上限+10、数量+1）、杂交（随机变体）。
import { hasBook } from './GrimoireUtil.js';
import { spawnPea } from './ProjectileSystem.js';
import { getTile } from '../core/TileAccess.js';
import { takeStoredToBag, produce, CHANNEL } from './ProduceSystem.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';

export const PEA_ID = 'facility_pea';
export const PEA_BASE_CAP = 10;

export const PEA_VARIANTS = {
  pea: { itemId: 'item_pea', projectile: 'pea', chance: 0.40 },
  fire: { itemId: 'item_fire_pea', projectile: 'fire', chance: 0.15 },
  ice: { itemId: 'item_ice_pea', projectile: 'ice', chance: 0.15 },
  thunder: { itemId: 'item_thunder_pea', projectile: 'thunder', chance: 0.15 },
  giant: { itemId: 'item_giant_pea', projectile: 'giant', chance: 0.15 },
};

export function peaCapacity(gs) {
  return PEA_BASE_CAP + (hasBook(gs, 'grimoire_pea_double') ? 10 : 0);
}

export function rollPeaVariant(gs) {
  if (!hasBook(gs, 'grimoire_hybrid_pea')) return 'pea';
  const r = Math.random();
  let acc = 0;
  for (const key of ['pea', 'fire', 'ice', 'thunder', 'giant']) {
    acc += PEA_VARIANTS[key].chance;
    if (r <= acc) return key;
  }
  return 'giant';
}

/** 储存豌豆（所有变体共用上限；旧字段 peaStored 视为 item_pea 存量） */
export function addPeaToStorage(gs, tile, itemId, qty, cap) {
  const cs = tile.contentState || (tile.contentState = {});
  let total = Math.max(0, Math.floor(Number(cs.peaStored) || 0));
  if (Array.isArray(cs.storage)) {
    for (const e of cs.storage) {
      if (e?.itemId && (e.itemId === 'item_pea' || e.itemId.endsWith('_pea'))) total += Math.max(0, Math.floor(Number(e.qty) || 0));
    }
  }
  const canAdd = Math.max(0, cap - total);
  const add = Math.min(canAdd, qty);
  if (add <= 0) return 0;
  if (itemId === 'item_pea') {
    cs.peaStored = Math.max(0, Number(cs.peaStored) || 0) + add;
  } else {
    if (!Array.isArray(cs.storage)) cs.storage = [];
    const e = cs.storage.find((x) => x?.itemId === itemId);
    if (e) e.qty = Math.max(0, Number(e.qty) || 0) + add;
    else cs.storage.push({ itemId, qty: add });
  }
  return add;
}

export function storedPeaTotal(tile) {
  const cs = tile?.contentState || {};
  let total = Math.max(0, Math.floor(Number(cs.peaStored) || 0));
  if (Array.isArray(cs.storage)) {
    for (const e of cs.storage) {
      if (e?.itemId && (e.itemId === 'item_pea' || e.itemId.endsWith('_pea'))) total += Math.max(0, Math.floor(Number(e.qty) || 0));
    }
  }
  return total;
}

/** 【使用技能时】一次豌豆田块事件：产出 N 个同种豌豆，并由射手发射 N 个同种投射物 */
export function triggerPeaField(gs, ref, tile) {
  const cap = peaCapacity(gs);
  const double = hasBook(gs, 'grimoire_pea_double');
  const count = double ? 2 : 1;
  const variant = rollPeaVariant(gs);
  const itemId = PEA_VARIANTS[variant].itemId;

  // 投射物：储存满也照常发射
  if (hasBook(gs, 'grimoire_pea_shooter')) {
    spawnPea(gs, ref, count, PEA_VARIANTS[variant].projectile);
  }

  // 物品产出（一次事件，N 个同种）
  const added = produce(gs, {
    ref, itemId, qty: count, channel: CHANNEL.STORE,
    apply: (k) => addPeaToStorage(gs, tile, itemId, k, cap),
  });
  return { variant, itemId, count, added };
}

/** 受祝福：自动取走全部豌豆（含所有变体） */
export function harvestAllPeas(gs, ref) {
  const tile = getTile(gs, ref);
  if (!tile) return 0;
  const cs = tile.contentState || {};
  let total = 0;
  const legacy = Math.max(0, Math.floor(Number(cs.peaStored) || 0));
  if (legacy > 0) {
    takeStoredToBag(gs, ref, 'item_pea', legacy);
    cs.peaStored = 0;
    total += legacy;
  }
  if (Array.isArray(cs.storage)) {
    for (const e of cs.storage) {
      if (!e?.itemId || !(e.itemId === 'item_pea' || e.itemId.endsWith('_pea'))) continue;
      const q = Math.max(0, Math.floor(Number(e.qty) || 0));
      if (q <= 0) continue;
      takeStoredToBag(gs, ref, e.itemId, q);
      e.qty = 0;
      total += q;
    }
    cs.storage = cs.storage.filter((e) => e && Number(e.qty) > 0);
  }
  if (total > 0) EventBus.emit(GE.INVENTORY_CHANGE);
  return total;
}

export const PeaGrimoires = {
  PEA_ID,
  PEA_BASE_CAP,
  PEA_VARIANTS,
  peaCapacity,
  rollPeaVariant,
  addPeaToStorage,
  storedPeaTotal,
  triggerPeaField,
  harvestAllPeas,
};
export default PeaGrimoires;
