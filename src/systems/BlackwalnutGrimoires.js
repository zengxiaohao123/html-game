// src/systems/BlackwalnutGrimoires.js
// 黑胡桃本批魔导书：独裁（相连互相压制 + 产量+3 在田块文件）、审判（压制 2 格）、赦免（功能选项）。
import { HookDispatcher } from '../core/HookDispatcher.js';
import { getTile } from '../core/TileAccess.js';
import { getGold, addGold } from './GoldSystem.js';
import { hasBook } from './GrimoireUtil.js';
import { clearSuppression } from './SuppressSystem.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';

export const BLACKWALNUT_ID = 'facility_blackberry';
export const PARDON_COST = 16;
export const PARDON_CD_DAYS = 4;

export function pardonRemainingDays(gs, ref) {
  const tile = getTile(gs, ref);
  const ready = Number(tile?.contentState?.pardonReadyDay) || 0;
  if (!ready) return 0;
  return Math.max(0, ready - gs.day);
}

export function pardonReady(gs, ref) {
  const tile = getTile(gs, ref);
  if (tile?.contentId !== BLACKWALNUT_ID) return false;
  if (!hasBook(gs, 'grimoire_pardon')) return false;
  if (pardonRemainingDays(gs, ref) > 0) return false;
  return getGold(gs) >= PARDON_COST;
}

/** 赦免：不视为玩家祈福一次；可以触发本田块所有【受祝福时】类特性 */
export function pardonBlackberry(gs, ref) {
  const tile = getTile(gs, ref);
  if (!tile || tile.contentId !== BLACKWALNUT_ID) return false;
  if (!hasBook(gs, 'grimoire_pardon')) return false;
  if (pardonRemainingDays(gs, ref) > 0) return false;
  if (getGold(gs) < PARDON_COST) return false;
  addGold(gs, -PARDON_COST, 'pardon');
  const cs = tile.contentState || (tile.contentState = {});
  cs.pardonReadyDay = gs.day + PARDON_CD_DAYS; // 使用当日为第1天；次日显示剩余3天
  // 被压制时功能仍可用：先临时解除自身压制，确保【受祝福时】能结算
  clearSuppression(tile);
  HookDispatcher.fire('onBlessed', { gs, tileIdx: ref, tileRef: ref, notPrayer: true, pardon: true });
  EventBus.emit(GE.TILE_UPDATED, { tileIdx: typeof ref === 'number' ? ref : undefined });
  EventBus.emit(GE.TOAST_SHOW, { text: '✝️ 赦免：已触发本田块【受祝福时】特性', duration: 2200 });
  return true;
}

export const BlackwalnutGrimoires = {
  BLACKWALNUT_ID,
  PARDON_COST,
  PARDON_CD_DAYS,
  pardonRemainingDays,
  pardonReady,
  pardonBlackberry,
};
export default BlackwalnutGrimoires;
