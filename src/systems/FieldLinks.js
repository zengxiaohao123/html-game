// src/systems/FieldLinks.js
// 「相连」判定：四方向连通块（不含斜角）。与「相邻」（周围4格）严格区分。
import { contentEntries, getTile, neighborRefs, refXY, tileRefKey } from '../core/TileAccess.js';

/** 四方向连通同内容地块的完整连通块（包含 startRef 自身） */
export function connectedFields(gs, startRef, contentId = null) {
  const startTile = getTile(gs, startRef);
  if (!startTile || !startTile.contentId) return [];
  const targetId = contentId || startTile.contentId;
  if (startTile.contentId !== targetId) return [];

  const byKey = new Map();
  for (const e of contentEntries(gs)) byKey.set(tileRefKey(e.ref), e);

  const startKey = tileRefKey(startRef);
  const seen = new Set([startKey]);
  const out = [];
  const queue = [startRef];
  while (queue.length) {
    const ref = queue.shift();
    const entry = byKey.get(tileRefKey(ref));
    if (!entry || entry.tile?.contentId !== targetId) continue;
    out.push({ ref, tile: entry.tile });
    for (const nb of neighborRefs(gs, ref)) {
      const k = tileRefKey(nb);
      if (!k || seen.has(k)) continue;
      const nt = getTile(gs, nb);
      if (nt?.contentId === targetId) {
        seen.add(k);
        queue.push(nb);
      }
    }
  }
  return out;
}

/** 全部指定内容地块的连通块列表 */
export function fieldComponents(gs, contentId) {
  const seen = new Set();
  const components = [];
  for (const e of contentEntries(gs)) {
    if (e.tile?.contentId !== contentId) continue;
    const k = tileRefKey(e.ref);
    if (seen.has(k)) continue;
    const comp = connectedFields(gs, e.ref, contentId);
    for (const c of comp) seen.add(tileRefKey(c.ref));
    if (comp.length) components.push(comp);
  }
  return components;
}

/** 恰好 N 块的连通块 */
export function componentsOfSize(gs, contentId, n) {
  return fieldComponents(gs, contentId).filter((c) => c.length === n);
}

/** 曼哈顿距离 <= n 的地块（默认不含自身），含空地块 */
export function refsWithinManhattan(gs, ref, n, opts = {}) {
  const p = refXY(gs, ref);
  if (!p) return [];
  const out = [];
  const dims = { rows: 0, cols: 0 };
  // 用 contentEntries 全表反查，避免依赖地图的具体行列拆分
  for (const e of contentEntries(gs)) {
    const q = refXY(gs, e.ref);
    if (!q) continue;
    const d = Math.abs(p.x - q.x) + Math.abs(p.y - q.y);
    if (d <= n && (opts.includeSelf || d > 0)) out.push(e);
  }
  return out;
}

/** 8 邻接（含自身可选） */
export function refsInNeighborhood8(gs, ref, includeSelf = false) {
  return refsWithinManhattan(gs, ref, 1, { includeSelf });
}

export const FieldLinks = {
  connectedFields,
  fieldComponents,
  componentsOfSize,
  refsWithinManhattan,
  refsInNeighborhood8,
};
export default FieldLinks;
