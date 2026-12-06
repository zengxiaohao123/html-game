// src/systems/VioletGrimoires.js
// 紫罗兰本批魔导书：三种香气（经过时金币/紫罗兰、消耗金币价值+4、生物削弱+残留3天）。
import { HookDispatcher } from '../core/HookDispatcher.js';
import { getTile, refXY } from '../core/TileAccess.js';
import { hasBook, grantGold, grantItem } from './GrimoireUtil.js';
import { getGold, addGold } from './GoldSystem.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { tileInVioletAura, violetPerfumeBooks } from './AllyBonusSystem.js';
import { isSuppressed } from './SuppressSystem.js';
import { recordDandelionValueGain } from '../data/fields/dandelion.js';
import { bumpTulipValues } from './TulipSystem.js';

const VALUE_FIELDS = new Set(['facility_tulip', 'facility_dandelion', 'facility_ghost_grass']);

/**
 * 香气范围内的临时特性（给 InfoPanel 展示）。
 * 作用对象是「地块」（含其地块内容：田块/设施/资源/技能），空地块同样生效。
 * @param {string|undefined} contentId 目标地块当前内容；缺省时实时读取
 */
export function violetTempTraitsFor(gs, ref, contentId) {
  if (!tileInVioletAura(gs, ref)) return [];
  const cid = contentId !== undefined ? contentId : (getTile(gs, ref)?.contentId || null);
  const books = violetPerfumeBooks(gs);
  const out = [];
  // 薄暮庭院：对范围内的所有非紫罗兰地块生效（含设施/资源/技能/空地块）
  if (books.includes('courtyard')) out.push('【经过时】获得金币1，并有20%概率获得紫罗兰1');
  // 永恒忠贞：只授予「价值类田块」，其它地块内容不受此香气特性
  if (books.includes('loyalty') && VALUE_FIELDS.has(cid)) {
    out.push('【经过时】消耗1金币，使作物价值+4');
  }
  return out;
}

function bumpValue(gs, tile) {
  const cs = tile?.contentState;
  if (!cs) return false;
  if (tile.contentId === 'facility_dandelion' && cs.dandelionStored) {
    cs.dandelionValue = (Number(cs.dandelionValue) || 1) + 4;
    recordDandelionValueGain(gs, 4);
    return true;
  }
  if (tile.contentId === 'facility_ghost_grass' && cs.ghostStored) {
    cs.ghostValue = (Number(cs.ghostValue) || 12) + 4;
    return true;
  }
  if (tile.contentId === 'facility_tulip') {
    // 多株郁金香分别 +4（用户 2026-12-06 确认）
    return bumpTulipValues(tile, 4);
  }
  return false;
}

export function registerVioletGrimoires() {
  HookDispatcher.register('onPass', ({ gs, tileIdx, tileRef }) => {
    const ref = tileRef ?? tileIdx;
    if (!tileInVioletAura(gs, ref)) return;
    const tile = getTile(gs, ref);
    if (!tile) return;
    // 香气本身是直接结界；但「经过时」效果是它给予地块的临时特性，
    // 目标地块被【压制】时特性失效，不触发。
    if (isSuppressed(gs, ref)) return;
    const books = violetPerfumeBooks(gs);
    if (!books.length) return;

    if (books.includes('courtyard')) {
      grantGold(gs, 1);
      if (Math.random() < 0.20) grantItem(gs, 'item_lavender', 1);
    }
    if (books.includes('loyalty')) {
      if (VALUE_FIELDS.has(tile.contentId) && getGold(gs) >= 1) {
        addGold(gs, -1);
        if (bumpValue(gs, tile)) {
          EventBus.emit(GE.TILE_UPDATED, { tileIdx: typeof ref === 'number' ? ref : undefined });
          EventBus.emit(GE.TOAST_SHOW, { text: '💜 永恒的紫色忠贞：作物价值 +4', duration: 1400 });
        }
      }
    }
  });
}

export const VioletGrimoires = { violetTempTraitsFor, registerVioletGrimoires };
export default VioletGrimoires;
