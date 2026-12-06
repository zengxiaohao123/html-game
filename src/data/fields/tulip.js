// src/data/fields/tulip.js
// 郁金香花田（FAC-003）
// 【每一日开始时】价值随机 -4 ~ +10（cs.tulipValues 为多株独立价值数组；对外每株夹 0 后求和显示）
// 【受祝福时】立即使价值波动 2 次
//
// 魔导书「泡沫」→ -11~+18；「郁金香，简单！」把节点改为【每回合开始时】-4~+9，并允许叠放（至多 99 株）。
// 一个田块内多株郁金香波动时共用一次随机结果（增量相同），新叠放的郁金香拥有独立初始价值。

import { HookDispatcher } from '../../core/HookDispatcher.js';
import { devLog } from '../../core/Logger.js';
import { contentEntries, tileRefKey } from '../../core/TileAccess.js';
import { applyTulipFluctuation, consumeTulipNoFluct, tulipDisplayValue } from '../../systems/TulipSystem.js';
import { isSuppressed } from '../../systems/SuppressSystem.js';
import { defineField, flagKey, getTile, refreshTile, registerSelfHook, toast } from './fieldKit.js';

export const TulipField = defineField({
  id: 'facility_tulip',
  emoji: '🌷',
  value: 8,

  register() {
    HookDispatcher.register('onDailyStart', ({ gs }) => {
      for (const { ref, tile: t } of contentEntries(gs)) {
        if (t.contentId !== this.id) continue;
        // 【压制】禁用该地块所有特性，不做例外
        if (isSuppressed(gs, ref)) continue;
        // 刚放置 / 刚叠放：下一次波动延后，先保持初始价值
        if (consumeTulipNoFluct(gs, t)) {
          devLog.info('[tulip] 放置当回合不波动 → 保持初始价值');
          continue;
        }
        const key = flagKey(this.id, 'onDailyStart');
        if (t.dailyFlags[key]) continue;
        t.dailyFlags[key] = true;
        const value = applyTulipFluctuation(gs, t, 'daily', ref);
        devLog.info('[tulip] tile', tileRefKey(ref), 'value →', value);
      }
    }, this);

    registerSelfHook('onBlessed', this, ({ gs }, ref) => {
      const tile = getTile(gs, ref);
      // 立即使价值波动 2 次（每株加同一个增量；泡沫区间 / 简单！节点按当前生效规则）
      applyTulipFluctuation(gs, tile, 'bless', ref);
      toast(`✨ 郁金香祝福 +2 次波动，当前值 ${tulipDisplayValue(gs, tile, ref)}`, 2000);
      refreshTile(gs, ref);
    });
  },
});
