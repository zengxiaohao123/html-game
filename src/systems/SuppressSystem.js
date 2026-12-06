// src/systems/SuppressSystem.js
// 【压制】：禁用该地块所有特性（依据 物品库 词条字典 / 设计文档 v0.6 §16.5）
//
// 施加来源：
//   1. 黑胡桃田块【每一日开始时】压制范围地块（基础 8 格；《审判》改为 2 格曼哈顿、含空地块）
//   2. 酢浆草田块【经过时】本日内压制自身（《再绽放》改为 5 回合）
//   3. 《独裁》：相连黑胡桃互相持续压制（99 回合不断刷新）
// 解除：
//   黑胡桃【受祝福时】立刻清除范围压制，并进入 4 天解除期

import { contentEntries, getTile, neighborRefs8, tileRefKey, refXY } from '../core/TileAccess.js';
import { ITEMS } from '../data/items.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { HookDispatcher } from '../core/HookDispatcher.js';
import { devLog } from '../core/Logger.js';
import { hasBook } from './GrimoireUtil.js';
import { isTileDebuffImmune } from './GrimoireImmunity.js';
import { fieldComponents, refsWithinManhattan } from './FieldLinks.js';

export const BLACKBERRY_ID = 'facility_blackberry';
export const SORREL_ID = 'facility_sorrel';

export function isFieldContent(contentId) {
  return !!contentId && ITEMS[contentId]?.tier2 === '田块';
}

/** 该地块是否处于【压制】（天数制或回合制任一有效即算） */
export function isSuppressed(gs, ref) {
  const tile = getTile(gs, ref);
  const cs = tile?.contentState;
  if (!cs) return false;
  if (typeof cs.suppressUntilDay === 'number' && cs.suppressUntilDay >= gs.day) return true;
  if (typeof cs.suppressTurns === 'number' && cs.suppressTurns > 0) return true;
  return false;
}

/** 本日受过压制的地块记录（过绽放用） */
function recordSuppressedToday(gs, ref, tile) {
  if (!gs || ref === undefined || ref === null) return;
  if (!Array.isArray(gs.sorrelSuppressedToday)) gs.sorrelSuppressedToday = [];
  const key = tileRefKey(ref);
  if (key && !gs.sorrelSuppressedToday.includes(key)) gs.sorrelSuppressedToday.push(key);
}

/**
 * 施加压制。
 * @param {object} tile
 * @param {number|null} day 天数制截止日
 * @param {object|null} gs
 * @param {*} [ref] 地块引用（用于免疫判定和“本日受过压制”记录）
 * @param {{turns?:number, force?:boolean, source?:'blackberry'|'dictator'|'sorrel'}} [opts]
 */
export function suppressTile(tile, day = null, gs = null, ref = undefined, opts = {}) {
  if (!tile) return false;
  if (!opts.force && gs && ref !== undefined && ref !== null && isTileDebuffImmune(gs, ref)) return false;
  const state = tile.contentState || (tile.contentState = {});
  // 黑胡桃《赦免》的 4 天解除期优先级高于任何新的【压制】
  // （其他特性失效途径——如水面规则、玉米失衡——不走本函数，仍然生效）
  if (!opts.force && gs && typeof state.suppressReleaseUntilDay === 'number'
    && state.suppressReleaseUntilDay >= gs.day) return false;
  if (day !== null && day !== undefined) state.suppressUntilDay = day;
  else if (gs) state.suppressUntilDay = gs.day;
  if (opts.turns) state.suppressTurns = Math.max(Number(state.suppressTurns) || 0, opts.turns);
  state.suppressSource = opts.source || state.suppressSource || null;
  if (gs && ref !== undefined && ref !== null) recordSuppressedToday(gs, ref, tile);
  return true;
}

/** 清除压制 */
export function clearSuppression(tile) {
  if (!tile?.contentState) return;
  if ('suppressUntilDay' in tile.contentState) tile.contentState.suppressUntilDay = null;
  if ('suppressTurns' in tile.contentState) tile.contentState.suppressTurns = 0;
  tile.contentState.suppressSource = null;
  if ('dictatorSuppressed' in tile.contentState) tile.contentState.dictatorSuppressed = false;
}

/** 酢浆草【经过时】自压制（《再绽放》→ 5 回合） */
export function suppressSelfToday(gs, ref) {
  const tile = getTile(gs, ref);
  if (!tile) return false;
  if (hasBook(gs, 'grimoire_rebloom')) {
    suppressTile(tile, null, gs, ref, { turns: 5, source: 'sorrel' });
    return true;
  }
  return suppressTile(tile, gs.day, gs, ref, { source: 'sorrel' });
}

/** 回合推进：回合制压制 -1 */
export function tickSuppressionTurns(gs) {
  let changed = false;
  for (const { tile } of contentEntries(gs)) {
    const cs = tile?.contentState;
    if (typeof cs?.suppressTurns !== 'number' || cs.suppressTurns <= 0) continue;
    cs.suppressTurns -= 1;
    if (cs.suppressTurns <= 0) {
      cs.suppressTurns = 0;
      changed = true;
    }
  }
  if (changed) EventBus.emit(GE.TILE_UPDATED);
}

/** 独裁：相连黑胡桃（连通块 >=2）持续压制（含自身），条件解除立刻移除 */
export function syncDictatorSuppression(gs) {
  if (!gs) return 0;
  const book = hasBook(gs, 'grimoire_dictator');
  const comps = fieldComponents(gs, BLACKBERRY_ID).filter((c) => c.length >= 2);
  const inComp = new Set();
  for (const comp of comps) for (const c of comp) inComp.add(tileRefKey(c.ref));

  let applied = 0;
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile?.contentId !== BLACKBERRY_ID) continue;
    const cs = tile.contentState || (tile.contentState = {});
    const should = book && inComp.has(tileRefKey(ref));
    if (should) {
      cs.dictatorSuppressed = true;
      const ok = suppressTile(tile, null, gs, ref, { turns: 99, source: 'dictator' });
      if (ok) applied += 1;
    } else if (cs.dictatorSuppressed) {
      clearSuppression(tile);
    }
  }
  if (applied > 0) EventBus.emit(GE.TILE_UPDATED);
  return applied;
}

/**
 * 日初：黑胡桃重新施加压制（必须在其它田块 onDailyStart 之前调用）
 * 《审判》：2 格曼哈顿距离，对所有地块生效（黑胡桃除外）；基础：周围 8 格田块。
 */
export function applyBlackberrySuppression(gs, opts = {}) {
  const { onlyRef = null } = opts;
  const judgment = hasBook(gs, 'grimoire_judgment');
  let applied = 0;
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile.contentId !== BLACKBERRY_ID) continue;
    // 栅栏 ref 是对象，必须用稳定键比较（String(ref) 全是 [object Object]）
    if (onlyRef !== null && tileRefKey(ref) !== tileRefKey(onlyRef)) continue;
    const state = tile.contentState || {};
    const releaseUntil = state.blackberryReleaseUntilDay;
    if (typeof releaseUntil === 'number' && releaseUntil >= gs.day) continue;
    if (isSuppressed(gs, ref)) continue;

    let targets = [];
    if (judgment) {
      targets = refsWithinManhattan(gs, ref, 2, { includeSelf: false })
        .map((e) => e.ref)
        .filter((r) => getTile(gs, r)?.contentId !== BLACKBERRY_ID);
    } else {
      targets = neighborRefs8(gs, ref).filter((nb) => {
        const nt = getTile(gs, nb);
        return nt && isFieldContent(nt.contentId) && nt.contentId !== BLACKBERRY_ID;
      });
    }
    for (const nb of targets) {
      const nTile = getTile(gs, nb);
      if (!nTile) continue;
      if (suppressTile(nTile, gs.day, gs, nb, { source: 'blackberry' })) applied += 1;
    }
    if (targets.length) {
      devLog.info('[Suppress] blackberry', tileRefKey(ref), '→', targets.map((r) => tileRefKey(r)).join(','));
    }
  }
  if (applied > 0) EventBus.emit(GE.TILE_UPDATED);
  return applied;
}

/**
 * 地块内容变化后重算「黑胡桃来源」的压制：
 *   1) 清掉所有 suppressSource === 'blackberry' 的压制（来源可能已被拆除）；
 *   2) 按当前场上黑胡桃重新施加（审判仍会覆盖新放置的田块）。
 * 这样「相连蓝星果」等田块不会残留已消失来源的旧压制。
 */
export function revalidateBlackberrySuppression(gs) {
  if (!gs) return 0;
  let changed = 0;
  for (const { tile } of contentEntries(gs)) {
    const cs = tile?.contentState;
    if (!cs || cs.suppressSource !== 'blackberry') continue;
    if (typeof cs.suppressUntilDay === 'number') cs.suppressUntilDay = null;
    if (typeof cs.suppressTurns === 'number') cs.suppressTurns = 0;
    cs.suppressSource = null;
    changed += 1;
  }
  const applied = applyBlackberrySuppression(gs);
  if (changed > 0 || applied > 0) EventBus.emit(GE.TILE_UPDATED);
  return changed;
}

/**
 * 黑胡桃【受祝福时】：立刻清除范围压制，并进入解除期（本日 + 接下来 3 日）。
 */
export function releaseBlackberry(gs, ref) {
  const tile = getTile(gs, ref);
  if (!tile) return 0;
  const state = tile.contentState || (tile.contentState = {});
  state.blackberryReleaseUntilDay = gs.day + 3;
  let cleared = 0;
  const judgment = hasBook(gs, 'grimoire_judgment');
  let targets;
  if (judgment) {
    targets = refsWithinManhattan(gs, ref, 2, { includeSelf: false }).map((e) => e.ref);
  } else {
    targets = neighborRefs8(gs, ref).filter((nb) => {
      const nt = getTile(gs, nb);
      return nt && isFieldContent(nt.contentId);
    });
  }
  for (const nb of targets) {
    const nTile = getTile(gs, nb);
    if (!nTile) continue;
    if (isSuppressed(gs, nb)) cleared += 1;
    clearSuppression(nTile);
    // 解除期优先于任何新的【压制】：范围内地块 4 天内不再被压制
    const ncs = nTile.contentState || (nTile.contentState = {});
    const until = Math.max(Number(ncs.suppressReleaseUntilDay) || 0, gs.day + 3);
    ncs.suppressReleaseUntilDay = until;
  }
  return cleared;
}

/** 纯绽放：解除全部酢浆草田块的压制 */
export function clearAllSorrelSuppression(gs) {
  let cleared = 0;
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile?.contentId !== SORREL_ID) continue;
    if (isSuppressed(gs, ref)) cleared += 1;
    clearSuppression(tile);
  }
  return cleared;
}

export const SuppressSystem = {
  BLACKBERRY_ID,
  SORREL_ID,
  isFieldContent,
  isSuppressed,
  suppressTile,
  clearSuppression,
  suppressSelfToday,
  tickSuppressionTurns,
  syncDictatorSuppression,
  applyBlackberrySuppression,
  revalidateBlackberrySuppression,
  releaseBlackberry,
  clearAllSorrelSuppression,
};

// 地块级 hook 守卫：被【压制】的地块，其【进入时】【经过时】【受祝福时】特性统一不结算。
// 覆盖所有地块内容（商店 / 魔法商店 / 帐篷 / 家 / 鸡舍等），不再只对田块生效。
const SUPPRESSED_TILE_HOOKS = new Set(['onEnter', 'onPass', 'onBlessed']);
HookDispatcher.registerFireGuard((hookType, params = {}) => {
  if (!SUPPRESSED_TILE_HOOKS.has(hookType)) return false;
  const gs = params.gs;
  const ref = params.tileRef ?? params.tileIdx;
  if (!gs || ref === undefined || ref === null) return false;
  return isSuppressed(gs, ref);
});
