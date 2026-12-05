// src/systems/StarfruitGrimoires.js
// 杨桃本批魔导书：星心藏黄玉（产出时随机触发5地块特性）、东衔西接（行列>=3成长值+16）、南游北历（buff/debuff成长倍率）。
import { HookDispatcher } from '../core/HookDispatcher.js';
import { contentEntries, getTile, refXY } from '../core/TileAccess.js';
import { ITEMS } from '../data/items.js';
import { isSuppressed } from './SuppressSystem.js';
import { hasBook } from './GrimoireUtil.js';
import { triggerScopedTrait } from './TileTraitTrigger.js';
import { getGold, addGold } from './GoldSystem.js';
import { addStarfruitGrowth } from '../data/fields/starfruit.js';
import { addPumpkinGrowth } from '../data/fields/pumpkin.js';
import { addFoolGrowth } from '../data/fields/fool.js';
import { refreshTile } from '../data/fields/fieldKit.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';

export const STARFRUIT_ID = 'facility_starfruit';
const GROWTH_IDS = new Set([STARFRUIT_ID, 'facility_pumpkin', 'facility_fool']);
const CATS = ['onDailyStart', 'onDailyEnd', 'onEnter', 'onBlessed'];

export function tileHasBuff(gs, tile) {
  const cs = tile?.contentState || {};
  if (cs.helpBuffDay === gs.day) return true;
  return (tile?.states || []).some((s) => s?.type === 'buff');
}

export function tileHasDebuff(gs, ref, tile) {
  if (isSuppressed(gs, ref)) return true;
  return (tile?.states || []).some((s) => s?.type === 'debuff');
}

function categoriesOf(contentId, tile = null) {
  const desc = ITEMS[contentId]?.description || '';
  const cats = new Set();
  for (const c of CATS) {
    const label = c === 'onDailyStart' ? '【每一日开始时】' : c === 'onDailyEnd' ? '【每一日结束时】' : c === 'onEnter' ? '【进入时】' : '【受祝福时】';
    if (desc.includes(label)) cats.add(c);
  }
  const miracleCat = tile?.contentState?.miracleTrait?.category;
  if (miracleCat) cats.add(miracleCat);
  return [...cats];
}

function starRowCounts(gs) {
  const rows = new Map();
  const cols = new Map();
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile?.contentId !== STARFRUIT_ID) continue;
    const p = refXY(gs, ref);
    if (!p) continue;
    const r = Math.floor(p.y);
    const c = Math.floor(p.x);
    rows.set(r, (rows.get(r) || 0) + 1);
    cols.set(c, (cols.get(c) || 0) + 1);
  }
  return { rows, cols };
}

function starRowEligible(gs, ref) {
  const p = refXY(gs, ref);
  if (!p) return false;
  const { rows, cols } = starRowCounts(gs);
  return (rows.get(Math.floor(p.y)) || 0) >= 3 || (cols.get(Math.floor(p.x)) || 0) >= 3;
}

/** 东衔西接：消耗8金币，本行与本列所有有成长值机制的田块 +16 */
export function triggerStarCrossGrowth(gs, srcRef) {
  if (!hasBook(gs, 'grimoire_star_row')) return 0;
  if (isSuppressed(gs, srcRef)) return 0;
  if (!starRowEligible(gs, srcRef)) return 0;
  if (getGold(gs) < 8) return 0;
  addGold(gs, -8);
  const p = refXY(gs, srcRef);
  if (!p) return 0;
  const row = Math.floor(p.y);
  const col = Math.floor(p.x);
  let n = 0;
  for (const { ref, tile } of contentEntries(gs)) {
    if (!GROWTH_IDS.has(tile?.contentId)) continue;
    const q = refXY(gs, ref);
    if (!q) continue;
    if (Math.floor(q.y) !== row && Math.floor(q.x) !== col) continue;
    if (tile.contentId === STARFRUIT_ID) addStarfruitGrowth(gs, ref, tile, 16);
    else if (tile.contentId === 'facility_pumpkin') addPumpkinGrowth(gs, ref, tile, 16);
    else if (tile.contentId === 'facility_fool') addFoolGrowth(gs, ref, tile, 16);
    // 成长值变化后立即刷新该格 UI（否则信息区仍显示旧值，看起来像未生效）
    refreshTile(gs, ref);
    n += 1;
  }
  if (n > 0) EventBus.emit(GE.TOAST_SHOW, { text: `⭐ 东衔西接：${n} 块田块成长值 +16`, duration: 1800 });
  return n;
}

/** 星心藏黄玉：随机 5 个合法地块，各触发一条随机合法类别特性 */
export function triggerStarHeart(gs) {
  const eligible = [];
  for (const { ref, tile } of contentEntries(gs)) {
    if (!tile?.contentId) continue;
    if (isSuppressed(gs, ref)) continue;
    const cats = categoriesOf(tile.contentId, tile);
    if (cats.length) eligible.push({ ref, tile, cats });
  }
  const picks = [];
  const pool = [...eligible];
  for (let i = 0; i < 5 && pool.length; i++) {
    const idx = Math.floor(Math.random() * pool.length);
    picks.push(pool.splice(idx, 1)[0]);
  }
  let n = 0;
  for (const p of picks) {
    const cat = p.cats[Math.floor(Math.random() * p.cats.length)];
    if (triggerScopedTrait(gs, p.ref, cat)) n += 1;
  }
  if (n > 0) EventBus.emit(GE.TOAST_SHOW, { text: `⭐ 星心藏黄玉：触发 ${n} 个地块特性`, duration: 1800 });
  return n;
}

export function registerStarfruitGrimoires() {
  // 东衔西接：【进入时】【受祝福时】
  HookDispatcher.register('onEnter', ({ gs, tileIdx, tileRef }) => {
    const ref = tileRef ?? tileIdx;
    if (getTile(gs, ref)?.contentId === STARFRUIT_ID) triggerStarCrossGrowth(gs, ref);
  });
  HookDispatcher.register('onBlessed', ({ gs, tileIdx, tileRef }) => {
    const ref = tileRef ?? tileIdx;
    if (getTile(gs, ref)?.contentId === STARFRUIT_ID) triggerStarCrossGrowth(gs, ref);
  });

  // 星心藏黄玉：【产出时】（每个杨桃田块每回合限 1 次）
  HookDispatcher.register('onProduce', ({ gs, ref, itemId }) => {
    if (!hasBook(gs, 'grimoire_star_heart')) return;
    if (ref === undefined || ref === null) return;
    const tile = getTile(gs, ref);
    if (tile?.contentId !== STARFRUIT_ID) return;
    if (isSuppressed(gs, ref)) return;
    const cs = tile.contentState || (tile.contentState = {});
    if (Number(cs.starHeartTurn) === gs.turn) return;
    cs.starHeartTurn = gs.turn;
    triggerStarHeart(gs);
  });
}

export const StarfruitGrimoires = {
  STARFRUIT_ID,
  tileHasBuff,
  tileHasDebuff,
  triggerStarCrossGrowth,
  triggerStarHeart,
  registerStarfruitGrimoires,
};
export default StarfruitGrimoires;
