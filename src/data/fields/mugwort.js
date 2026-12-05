// src/data/fields/mugwort.js
// 艾草田块（FAC-016）
// 【角色回复生命值时】获得艾草*1（每回合限 2 次，回合开始重置计数）
// 【受祝福时】为角色回复 25% 生命值

import { HookDispatcher } from '../../core/HookDispatcher.js';
import { devLog } from '../../core/Logger.js';
import { EventBus } from '../../core/EventBus.js';
import { GE } from '../../core/GameEvents.js';
import { HealSystem } from '../../systems/HealSystem.js';
import { produce } from '../../systems/ProduceSystem.js';
import { hasBook } from '../../systems/GrimoireUtil.js';
import { defineField, eachOwnTile, getTile, registerSelfHook, toast } from './fieldKit.js';

const HEAL_GAIN_BASE = 2;

/** 随机使一个正在冷却的「放置实例」冷却 -1 回合 */
function reduceRandomCooldown(gs) {
  // 用户最终口径：减冷却对象是「放置实例」，即场上技能卡实例的冷却，而非角色技能冷却
  const cds = gs.linkSkillCooldowns || {};
  const keys = Object.keys(cds).filter((k) => Number(cds[k]) > 0);
  if (!keys.length) return false;
  const key = keys[Math.floor(Math.random() * keys.length)];
  cds[key] = Math.max(0, Number(cds[key]) - 1);
  if (cds[key] <= 0) delete cds[key];
  EventBus.emit(GE.TILE_UPDATED);
  EventBus.emit(GE.TOAST_SHOW, { text: '🌿 技能冷却 -1 回合', duration: 1200 });
  return true;
}

export const MugwortField = defineField({
  id: 'facility_mugwort',
  emoji: '🍃',
  value: 2,

  register() {
    // 回合开始：重置本回合的「回血获得艾草」计数
    HookDispatcher.register('onTurnStart', ({ gs }) => {
      eachOwnTile(gs, this.id, (_ref, tile) => {
        if (!tile?.contentState) return;
        tile.contentState.mugwortHealCount = 0;
        tile.contentState.endlessHealCount = 0;
        tile.contentState.endlessHealByCount = 0;
      }, { skipSuppressed: false });
    }, this);

    // 任意途径回血都算（HealSystem.fire 统一 fire onHeal）；每块田每回合至多 2/3 次
    HookDispatcher.register('onHeal', ({ gs, amount = 0 }) => {
      if (amount <= 0) return;
      const max = HEAL_GAIN_BASE + (hasBook(gs, 'grimoire_gentle_care') ? 1 : 0);
      const endless = hasBook(gs, 'grimoire_endless_healing');
      let n = 0;
      eachOwnTile(gs, this.id, (ref, tile) => {
        const cs = tile.contentState || (tile.contentState = {});
        const used = Number(cs.mugwortHealCount) || 0;
        if (used < max && produce(gs, { ref, itemId: 'item_mugwort', qty: 1 }) > 0) {
          cs.mugwortHealCount = used + 1;
          n += 1;
        }
        if (endless && (Number(cs.endlessHealCount) || 0) < 1) {
          if (reduceRandomCooldown(gs)) cs.endlessHealCount = 1;
        }
      });
      if (n > 0) devLog.info('[mugwort] onHeal +', n);
    }, this);

    // 【角色治疗时】：可追溯到治疗者；每块艾草每回合限 1 次
    HookDispatcher.register('onHealUnit', ({ gs, healer, target }) => {
      if (!hasBook(gs, 'grimoire_endless_healing')) return;
      if (healer !== gs.player || !target) return;
      eachOwnTile(gs, this.id, (_ref, tile) => {
        const cs = tile.contentState || (tile.contentState = {});
        if ((Number(cs.endlessHealByCount) || 0) >= 1) return;
        if (reduceRandomCooldown(gs)) cs.endlessHealByCount = 1;
      });
    }, this);

    registerSelfHook('onBlessed', this, ({ gs }, ref) => {
      const tile = getTile(gs, ref);
      if (!tile) return;
      const actual = HealSystem.healPlayerByPercent(gs, 0.25, { source: this.id });
      toast(`🍃 艾草祝福 回复 ${actual} 生命`, 1800);
    });
  },
});
