// src/data/fields/hops.js
// 啤酒花田块（FAC-019）
// 【每一日开始时】【每一日结束时】【受祝福时】储存啤酒花*1（至多18）
// 【经过时】自动取走储存的啤酒花
// 啤酒花需要浇水，当相邻格的地形有水面时，激活特性：【产出时】产量+2
//
// 说明：不新增"浇水"操作，相邻（4 方向）存在水面地形即视为已浇水；
//       【产出时】+2 由 ProduceSystem 产出漏斗在该田块的基础产出之后叠加。

import { HookDispatcher } from '../../core/HookDispatcher.js';
import { produce, takeStoredToBag, CHANNEL } from '../../systems/ProduceSystem.js';
import { hasBook } from '../../systems/GrimoireUtil.js';
import {
  defineField, afterStorageChange, eachOwnTile, flagKey, registerSelfHook, stateOf, tileOf, toast,
} from './fieldKit.js';

export const HOPS_ID = 'facility_hops';
export const HOPS_MAX = 18;

export function hopsCap(gs) {
  return Math.max(0, HOPS_MAX - (hasBook(gs, 'grimoire_limited_brew') ? 6 : 0));
}

export function hopsStoredOf(tile, gs = null) {
  // 只读取真实存量，不按上限截断：限量特供使上限下降时，已超出的部分允许保留；
  // 只有存量回落到上限以下，后续产出才会继续（addHopsStored 以 cap - 存量 计算余量）。
  const n = Number(tile?.contentState?.hopsStored);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

export function addHopsStored(gs, tile, n) {
  const cs = stateOf(tile);
  const cap = hopsCap(gs);
  const before = hopsStoredOf(tile, gs);
  // 已超出下降后的上限：保留超出部分，停止继续生产（不截断已有存量）
  if (before >= cap) { cs.hopsStored = before; return 0; }
  cs.hopsStored = Math.min(cap, before + Math.max(0, Math.floor(n)));
  return cs.hopsStored - before;
}

export const HopsField = defineField({
  id: HOPS_ID,
  emoji: '🍺',
  value: 8,

  register() {
    HookDispatcher.register('onPlace', ({ gs, tileIdx, tileRef, contentId }) => {
      if (contentId !== this.id) return;
      const tile = tileOf(gs, tileRef ?? tileIdx);
      if (tile) stateOf(tile).hopsStored = hopsStoredOf(tile, gs);
    }, this);

    const storeOne = (hook) => ({ gs }) => {
      eachOwnTile(gs, this.id, (ref, tile) => {
        const key = flagKey(this.id, hook);
        if (tile.dailyFlags?.[key]) return;
        if (tile.dailyFlags) tile.dailyFlags[key] = true;
        const n = produce(gs, {
          ref, itemId: 'item_hops', qty: 1, channel: CHANNEL.STORE,
          apply: (k) => addHopsStored(gs, tile, k),
        });
        if (n > 0) afterStorageChange(gs, ref);
      });
    };

    HookDispatcher.register('onDailyStart', storeOne('dailyStart'), this);
    HookDispatcher.register('onDailyEnd', storeOne('dailyEnd'), this);

    registerSelfHook('onBlessed', this, ({ gs }, ref) => {
      const tile = tileOf(gs, ref);
      if (!tile) return;
      const n = produce(gs, {
        ref, itemId: 'item_hops', qty: 1, channel: CHANNEL.STORE, apply: (k) => addHopsStored(gs, tile, k),
      });
      afterStorageChange(gs, ref);
      const cap = hopsCap(gs);
      if (n > 0) toast(`✨ 储存 +${n} 啤酒花（${hopsStoredOf(tile, gs)}/${cap}）`, 2000);
      else toast(`🍺 储存已满（${cap}/${cap}），本次不产出`, 2000);
    });

    registerSelfHook('onPass', this, ({ gs }, ref) => {
      const tile = tileOf(gs, ref);
      if (!tile) return;
      const qty = hopsStoredOf(tile, gs);
      if (qty <= 0) return;
      stateOf(tile).hopsStored = 0;
      takeStoredToBag(gs, ref, 'item_hops', qty);
      afterStorageChange(gs, ref);
      toast(`🧺 取走啤酒花 ×${qty}`, 2000);
    });
  },
});
