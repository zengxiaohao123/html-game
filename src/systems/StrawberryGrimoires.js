// src/systems/StrawberryGrimoires.js
// 草莓本批魔导书：鲜甜（腐烂时间戳）、双星（双块日初 ×2）、并蒂（上限+3、相连整取）。
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { contentEntries, getTile } from '../core/TileAccess.js';
import { isSuppressed } from './SuppressSystem.js';
import { connectedFields, componentsOfSize } from './FieldLinks.js';
import { hasBook } from './GrimoireUtil.js';
import { produce, CHANNEL, takeStoredToBag } from './ProduceSystem.js';
import { syncPumpkin } from './PassiveItemSystem.js';

export const STRAWBERRY_ID = 'facility_strawberry';
export const STRAWBERRY_BASE_CAP = 5;
export const STRAWBERRY_ROT_DAYS = 10;

export function strawberryCapacity(gs) {
  return STRAWBERRY_BASE_CAP + (hasBook(gs, 'grimoire_twinlotus') ? 3 : 0);
}

/** 产出时记录每颗草莓的产出日（当天=第1天） */
export function recordStrawberryProduction(gs, ref, qty) {
  if (!qty || qty <= 0) return;
  const tile = getTile(gs, ref);
  if (tile?.contentId !== STRAWBERRY_ID) return;
  const cs = tile.contentState || (tile.contentState = {});
  if (!Array.isArray(cs.strawberryTimes)) cs.strawberryTimes = [];
  for (let i = 0; i < qty; i++) cs.strawberryTimes.push(gs.day);
  const cap = strawberryCapacity(gs);
  if (cs.strawberryTimes.length > cap) cs.strawberryTimes = cs.strawberryTimes.slice(0, cap);
}

/**
 * 日初腐烂结算：产出日为第 1 天，第 11 天开始（gs.day - t >= 10）消失。
 * 特性失效不停止计时，因此该函数在日初最先执行，且不看压制。
 */
export function pruneRottenStrawberries(gs) {
  if (!gs) return 0;
  let lostTotal = 0;
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile?.contentId !== STRAWBERRY_ID) continue;
    const cs = tile.contentState || (tile.contentState = {});
    const stored = Math.max(0, Math.floor(Number(cs.strawberryStored) || 0));
    if (!Array.isArray(cs.strawberryTimes)) {
      // 旧存档没有时间戳：把现有存量视为今天产出，避免读档即腐烂
      cs.strawberryTimes = Array.from({ length: stored }, () => gs.day);
    }
    const before = cs.strawberryTimes.length;
    const kept = cs.strawberryTimes.filter((t) => gs.day - Number(t) < STRAWBERRY_ROT_DAYS);
    if (kept.length !== before) {
      cs.strawberryTimes = kept;
      cs.strawberryStored = kept.length;
      lostTotal += before - kept.length;
      EventBus.emit(GE.TILE_UPDATED, { tileIdx: typeof ref === 'number' ? ref : undefined });
    }
  }
  if (lostTotal > 0) {
    EventBus.emit(GE.TOAST_SHOW, { text: `🍓 ${lostTotal} 颗草莓超过10天，腐烂消失了`, duration: 2000 });
  }
  return lostTotal;
}

/** 双星：恰好 2 块相连的草莓田块，各自日初储存 ×2（每块独立判定压制） */
export function twinStarDaily(gs) {
  if (!hasBook(gs, 'grimoire_twinstar')) return 0;
  const cap = strawberryCapacity(gs);
  let produced = 0;
  for (const comp of componentsOfSize(gs, STRAWBERRY_ID, 2)) {
    for (const { ref, tile } of comp) {
      if (isSuppressed(gs, ref)) continue;
      const cs = tile.contentState || (tile.contentState = {});
      const applied = produce(gs, {
        ref, itemId: 'item_strawberry', qty: 2, channel: CHANNEL.STORE,
        apply: (k) => {
          const before = Math.max(0, Number(cs.strawberryStored) || 0);
          cs.strawberryStored = Math.min(cap, before + k);
          return cs.strawberryStored - before;
        },
      });
      if (applied > 0) {
        recordStrawberryProduction(gs, ref, applied);
        produced += applied;
      }
    }
  }
  if (produced > 0) syncPumpkin(gs);
  return produced;
}

/**
 * 并蒂：取走草莓时自动取走所有相连草莓田块的草莓。
 * 调用前，所选格必须已按普通规则（满仓、未压制）完成取走。
 * 相连格可绕过满仓/压制，全部取走并记录为「取走」。
 */
export function takeConnectedStrawberries(gs, ref) {
  if (!hasBook(gs, 'grimoire_twinlotus')) return 0;
  const comp = connectedFields(gs, ref, STRAWBERRY_ID);
  if (comp.length <= 1) return 0;
  let total = 0;
  for (const { ref: r, tile } of comp) {
    if (String(r) === String(ref)) continue;
    const cs = tile.contentState || {};
    const qty = Math.max(0, Math.floor(Number(cs.strawberryStored) || 0));
    if (qty <= 0) continue;
    takeStoredToBag(gs, r, 'item_strawberry', qty);
    cs.strawberryStored = 0;
    cs.strawberryTimes = [];
    total += qty;
    EventBus.emit(GE.TILE_UPDATED, { tileIdx: typeof r === 'number' ? r : undefined });
  }
  if (total > 0) {
    syncPumpkin(gs);
    EventBus.emit(GE.INVENTORY_CHANGE);
    EventBus.emit(GE.TOAST_SHOW, { text: `🍓 并蒂：额外取走相连草莓 ${total} 颗`, duration: 1800 });
  }
  return total;
}

export const StrawberryGrimoires = {
  STRAWBERRY_ID,
  STRAWBERRY_BASE_CAP,
  STRAWBERRY_ROT_DAYS,
  strawberryCapacity,
  recordStrawberryProduction,
  pruneRottenStrawberries,
  twinStarDaily,
  takeConnectedStrawberries,
};
export default StrawberryGrimoires;
