// src/systems/GrimoireImmunity.js
// 【快乐的南瓜】：南瓜田块及其相邻田块免疫新增 debuff（特殊 debuff 会点名，默认不免疫）。
import { getTile, neighborRefs } from '../core/TileAccess.js';
import { hasBook } from './GrimoireUtil.js';

const PUMPKIN_IDS = new Set(['facility_pumpkin', 'facility_fool']);

export function isPumpkinKind(contentId) {
  return PUMPKIN_IDS.has(contentId);
}

/**
 * 地块是否免疫某个新增 debuff。
 * @param {object} gs
 * @param {*} ref
 * @param {{special?:boolean}} [opts]
 */
export function isTileDebuffImmune(gs, ref, opts = {}) {
  if (opts.special) return false;
  if (!hasBook(gs, 'grimoire_happy_pumpkin')) return false;
  const tile = getTile(gs, ref);
  if (!tile) return false;
  if (isPumpkinKind(tile.contentId)) return true;
  for (const nb of neighborRefs(gs, ref)) {
    const nt = getTile(gs, nb);
    if (nt && isPumpkinKind(nt.contentId)) return true;
  }
  return false;
}

export const GrimoireImmunity = { isPumpkinKind, isTileDebuffImmune };
export default GrimoireImmunity;
