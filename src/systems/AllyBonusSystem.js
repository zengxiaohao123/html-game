// src/systems/AllyBonusSystem.js
// 我方单位的动态元素加成 / 地形结界（幽怜草、艾草、紫罗兰）的公共判定。
import { contentEntries, getTile, playerRef, refXY } from '../core/TileAccess.js';
import { creatureCircle, tileCenter } from '../core/Geometry.js';
import { isSuppressed } from './SuppressSystem.js';
import { hasBook } from './GrimoireUtil.js';

const GHOST_ID = 'facility_ghost_grass';
const MUGWORT_ID = 'facility_mugwort';
const VIOLET_ID = 'facility_lavender';
const RAINBOW_ELEMENTS = new Set(['water', 'grass', 'ice', 'wind']);

/**
 * 幽怜草彩虹未来：水/草/冰/风元素伤害加成（多块取最高，至多 60%）。
 * 只作用于「2 格（曼哈顿距离）内的我方单位」。
 * @param {object} gs
 * @param {string} element
 * @param {{ref?:*, unit?:object, x?:number, y?:number}|null} origin 伤害来源（田块 ref / 角色或生物 / 坐标）
 */
export function ghostRainbowBonus(gs, element, origin = null) {
  if (!RAINBOW_ELEMENTS.has(element) || !origin) return 0;
  const o = ghostOriginPoint(gs, origin);
  if (!o) return 0;
  let best = 0;
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile?.contentId !== GHOST_ID) continue;
    if (isSuppressed(gs, ref)) continue;
    const cs = tile.contentState || {};
    if (!cs.ghostStored) continue;
    const c = tileCenter(gs, ref);
    if (!c) continue;
    if (Math.abs(c.x - o.x) + Math.abs(c.y - o.y) > 2) continue;
    const value = Number(cs.ghostValue ?? 12);
    best = Math.max(best, Math.min(0.6, 0.005 * value));
  }
  return best;
}

/** 把来源换算成中心点（田块 / 角色 / 生物 / 坐标） */
function ghostOriginPoint(gs, origin) {
  if (origin.ref !== undefined && origin.ref !== null) return tileCenter(gs, origin.ref);
  if (origin.unit) {
    if (origin.unit === gs.player) {
      const ref = playerRef(gs);
      return ref !== null && ref !== undefined ? tileCenter(gs, ref) : null;
    }
    const circle = creatureCircle(origin.unit);
    return circle ? { x: circle.x, y: circle.y } : null;
  }
  if (Number.isFinite(origin.x) && Number.isFinite(origin.y)) return { x: origin.x, y: origin.y };
  return null;
}

/** 点是否落在某个艾草田块中心 3m×3m 正方形内 */
function inMugwortSquare(gs, x, y) {
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile?.contentId !== MUGWORT_ID) continue;
    // 悠长的守望是魔导书直接结界：不因田块被【压制】而失效
    const c = tileCenter(gs, ref);
    if (!c) continue;
    if (Math.abs(x - c.x) <= 1.5 && Math.abs(y - c.y) <= 1.5) return true;
  }
  return false;
}

/** 单位（角色/生物）是否受艾草结界保护 */
export function mugwortCoversUnit(gs, unit) {
  if (!unit) return false;
  if (unit === gs.player) {
    const ref = playerRef(gs);
    const c = ref ? tileCenter(gs, ref) : null;
    return !!c && inMugwortSquare(gs, c.x, c.y);
  }
  const circle = creatureCircle(unit);
  return !!circle && inMugwortSquare(gs, circle.x, circle.y);
}

/** 艾草守望结界来源（魔导书直接效果，不受【压制】影响） */
export function mugwortAuraSources(gs) {
  const out = [];
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile?.contentId !== MUGWORT_ID) continue;
    const c = tileCenter(gs, ref);
    if (c) out.push({ x: c.x, y: c.y, ref });
  }
  return out;
}

/** 幽怜草彩虹结界来源（新增特性：自身受【压制】时关闭） */
export function ghostRainbowSources(gs) {
  const out = [];
  if (!hasBook(gs, 'grimoire_rainbow_future')) return out;
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile?.contentId !== GHOST_ID) continue;
    if (isSuppressed(gs, ref)) continue;
    const cs = tile.contentState || {};
    if (!cs.ghostStored) continue;
    const c = tileCenter(gs, ref);
    if (c) out.push({ x: c.x, y: c.y, ref });
  }
  return out;
}

/** 紫罗兰香气来源（现存紫罗兰田块 + 拆除后的 3 天残留） */
export function violetAuraSources(gs) {
  const out = [];
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile?.contentId !== VIOLET_ID) continue;
    // 紫罗兰香气是魔导书直接结界：不因田块被【压制】而失效
    const c = tileCenter(gs, ref);
    if (c) out.push({ x: c.x, y: c.y, ref, residual: false });
  }
  for (const r of (gs?.violetResiduals || [])) {
    if (!r || typeof r.untilDay === 'number' && gs.day > r.untilDay) continue;
    out.push({ x: Number(r.x) || 0, y: Number(r.y) || 0, ref: r.ref ?? null, residual: true });
  }
  return out;
}

export function violetCoversPoint(gs, x, y) {
  for (const s of violetAuraSources(gs)) {
    if (Math.abs(x - s.x) <= 1.5 && Math.abs(y - s.y) <= 1.5) return true;
  }
  return false;
}

/** 某个地块是否被紫罗兰香气覆盖（不含紫罗兰自身） */
export function tileInVioletAura(gs, ref) {
  const tile = getTile(gs, ref);
  if (tile?.contentId === VIOLET_ID) return false;
  const p = refXY(gs, ref);
  if (!p) return false;
  return violetCoversPoint(gs, p.x + 0.5, p.y + 0.5);
}

/** 清理超过持续期的残留香气 */
export function pruneVioletResiduals(gs) {
  if (!Array.isArray(gs?.violetResiduals)) return;
  gs.violetResiduals = gs.violetResiduals.filter((r) => !r || typeof r.untilDay !== 'number' || gs.day <= r.untilDay);
}

/** 紫罗兰香气已拥有的魔导书效果列表 */
export function violetPerfumeBooks(gs) {
  const out = [];
  if (hasBook(gs, 'grimoire_violet_courtyard')) out.push('courtyard');
  if (hasBook(gs, 'grimoire_violet_loyalty')) out.push('loyalty');
  if (hasBook(gs, 'grimoire_violet_elegy')) out.push('elegy');
  return out;
}

export const AllyBonusSystem = {
  ghostRainbowBonus,
  mugwortCoversUnit,
  mugwortAuraSources,
  ghostRainbowSources,
  violetAuraSources,
  violetCoversPoint,
  tileInVioletAura,
  pruneVioletResiduals,
  violetPerfumeBooks,
  GHOST_ID,
  MUGWORT_ID,
  VIOLET_ID,
};
export default AllyBonusSystem;
