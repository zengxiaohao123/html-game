// src/systems/FieldAuraSystem.js
// 田块光环/光环类效果的「日初优先结算」层（设计文档 v0.6 §16.5）
//
// 为什么单独一层：
//   向日葵授予【产出时】、黑莓施加【压制】都会影响「同一天其它田块的产出」，
//   必须在其它田块的 onDailyStart 之前结算（用户 2026-11-21 明确要求「优先结算、当次生效」）。
//   DaySystem.startNewDay() 在 fire('onDailyStart') 之前调用 preDailyStart()。
//
// 结算顺序：
//   1. 清理过期的【产出时】临时特性（produceBonusDay 跨天）
//   2. 黑莓重新施加【压制】（受祝福解除期内跳过）
//   3. 向日葵按外圈顺序依次授予【产出时】临时特性（同一格不重复给）
//   4. 蓝息光环重新同步（角色 / 生物）

import { contentEntries, getTile, neighborRefs8 } from '../core/TileAccess.js';
import { ITEMS } from '../data/items.js';
import { Random } from '../core/Random.js';
import { clearExpiredProduceBonus, grantProduceBonus } from './ProduceSystem.js';
import { applyBlackberrySuppression, isFieldContent, isSuppressed, syncDictatorSuppression } from './SuppressSystem.js';
import { syncBlueBreath } from './BlueBreathSystem.js';
import { hasBook } from './GrimoireUtil.js';
import { pruneRottenStrawberries } from './StrawberryGrimoires.js';
import { pruneVioletResiduals } from './AllyBonusSystem.js';
import { fieldContentRows } from '../data/fieldTraits.js';

export const SUNFLOWER_FIELD_ID = 'facility_sunflower';

const CATEGORY_LABELS = {
  onDailyStart: '【每一日开始时】',
  onDailyEnd: '【每一日结束时】',
  onEnter: '【进入时】',
  onBlessed: '【受祝福时】',
};

/** 向日葵新魔导书：相信着你 / 奇迹再现（在原始授予之后依次结算） */
function applySunflowerGrantExtras(gs, targetTile, targetRef = null) {
  if (!targetTile) return;
  const cs = targetTile.contentState || (targetTile.contentState = {});
  if (hasBook(gs, 'grimoire_believe')) {
    cs.helpBuffDay = gs.day; // 持续 1 天：当天有效
  }
  if (hasBook(gs, 'grimoire_miracle')) {
    // 复制池 = 目标地块当前拥有的全部特性（含魔导书给予/正在失效的）；
    // 本次刚给予的【产出时】临时特性不在 fieldContentRows 内，天然被排除。
    const candidates = [];
    for (const row of fieldContentRows(gs, targetTile.contentId, {
      ref: targetRef, suppressed: isSuppressed(gs, targetRef),
    })) {
      if (row.kind !== 'trait') continue;
      let category = null;
      for (const [cat, label] of Object.entries(CATEGORY_LABELS)) {
        if (row.text.includes(label)) { category = cat; break; }
      }
      // 常驻（被动）特性也允许被复制；其 7 次计数无法自然实现，本日结束清除
      candidates.push({ line: row.text, category });
    }
    if (candidates.length) {
      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      cs.miracleTrait = { text: pick.line, category: pick.category, usesLeft: 7, day: gs.day };
    }
  }
}

/** 安可：每个向日葵每日限 1 次，重新抽取目标，优先本日未被给予过的田块 */
function maybeEncore(gs, sunflowerRef) {
  if (!hasBook(gs, 'grimoire_encore')) return 0;
  const tile = getTile(gs, sunflowerRef);
  if (!tile?.contentState) tile.contentState = {};
  const cs = tile.contentState;
  if (cs.encoreUsedDay === gs.day) return 0;
  cs.encoreUsedDay = gs.day;
  if (Math.random() >= 0.5) return 0;
  const neighbors = neighborFieldTiles(gs, sunflowerRef);
  const fresh = neighbors.filter(({ tile: t }) => t.contentState?.produceBonusDay !== gs.day);
  const pool = fresh.length ? fresh : neighbors;
  if (!pool.length) return 0;
  const picked = Random.pick(pool);
  grantProduceBonus(picked.tile, gs.day);
  applySunflowerGrantExtras(gs, picked.tile, picked.ref);
  return 1;
}

/** 8 邻格中的田块（不含自身） */
export function neighborFieldTiles(gs, ref) {
  const out = [];
  for (const nb of neighborRefs8(gs, ref)) {
    const tile = getTile(gs, nb);
    if (tile && isFieldContent(tile.contentId)) out.push({ ref: nb, tile });
  }
  return out;
}

/**
 * 向日葵授予【产出时】临时特性。
 * @param {object} gs
 * @param {object} [opts]
 * @param {(number|object)} [opts.onlyRef] 只结算这一块向日葵（受祝福即时结算用）
 * @param {boolean} [opts.all=false] true = 给全部 8 邻格；false = 随机 1 格
 * @returns {number} 实际授予的格数
 */
export function grantSunflowerTraits(gs, opts = {}) {
  const { onlyRef = null, all = false } = opts;
  let granted = 0;
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile.contentId !== SUNFLOWER_FIELD_ID) continue;
    if (onlyRef !== null && String(ref) !== String(onlyRef)) continue;
    if (isSuppressed(gs, ref)) continue; // 被压制：特性失效

    if (all) {
      for (const { ref: nbRef, tile: nbTile } of neighborFieldTiles(gs, ref)) {
        if (nbTile.contentState?.produceBonusDay === gs.day) continue; // 不重复、不叠加
        grantProduceBonus(nbTile, gs.day);
        applySunflowerGrantExtras(gs, nbTile, nbRef);
        granted += 1;
      }
      maybeEncore(gs, ref);
      continue;
    }

    // 日初：随机 1 格「本日尚未获得该特性」的田块
    const candidates = neighborFieldTiles(gs, ref)
      .filter(({ tile: nbTile }) => nbTile.contentState?.produceBonusDay !== gs.day);
    if (candidates.length === 0) {
      maybeEncore(gs, ref);
      continue;
    }
    const picked = Random.pick(candidates);
    grantProduceBonus(picked.tile, gs.day);
    applySunflowerGrantExtras(gs, picked.tile, picked.ref);
    granted += 1;
    maybeEncore(gs, ref);
  }
  return granted;
}

/** 日初优先结算入口：必须在 HookDispatcher.fire('onDailyStart') 之前调用 */
export function preDailyStart(gs, opts = {}) {
  const { onlyRef = null } = opts;
  clearExpiredProduceBonus(gs);
  // 日初顺序：腐烂计时（不受压制影响）→ 清本日压制记录 → 黑胡桃压制 → 独裁刷新 → 向日葵 → 蓝息
  pruneRottenStrawberries(gs);
  gs.sorrelSuppressedToday = [];
  if (typeof gs.dandelionTotemDay !== 'number' || gs.dandelionTotemDay !== gs.day) {
    gs.dandelionTotemDay = gs.day;
    gs.dandelionTotemsToday = 0;
  }
  applyBlackberrySuppression(gs, { onlyRef });
  syncDictatorSuppression(gs);
  pruneVioletResiduals(gs);
  grantSunflowerTraits(gs, { onlyRef });
  syncBlueBreath(gs);
}

/** 地块内容是否为田块（UI / 测试复用） */
export function isFieldTileContent(contentId) {
  return !!ITEMS[contentId] && ITEMS[contentId].tier2 === '田块';
}

export const FieldAuraSystem = {
  SUNFLOWER_FIELD_ID,
  neighborFieldTiles,
  grantSunflowerTraits,
  preDailyStart,
  isFieldTileContent,
};
