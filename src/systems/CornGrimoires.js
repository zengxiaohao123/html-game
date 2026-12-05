// src/systems/CornGrimoires.js
// 玉米本批魔导书：微妙的平衡（生物超出上限 → 玉米特性全失效）、玉米加农炮（功能选项）。
import { HookDispatcher } from '../core/HookDispatcher.js';
import { contentEntries, getTile } from '../core/TileAccess.js';
import { countCreatures } from './CapacitySystem.js';
import { hasBook, grantItem } from './GrimoireUtil.js';
import { countItem, removeItem } from './InventorySystem.js';
import { explodeAt } from './ProjectileSystem.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';

export const CORN_ID = 'facility_corn';
export const CORN_CANNON_CD = 10;
export const CORN_CANNON_COST = 3;

/** 微妙的平衡：任意生物数量 > 容量上限 → 玉米田块所有特性失效 */
export function cornTraitsFailed(gs) {
  if (!hasBook(gs, 'grimoire_delicate_balance')) return false;
  const cap = gs.capacity || {};
  const count = countCreatures(gs);
  return count.friendly > (cap.friendly || 0)
    || count.danger > (cap.danger || 0)
    || count.extreme > (cap.extreme || 0);
}

export function cornCannonReady(gs, ref) {
  const tile = getTile(gs, ref);
  if (tile?.contentId !== CORN_ID) return false;
  if (!hasBook(gs, 'grimoire_corn_cannon')) return false;
  const cd = Number(tile.contentState?.cornCannonCd) || 0;
  return cd <= 0 && countItem(gs, 'item_corn') >= CORN_CANNON_COST;
}

export function fireCornCannon(gs, ref, x, y) {
  const tile = getTile(gs, ref);
  if (!tile || tile.contentId !== CORN_ID) return null;
  if (!hasBook(gs, 'grimoire_corn_cannon')) return null;
  const cs = tile.contentState || (tile.contentState = {});
  if ((Number(cs.cornCannonCd) || 0) > 0) return null;
  if (countItem(gs, 'item_corn') < CORN_CANNON_COST) return null;
  removeItem(gs, 'item_corn', CORN_CANNON_COST);
  cs.cornCannonCd = CORN_CANNON_CD;
  EventBus.emit(GE.TILE_UPDATED, { tileIdx: typeof ref === 'number' ? ref : undefined });
  return explodeAt(gs, { x, y, radius: 0.75, damage: 60, element: 'fire', source: 'corn_cannon', sourceRef: ref });
}

export function tickCornCannons(gs) {
  for (const { tile } of contentEntries(gs)) {
    if (tile?.contentId !== CORN_ID) continue;
    const cs = tile.contentState;
    if (cs && Number(cs.cornCannonCd) > 0) cs.cornCannonCd -= 1;
  }
}

export function registerCornGrimoires() {
  HookDispatcher.register('onTurnStart', ({ gs }) => {
    if (!hasBook(gs, 'grimoire_corn_cannon')) return;
    tickCornCannons(gs);
  });
}

export const CornGrimoires = {
  CORN_ID,
  cornTraitsFailed,
  cornCannonReady,
  fireCornCannon,
  tickCornCannons,
  registerCornGrimoires,
};
export default CornGrimoires;
