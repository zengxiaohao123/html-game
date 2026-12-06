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
import { SKILLS, resolveSkillOwnerId } from '../../data/characters.js';
import { defineField, eachOwnTile, getTile, registerSelfHook, toast } from './fieldKit.js';

const HEAL_GAIN_BASE = 2;

/** 收集正在冷却的「技能」：普通技能卡 + 连携技实例；天赋不是技能，绝不进入候选 */
function skillCooldownCandidates(gs, roleId = null) {
  const out = [];
  const push = (bucket, key, skillId) => {
    const def = SKILLS[skillId];
    if (!def) return;
    const owner = resolveSkillOwnerId(gs, def);
    if (roleId && owner !== roleId) return;
    out.push({ bucket, key });
  };
  for (const [key, v] of Object.entries(gs?.skillCooldowns || {})) {
    if (!(Number(v) > 0)) continue;
    push('normal', key, key.startsWith('skill_') ? key.slice(6) : key);
  }
  for (const [key, v] of Object.entries(gs?.linkSkillCooldowns || {})) {
    if (!(Number(v) > 0)) continue;
    const i = key.indexOf('|');
    push('link', key, i >= 0 ? key.slice(i + 1) : key);
  }
  return out;
}

/** 随机使一个正在冷却的「技能」冷却 -1 回合；roleId 给定时只取该角色的技能 */
function reduceRandomCooldown(gs, roleId = null) {
  // 用户最终口径：减冷却对象是「技能」（放置实例），天赋单独分类、不参与
  const candidates = skillCooldownCandidates(gs, roleId);
  if (!candidates.length) return false;
  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  const map = picked.bucket === 'link' ? gs.linkSkillCooldowns : gs.skillCooldowns;
  map[picked.key] = Math.max(0, Number(map[picked.key]) - 1);
  if (map[picked.key] <= 0) delete map[picked.key];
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
    HookDispatcher.register('onHealUnit', ({ gs, healer, healerRoleId, target }) => {
      if (!hasBook(gs, 'grimoire_endless_healing')) return;
      if (healer !== gs.player || !target) return;
      eachOwnTile(gs, this.id, (_ref, tile) => {
        const cs = tile.contentState || (tile.contentState = {});
        if ((Number(cs.endlessHealByCount) || 0) >= 1) return;
        // 优先级：治疗者角色 → 该角色的技能；无法追溯时退回任意技能
        if (reduceRandomCooldown(gs, healerRoleId || null)) cs.endlessHealByCount = 1;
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
