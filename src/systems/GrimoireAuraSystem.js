// src/systems/GrimoireAuraSystem.js
// 本批魔导书的结界同步：艾草守望、紫罗兰香气（含残留）。
// 结界 buff 统一 99 回合 + auraId；离开范围/来源消失立刻移除。
import { contentEntries, getTile, playerRef, refXY } from '../core/TileAccess.js';
import { creatureCircle, tileCenter } from '../core/Geometry.js';
import { AuraSystem } from './AuraSystem.js';
import { AllyBonusSystem } from './AllyBonusSystem.js';
import { CombatSystem } from './CombatSystem.js';
import { setStatBonus, clearStatBonus, STAT_BONUS } from './StatBonusSystem.js';
import { hasBook } from './GrimoireUtil.js';
import { FACTION, factionOf } from '../data/factions.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';

const MUGWORT_ID = 'facility_mugwort';
const VIOLET_ID = 'facility_lavender';
const AURA_MUGWORT = 'grimoire_mugwort_ward';
const AURA_VIOLET = 'grimoire_violet_perfume';

function isAlive(c) {
  return c && (c.hp == null || c.hp > 0) && !c.dead && !c.housed;
}

function syncMugwort(gs) {
  const active = hasBook(gs, 'grimoire_long_watch');
  // 只保护我方角色与友善生物（危险 / 高危生物不吃艾草守望）
  const units = [gs.player, ...(gs.creatures || []).filter((c) => isAlive(c) && factionOf(c) === FACTION.FRIENDLY)];
  for (const u of units) {
    if (!u) continue;
    const covered = active && AllyBonusSystem.mugwortCoversUnit(gs, u);
    if (covered) {
      AuraSystem.applyAuraBuff(gs, { id: AURA_MUGWORT, radius: 1 }, u, 'mugwort_ward', {
        damageReduction: 0.25,
        healReceivedEfficiency: 0.5,
      });
    } else {
      AuraSystem.removeAuraBuffsFromUnit(gs, u, AURA_MUGWORT);
    }
  }
}

function syncSunflowerHelp(gs) {
  if (!gs?.player) return;
  const ref = playerRef(gs);
  const tile = ref !== null ? getTile(gs, ref) : null;
  // 【助力】是地块 buff（魔导书直接效果），不因地块被【压制】而消失
  const active = hasBook(gs, 'grimoire_believe')
    && tile?.contentState?.helpBuffDay === gs.day;
  const before = Number(gs.player.atk) || 0;
  if (active) setStatBonus(gs.player, STAT_BONUS.HELP, { atkPct: 0.45 });
  else clearStatBonus(gs.player, STAT_BONUS.HELP);
  // 站上/离开地块的当次就刷新 HUD，不能等到下一次移动才看到加成
  if ((Number(gs.player.atk) || 0) !== before) EventBus.emit(GE.STAT_CHANGE);
}

function syncViolet(gs) {
  const hasElegy = hasBook(gs, 'grimoire_violet_elegy');
  const sources = hasElegy ? AllyBonusSystem.violetAuraSources(gs) : [];
  for (const c of (gs.creatures || [])) {
    if (!isAlive(c)) continue;
    const circle = creatureCircle(c);
    const covered = !!circle && sources.some((s) => Math.abs(circle.x - s.x) <= 1.5 && Math.abs(circle.y - s.y) <= 1.5);
    if (covered) {
      AuraSystem.applyAuraBuff(gs, { id: AURA_VIOLET, radius: 1 }, c, 'violet_perfume', {
        // 全元素抗性 -30%（含物理）；按百分比乘区计算，每种元素分别结算
        resistanceMod: { element: 'all', mult: 0.7 },
      });
      // 速度 -50%：速度按「每格耗时 ÷ speedMult」计算，因此减速要用 0.5
      setStatBonus(c, STAT_BONUS.VIOLET, { speedMult: 0.5, atkPct: -0.3 });
    } else {
      AuraSystem.removeAuraBuffsFromUnit(gs, c, AURA_VIOLET);
      clearStatBonus(c, STAT_BONUS.VIOLET);
    }
  }
}

/** 同步全部本批结界（幂等；可高频调用） */
export function syncGrimoireAuras(gs) {
  if (!gs) return;
  AllyBonusSystem.pruneVioletResiduals(gs);
  syncMugwort(gs);
  syncViolet(gs);
  syncSunflowerHelp(gs);
}

export function recordVioletResidual(gs, ref) {
  if (!gs || !hasBook(gs, 'grimoire_violet_elegy')) return;
  const c = tileCenter(gs, ref);
  if (!c) return;
  if (!Array.isArray(gs.violetResiduals)) gs.violetResiduals = [];
  gs.violetResiduals.push({ x: c.x, y: c.y, ref, untilDay: gs.day + 2 });
  EventBus.emit(GE.TOAST_SHOW, { text: '💜 紫罗兰香气仍将残留 3 天', duration: 1600 });
}

export const GrimoireAuraSystem = { syncGrimoireAuras, recordVioletResidual };
export default GrimoireAuraSystem;
