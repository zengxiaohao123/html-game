// src/systems/AuraSystem.js
// 通用结界（光环）公共函数 —— 用户 2026-11-29 裁定
//
// 结界的本质：逻辑只给出一个有空间大小的范围，任意单位在范围内即获得对应 buff；
// 离开范围或结界消失时立刻移除。结界给予的 buff 统一按 99 回合（视同无限）记录，
// 并打上 auraId 标记，便于一次性移除。
//
// 范围判定按对象分三套（迁移自蓝星果【蓝息】现有实现，不得统一成一种）：
//   · 地块：地块矩形与结界圆有任何接触（含相切）即算在范围内
//   · 栅栏内生物：按自身碰撞框接触判定（圆心距 ≤ 结界半径 + 生物半径）
//   · 外圈角色 / NPC：按所在格中心点是否被结界圆覆盖判定
//
// 同名结界可共存、范围可重叠、持续时间独立；同名 buff 由 applyBuff 的同名去重保证不叠加。

import { contentEntries, refXY, playerRef } from '../core/TileAccess.js';
import { creatureCircle } from '../core/Geometry.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { CombatSystem } from './CombatSystem.js';

/** 结界给予的 buff 统一持续时间（99 回合 ≈ 无限） */
export const AURA_BUFF_TURNS = 99;

/** 归一化结界描述：{ id, x, y, radius, buffs? } */
export function normalizeAura(spec = {}) {
  const radius = Math.max(0, Number(spec.radius) || 0);
  return {
    id: spec.id || 'aura',
    x: Number(spec.x) || 0,
    y: Number(spec.y) || 0,
    radius,
    buffs: Array.isArray(spec.buffs) ? spec.buffs : [],
    sourceRef: spec.sourceRef ?? null,
  };
}

/** 结界圆心到地块矩形的最近距离；不相交时 > 半径 */
export function distanceToTile(gs, ref, src) {
  const p = refXY(gs, ref);
  if (!p || !src) return Infinity;
  const a = normalizeAura(src);
  const dx = Math.max(p.x - a.x, a.x - (p.x + 1), 0);
  const dy = Math.max(p.y - a.y, a.y - (p.y + 1), 0);
  return Math.hypot(dx, dy);
}

/** 地块是否在结界内：矩形边缘接触（含相切）即算 */
export function tileInAura(gs, ref, src) {
  const a = normalizeAura(src);
  if (a.radius <= 0) return false;
  return distanceToTile(gs, ref, a) <= a.radius + 1e-9;
}

/** 地块中心点是否被结界覆盖：外圈角色 / NPC 的判定口径 */
export function tileCenterInAura(gs, ref, src) {
  const a = normalizeAura(src);
  if (a.radius <= 0) return false;
  const p = refXY(gs, ref);
  if (!p) return false;
  return Math.hypot((p.x + 0.5) - a.x, (p.y + 0.5) - a.y) <= a.radius + 1e-9;
}

/** 栅栏内生物是否在结界内：按自身碰撞框接触判定 */
export function creatureInAura(creature, src) {
  const a = normalizeAura(src);
  if (a.radius <= 0) return false;
  const c = creatureCircle(creature);
  if (!c) return false;
  return Math.hypot(c.x - a.x, c.y - a.y) <= a.radius + c.r + 1e-9;
}

/** 范围内全部地块（含自身，按矩形接触） */
export function tilesInAura(gs, src) {
  const a = normalizeAura(src);
  if (a.radius <= 0) return [];
  const out = [];
  for (const entry of contentEntries(gs)) {
    if (tileInAura(gs, entry.ref, a)) out.push(entry);
  }
  return out;
}

/** 范围内全部存活生物（按碰撞框接触） */
export function creaturesInAura(gs, src) {
  const a = normalizeAura(src);
  if (a.radius <= 0) return [];
  return (gs?.creatures || []).filter((c) => c && c.hp > 0 && !c.dead && !c.housed && creatureInAura(c, a));
}

/** 外圈角色是否在结界内：所在格中心点被覆盖 */
export function playerInAura(gs, src) {
  const ref = playerRef(gs);
  if (ref === null || ref === undefined) return false;
  return tileCenterInAura(gs, ref, src);
}

/**
 * 给单位挂一条结界 buff（99 回合 + auraId 标记）。
 * 高频同步（每 200ms）时若 buff 与参数都没变，只静默续时，不再发 BUFF_APPLIED，
 * 否则信息区会被每个实时帧重绘，导致 tab / 按钮点不到。
 */
export function applyAuraBuff(gs, src, unit, buffId, params = {}) {
  const a = normalizeAura(src);
  const list = CombatSystem.buffListFor(gs, unit) || [];
  const existing = list.find((b) => b && b.id === buffId && b.auraId === a.id);
  if (existing) {
    const same = JSON.stringify(existing.params || {}) === JSON.stringify(params || {});
    existing.remainingTurns = AURA_BUFF_TURNS;
    if (same) return existing;
    // 参数变了（例如抗性口径调整）：整组替换，避免与旧参数合并造成重复扣减
    existing.params = { ...(params || {}) };
    return existing;
  }
  return CombatSystem.applyBuff({
    buffId,
    target: unit,
    gs,
    duration: AURA_BUFF_TURNS,
    params,
    auraId: a.id,
  });
}

/** 移除某结界来源在某单位身上留下的全部 buff */
export function removeAuraBuffsFromUnit(gs, unit, auraId) {
  return CombatSystem.removeAuraBuffs(CombatSystem.buffListFor(gs, unit), auraId);
}

/**
 * 同步一个结界：范围内单位挂 buff，范围外 / 结界失效的立刻移除。
 * @param {object} gs
 * @param {object} spec { id, x, y, radius, buffs:[{buffId, params}], active? }
 * @returns {{ creatures: object[], player: boolean }}
 */
export function syncAuraBuffs(gs, spec) {
  const a = normalizeAura(spec);
  const active = spec?.active !== false && a.radius > 0;
  const buffs = active ? a.buffs : [];
  const inside = [];

  const creatureList = (gs?.creatures || []).filter((c) => c && c.hp > 0 && !c.dead && !c.housed);
  for (const c of creatureList) {
    const covered = active && creatureInAura(c, a);
    if (covered) {
      inside.push(c);
      for (const b of buffs) applyAuraBuff(gs, a, c, b.buffId, b.params || {});
    } else {
      removeAuraBuffsFromUnit(gs, c, a.id);
    }
  }

  const playerCovered = active && playerInAura(gs, a);
  if (gs?.player) {
    if (playerCovered) {
      for (const b of buffs) applyAuraBuff(gs, a, gs.player, b.buffId, b.params || {});
    } else {
      removeAuraBuffsFromUnit(gs, gs.player, a.id);
    }
  }

  return { creatures: inside, player: playerCovered };
}

/**
 * 清理「来源已消失」的结界 buff。
 * @param {object} gs
 * @param {Iterable<string>} activeAuraIds 当前仍存在的结界 id 集合
 */
export function pruneAuraBuffs(gs, activeAuraIds) {
  const keep = new Set(activeAuraIds || []);
  const removeUnknown = (list) => {
    if (!Array.isArray(list)) return;
    for (const b of [...list]) {
      if (b && b.auraId && !keep.has(b.auraId)) {
        const idx = list.indexOf(b);
        if (idx >= 0) list.splice(idx, 1);
        EventBus.emit(GE.BUFF_REMOVED, { buffId: b.id, auraId: b.auraId, expired: true });
      }
    }
  };
  removeUnknown(gs?.activeBuffs);
  for (const c of (gs?.creatures || [])) removeUnknown(c?.activeBuffs);
}

export const AuraSystem = {
  AURA_BUFF_TURNS,
  normalizeAura,
  distanceToTile,
  tileInAura,
  tileCenterInAura,
  creatureInAura,
  tilesInAura,
  creaturesInAura,
  playerInAura,
  applyAuraBuff,
  removeAuraBuffsFromUnit,
  syncAuraBuffs,
  pruneAuraBuffs,
};

export default AuraSystem;
