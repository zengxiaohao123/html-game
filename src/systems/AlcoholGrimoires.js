// src/systems/AlcoholGrimoires.js
// 酒精成瘾：价值+25%（GrimoireValueSystem）、使用酒类行动力+1、特殊 debuff 每日 -8% 价值。
// 酒类分类尚未建立：按隐藏词条「酒类」预留；没有酒类物品时 debuff 只累积层数。
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { HookDispatcher } from '../core/HookDispatcher.js';
import { hasBook, hasHiddenTag } from './GrimoireUtil.js';
import { applyBuff } from './CombatSystem.js';
import { gainStaminaFlat } from './StaminaSystem.js';

export const ALCOHOL_DEBUFF = 'alcohol_addiction';
export const ALCOHOL_MAX_STACKS = 7;
export const ALCOHOL_SOBER_DAYS = 14;

/** 角色 buff 统一挂在 gs.activeBuffs（不是 gs.player.activeBuffs） */
function playerBuffs(gs) {
  return Array.isArray(gs.activeBuffs) ? gs.activeBuffs : [];
}

function removePlayerBuff(gs, buffId) {
  const list = playerBuffs(gs);
  const idx = list.findIndex((b) => b.id === buffId);
  if (idx < 0) return;
  list.splice(idx, 1);
  EventBus.emit(GE.BUFF_REMOVED, { buffId, target: gs.player });
}

export function drinkAlcohol(gs) {
  if (!hasBook(gs, 'grimoire_alcohol')) return;
  let b = playerBuffs(gs).find((x) => x.id === ALCOHOL_DEBUFF);
  if (!b) {
    // 已解除成瘾后再次饮酒：重新成瘾并从第 1 天开始戒酒倒计时
    gs.flags = gs.flags || {};
    gs.flags.alcoholSober = false;
    applyBuff({
      buffId: ALCOHOL_DEBUFF,
      target: gs.player,
      gs,
      duration: 99,
      params: { stacks: 0, soberDays: 0, lastDrinkDay: 0, remainingSoberDays: ALCOHOL_SOBER_DAYS, displayTurns: null },
    });
    b = playerBuffs(gs).find((x) => x.id === ALCOHOL_DEBUFF);
    if (!b) return;
  }
  b.params = {
    ...(b.params || {}), stacks: 0, soberDays: 0, lastDrinkDay: gs.day,
    remainingSoberDays: ALCOHOL_SOBER_DAYS,
  };
  gainStaminaFlat(gs, 1, { reason: 'alcohol' }); // 使用酒后行动力额外 +1
  EventBus.emit(GE.BUFF_APPLIED, { buffId: ALCOHOL_DEBUFF, target: gs.player, refreshed: true });
  EventBus.emit(GE.STAT_CHANGE);
}

/** 获得魔导书时挂上；每日开始时叠层、戒酒倒计时 */
export function tickAlcoholAddiction(gs, { acquired = false } = {}) {
  if (!gs?.player) return;
  gs.flags = gs.flags || {};
  const owned = hasBook(gs, 'grimoire_alcohol');
  let b = playerBuffs(gs).find((x) => x.id === ALCOHOL_DEBUFF);
  if (!owned) {
    if (b) removePlayerBuff(gs, ALCOHOL_DEBUFF);
    // 失去魔导书后重置解除标记：再次获得时会重新成瘾
    gs.flags.alcoholSober = false;
    return;
  }
  if (!b) {
    // 已彻底戒断：不再因为仍持有魔导书而每天重新挂上 debuff / 重新计数
    if (gs.flags.alcoholSober) return;
    applyBuff({
      buffId: ALCOHOL_DEBUFF,
      target: gs.player,
      gs,
      duration: 99,
      // displayTurns = null：UI 只显示「（剩余 X 天）」，不显示内部的 99 回合计时
      params: { stacks: 0, soberDays: 0, lastDrinkDay: 0, remainingSoberDays: ALCOHOL_SOBER_DAYS, displayTurns: null },
    });
    b = playerBuffs(gs).find((x) => x.id === ALCOHOL_DEBUFF);
  }
  if (!b) return;
  const p = b.params || (b.params = {});
  p.displayTurns = null; // 只展示天数，不展示 99 回合
  if (acquired) return; // 获得当天不额外叠层
  // 连续 14 天不喝酒 → 消除（喝酒当天由 drinkAlcohol 重置，次日起每天 +1）
  p.soberDays = Math.min(ALCOHOL_SOBER_DAYS, (Number(p.soberDays) || 0) + 1);
  if (p.soberDays >= ALCOHOL_SOBER_DAYS) {
    removePlayerBuff(gs, ALCOHOL_DEBUFF);
    // 记录「已彻底解除」：否则次日 onDailyStart 会因仍持有魔导书而重新挂上 debuff，
    // 再数 14 天后重复播报一次解除提示。
    gs.flags.alcoholSober = true;
    EventBus.emit(GE.TOAST_SHOW, { text: '🍺 连续 14 天未喝酒，酒精成瘾已消除', duration: 2400 });
    return;
  }
  p.stacks = Math.min(ALCOHOL_MAX_STACKS, (Number(p.stacks) || 0) + 1);
  p.remainingSoberDays = Math.max(0, ALCOHOL_SOBER_DAYS - (Number(p.soberDays) || 0));
  EventBus.emit(GE.BUFF_APPLIED, { buffId: ALCOHOL_DEBUFF, target: gs.player, refreshed: true });
  EventBus.emit(GE.STAT_CHANGE);
}

export function registerAlcoholGrimoires() {
  HookDispatcher.register('onDailyStart', ({ gs }) => tickAlcoholAddiction(gs));
  HookDispatcher.register('onUseItem', ({ gs, itemId }) => {
    if (!hasBook(gs, 'grimoire_alcohol')) return;
    if (!hasHiddenTag(itemId, '酒类')) return;
    drinkAlcohol(gs);
  });
}

export const AlcoholGrimoires = {
  ALCOHOL_DEBUFF,
  drinkAlcohol,
  tickAlcoholAddiction,
  registerAlcoholGrimoires,
};
export default AlcoholGrimoires;
