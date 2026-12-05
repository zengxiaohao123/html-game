// src/systems/BlueBreathSystem.js
// 【蓝息】：蓝星果田块储存蓝星果后散发的圆形光环（物品库 FAC-025）
//
// 规则口径（用户 2026-11-21 确认）：
//   · 半径 = 0.6 + 0.2 × (储存数 - 1) 米；1 格 = 1 米
//   · 范围判定分三类：地块按四周边缘接触、角色/NPC 按所在地块中心点、
//     栅栏内生物按自身碰撞框接触（源心到生物中心 ≤ 蓝息半径 + 生物半径）
//   · 蓝星果田块自身在范围内；它产出的蓝星果恒为【湛蓝】、不参与随机，
//     但它通过【产出时】临时特性额外产出的其它作物（如向日葵）照常逐件判定
//   · 变异按「产出」判定：范围内田块产出的作物都参与（含蓝星果田块自身掷出的作物）
//   · 范围重叠取最高、不叠加、不重复判定（变异只掷一次）
//   · 角色 / 生物 +25% 最大生命与攻击为动态光环；生物移速 +50%（speedPerTile ÷ 1.5）
//   · 生命上限变化时当前生命按原百分比同步（HealSystem.applyMaxHp，不低于 1）
//   · NPC 例行搜查系统尚未开发，本模块不实现
//
// 存档：光环本身不落盘，只由「地块储存数 + 玩家/生物当前位置」实时推导；
//       数值加成走 StatBonusSystem（基数 + 加成账本），_blueAura 只存 active 标记，
//       不进日初基线。

import { setStatBonus, clearStatBonus, STAT_BONUS } from './StatBonusSystem.js';
import {
  contentEntries,
  getTile,
  playerRef,
  refXY,
} from '../core/TileAccess.js';
import { ITEMS } from '../data/items.js';
import { Random } from '../core/Random.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { isSuppressed } from './SuppressSystem.js';
import { AuraSystem } from './AuraSystem.js';
import { hasBook } from './GrimoireUtil.js';
import { connectedFields } from './FieldLinks.js';

export const BLUE_FIELD_ID = 'facility_blue_star_fruit';
export const BLUE_MAX = 7;
export const BLUE_MUTATION_RATE = 0.1;
export const BLUE_STAT_MULT = 1.25;
export const BLUE_SPEED_MULT = 1.5;

/** 储存数（0~7） */
export function blueStoredOf(tile) {
  const n = tile?.contentState?.blueStored;
  return Math.max(0, Math.min(BLUE_MAX, Number.isFinite(n) ? n : 0));
}

/** 蓝息半径（米）：n=0 → 0；n≥1 → 0.6 + 0.2×(n-1) */
export function blueRadiusFor(n) {
  if (!Number.isFinite(n) || n <= 0) return 0;
  return 0.6 + 0.2 * (n - 1);
}

/** 本批魔导书：同种结界范围增减在同一乘区加算 */
export function blueRangeMultiplier(gs, ref) {
  let m = 1;
  if (hasBook(gs, 'grimoire_starlight')) m -= 0.5;
  if (hasBook(gs, 'grimoire_azure_field')) {
    m += 0.5;
    const comp = connectedFields(gs, ref, BLUE_FIELD_ID);
    if (comp.length >= 2) m += 0.5; // 3 块及以上相连也不会多次扩大
  }
  return Math.max(0, m);
}

/** 全部生效中的蓝息源（储存数 > 0） */
export function blueBreathSources(gs) {
  const out = [];
  for (const { ref, tile } of contentEntries(gs)) {
    if (tile.contentId !== BLUE_FIELD_ID) continue;
    // 被【压制】的田块特性失效：蓝息随之关闭
    if (isSuppressed(gs, ref)) continue;
    const n = blueStoredOf(tile);
    if (n <= 0) continue;
    const p = refXY(gs, ref);
    if (!p) continue;
    out.push({
      ref, tile, stored: n,
      radius: blueRadiusFor(n) * blueRangeMultiplier(gs, ref),
      x: p.x + 0.5, y: p.y + 0.5,
    });
  }
  return out;
}

/** 该地块中心到最近蓝息源的距离是否 ≤ 半径；返回覆盖它的最大半径（0 表示不在范围内）
 *  地块按四周边缘判定：只要蓝息与地块矩形有任何接触（含边界）就算在范围内。
 */
export function blueBreathMaxRadiusAt(gs, ref) {
  const p = refXY(gs, ref);
  if (!p) return 0;
  let best = 0;
  for (const src of blueBreathSources(gs)) {
    // 地块按四周边缘接触判定（统一走 AuraSystem 的公共几何）
    if (AuraSystem.distanceToTile(gs, ref, src) <= src.radius + 1e-9 && src.radius > best) best = src.radius;
  }
  return best;
}

/** 地块是否处于蓝息范围内（地块按四周边缘接触判定） */
export function isInBlueBreath(gs, ref) {
  return blueBreathMaxRadiusAt(gs, ref) > 0;
}

/** 地块中心点是否被蓝息覆盖：角色 / NPC 的判定口径（范围需覆盖该格中心点） */
export function isTileCenterInBlueBreath(gs, ref) {
  for (const src of blueBreathSources(gs)) {
    if (AuraSystem.tileCenterInAura(gs, ref, src)) return true;
  }
  return false;
}

/** 该格是否可作为变异来源的目标（范围内的田块，含蓝星果田块自身） */
function isMutationTargetTile(gs, ref) {
  const tile = getTile(gs, ref);
  if (!tile || !tile.contentId) return false;
  return ITEMS[tile.contentId]?.tier2 === '田块';
}

/** 该物品是否属于「产出的作物」（产物 / 作物） */
export function isCropItem(itemId) {
  const def = ITEMS[itemId];
  return !!def && def.tier1 === '产物' && def.tier2 === '作物';
}

/**
 * 产出变异判定：在蓝息范围内的田块产出的作物，10% 概率变异为【湛蓝】【违禁品】。
 * 蓝星果本体恒为【湛蓝】，不参与随机；蓝星果田块通过【产出时】额外产出的其它作物照常判定。
 * 范围重叠不重复判定（只掷一次）。
 * @returns {string[]|null} 命中返回展示词条数组，否则 null
 */
export function rollBlueMutation(gs, ref, itemId) {
  if (!isCropItem(itemId)) return null;
  if (itemId === 'item_blue_starfruit') return null; // 恒为湛蓝，无需变异
  if (!isMutationTargetTile(gs, ref)) return null;
  if (!isInBlueBreath(gs, ref)) return null;
  const rate = hasBook(gs, 'grimoire_azure_evolution') ? 0.20 : BLUE_MUTATION_RATE;
  return Random.chance(rate) ? ['湛蓝', '违禁品'] : null;
}

/** 取走储存作物时逐件判定变异（储存类田块在蓝息范围内） */
export function rollBlueMutationPerUnit(gs, ref, itemId, qty) {
  let blue = 0;
  for (let i = 0; i < qty; i += 1) {
    if (rollBlueMutation(gs, ref, itemId)) blue += 1;
  }
  return blue;
}

/** 角色光环：在蓝息范围内时最大生命 / 攻击 +25% */
export function syncPlayerBlueAura(gs) {
  if (!gs?.player) return false;
  const ref = playerRef(gs);
  // 角色按所在地块中心点判定：蓝息必须覆盖该格中心点
  const covered = ref !== null && isTileCenterInBlueBreath(gs, ref);
  const rec = gs._blueAura || (gs._blueAura = { active: false });

  if (covered) {
    // 基数 + 加成账本：反复进出范围后移除加成仍精确回到原值
    setStatBonus(gs.player, STAT_BONUS.BLUE_AURA, { hpPct: 0.25, atkPct: 0.25 });
    if (!rec.active) {
      rec.active = true;
      EventBus.emit(GE.TOAST_SHOW, { text: '💙 进入蓝息范围：最大生命 / 攻击 +25%', duration: 1800 });
    }
  } else {
    clearStatBonus(gs.player, STAT_BONUS.BLUE_AURA);
    if (rec.active) {
      rec.active = false;
      EventBus.emit(GE.TOAST_SHOW, { text: '💙 离开蓝息范围', duration: 1500 });
    }
  }
  return covered;
}

/** 生物光环：范围内最大生命 / 攻击 +25%，移速 +50%（speedPerTile 为秒/格，按 ÷1.5 提速） */
export function syncCreatureBlueAura(gs) {
  const sources = blueBreathSources(gs);
  for (const c of gs.creatures || []) {
    if (!c || c.hp <= 0) continue;
    // 栅栏内生物按自身碰撞框接触判定（统一走 AuraSystem 的公共几何）
    let covered = false;
    for (const src of sources) {
      if (AuraSystem.creatureInAura(c, src)) { covered = true; break; }
    }
    const rec = c._blueAura || (c._blueAura = { active: false });
    if (covered) {
      setStatBonus(c, STAT_BONUS.BLUE_AURA, {
        hpPct: 0.25,
        atkPct: 0.25,
        speedMult: BLUE_SPEED_MULT,
      });
      rec.active = true;
    } else {
      clearStatBonus(c, STAT_BONUS.BLUE_AURA);
      rec.active = false;
    }
  }
}

/** 统一同步入口：位置变化 / 储存变化 / 换日后调用 */
export function syncBlueBreath(gs) {
  syncPlayerBlueAura(gs);
  syncCreatureBlueAura(gs);
  EventBus.emit(GE.STAT_CHANGE);
}

export const BlueBreathSystem = {
  BLUE_FIELD_ID,
  BLUE_MAX,
  BLUE_MUTATION_RATE,
  BLUE_STAT_MULT,
  BLUE_SPEED_MULT,
  blueStoredOf,
  blueRadiusFor,
  blueRangeMultiplier,
  blueBreathSources,
  blueBreathMaxRadiusAt,
  isInBlueBreath,
  isTileCenterInBlueBreath,
  isCropItem,
  rollBlueMutation,
  rollBlueMutationPerUnit,
  syncPlayerBlueAura,
  syncCreatureBlueAura,
  syncBlueBreath,
};
