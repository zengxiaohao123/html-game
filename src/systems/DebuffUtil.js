// src/systems/DebuffUtil.js
// 普通 debuff 的批量解除（幽怜草「降生」等）。特殊 debuff 明确排除。
import { getBuff } from '../data/buffs.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { clearSuppression } from './SuppressSystem.js';

export function isSpecialBuff(buff) {
  if (!buff) return false;
  if (buff.special === true) return true;
  return getBuff(buff.id)?.special === true;
}

export function isDebuffInstance(buff) {
  if (!buff) return false;
  return buff.type === 'debuff' || getBuff(buff.id)?.type === 'debuff';
}

/** 清除角色身上的普通 debuff（不动特殊 debuff） */
export function clearPlayerDebuffs(gs) {
  if (!gs || !Array.isArray(gs.activeBuffs)) return 0;
  const before = gs.activeBuffs.length;
  const removed = gs.activeBuffs.filter((b) => isDebuffInstance(b) && !isSpecialBuff(b));
  gs.activeBuffs = gs.activeBuffs.filter((b) => !(isDebuffInstance(b) && !isSpecialBuff(b)));
  for (const b of removed) EventBus.emit(GE.BUFF_REMOVED, { buffId: b.id, expired: false });
  return removed.length;
}

/** 清除地块上的普通 debuff（含【压制】与 tile.states 中的 debuff） */
export function clearTileDebuffs(gs, tile, ref = null) {
  if (!tile) return 0;
  let n = 0;
  if (tile.contentState && (tile.contentState.suppressUntilDay || tile.contentState.suppressTurns)) {
    clearSuppression(tile);
    n += 1;
  }
  if (Array.isArray(tile.states)) {
    const keep = [];
    for (const s of tile.states) {
      const b = typeof s === 'string' ? { id: s } : s;
      if (!b) continue;
      const special = b.special === true || getBuff(b.id)?.special === true;
      const debuff = b.type === 'debuff' || getBuff(b.id)?.type === 'debuff' || b.id === 'suppressed';
      if (debuff && !special) { n += 1; continue; }
      keep.push(s);
    }
    tile.states = keep;
  }
  if (n > 0) EventBus.emit(GE.TILE_UPDATED, { tileIdx: typeof ref === 'number' ? ref : undefined });
  return n;
}

export const DebuffUtil = { isSpecialBuff, isDebuffInstance, clearPlayerDebuffs, clearTileDebuffs };
export default DebuffUtil;
