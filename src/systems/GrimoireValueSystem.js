// src/systems/GrimoireValueSystem.js
// 本批魔导书的价值倍率登记（全部加算）。
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { hasBook, isCropOrComposite, hasHiddenTag } from './GrimoireUtil.js';
import { setValueMultiplier, clearValueMultiplier, ensureValueMultipliers } from './ValueSystem.js';

const SOURCES = {
  sweet: {
    ids: ['grimoire_sweet'],
    id: 'grimoire_sweet',
    mult: 0.25,
    match: (itemId) => isCropOrComposite(itemId, '草莓'),
  },
  balance: {
    ids: ['grimoire_delicate_balance'],
    id: 'grimoire_delicate_balance',
    mult: 0.30,
    match: (itemId) => isCropOrComposite(itemId, '玉米'),
  },
  limitedBrew: {
    ids: ['grimoire_limited_brew'],
    id: 'grimoire_limited_brew',
    mult: 0.25,
    match: (itemId) => isCropOrComposite(itemId, '啤酒花'),
  },
  judgment: {
    ids: ['grimoire_judgment'],
    id: 'grimoire_judgment',
    mult: 0.40,
    match: (itemId) => isCropOrComposite(itemId, '黑胡桃'),
  },
  alcohol: {
    ids: ['grimoire_alcohol'],
    id: 'grimoire_alcohol',
    mult: 0.25,
    match: (itemId) => hasHiddenTag(itemId, '酒类'),
  },
};

function alcoholStacks(gs) {
  const buff = (gs?.activeBuffs || []).find((b) => b && b.id === 'alcohol_addiction');
  return Math.max(0, Number(buff?.params?.stacks) || 0);
}

/** 依据当前持有的魔导书重建价值倍率来源（幂等） */
export function syncGrimoireValueMultipliers(gs) {
  if (!gs) return;
  ensureValueMultipliers(gs);
  for (const src of Object.values(SOURCES)) {
    if (hasBook(gs, src.ids[0])) {
      setValueMultiplier(gs, { id: src.id, mult: src.mult, match: src.match });
    } else {
      clearValueMultiplier(gs, src.id);
    }
  }
  const stacks = alcoholStacks(gs);
  if (stacks > 0) {
    setValueMultiplier(gs, {
      id: 'alcohol_addiction',
      mult: -0.08 * stacks,
      match: () => true,
    });
  } else {
    clearValueMultiplier(gs, 'alcohol_addiction');
  }
}

let activeGs = null;

export function setGrimoireValueGs(gs) {
  if (gs) activeGs = gs;
}

export function initGrimoireValueSystem() {
  EventBus.on(GE.BOOT, ({ gs }) => { setGrimoireValueGs(gs); syncGrimoireValueMultipliers(gs); });
  EventBus.on(GE.DAY_START, ({ gs } = {}) => {
    setGrimoireValueGs(gs || activeGs);
    syncGrimoireValueMultipliers(gs || activeGs);
  });
  EventBus.on(GE.ITEM_GAINED, () => syncGrimoireValueMultipliers(activeGs));
  EventBus.on(GE.BUFF_APPLIED, () => syncGrimoireValueMultipliers(activeGs));
  EventBus.on(GE.BUFF_REMOVED, () => syncGrimoireValueMultipliers(activeGs));
}

export const GrimoireValueSystem = { syncGrimoireValueMultipliers, initGrimoireValueSystem, setGrimoireValueGs };
export default GrimoireValueSystem;
