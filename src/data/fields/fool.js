// src/data/fields/fool.js
// 呆瓜田块（FAC-026，南瓜变体）
// 南瓜的全部特性，但成长阈值 300、产物为呆瓜、价值为南瓜作物的 1000%。
// 本质是南瓜变体：享受所有南瓜魔导书；不提供单独的魔导书。

import { HookDispatcher } from '../../core/HookDispatcher.js';
import { EventBus } from '../../core/EventBus.js';
import { GE } from '../../core/GameEvents.js';
import { Random } from '../../core/Random.js';
import { addItem } from '../../systems/InventorySystem.js';
import { produce, CHANNEL } from '../../systems/ProduceSystem.js';
import { isPumpkinKind } from '../../systems/GrimoireImmunity.js';
import { defineField, afterStorageChange, eachOwnTile, registerSelfHook, stateOf, tileOf, toast } from './fieldKit.js';

export const FOOL_ID = 'facility_fool';
export const FOOL_THRESHOLD = 300;
export const FOOL_DAILY_GROWTH = 12;
export const FOOL_BLESS_GROWTH = 30;
export const FOOL_FIELD_DROP_RATE = 0.5;

export function foolGrowthOf(tile) {
  const n = Number(tile?.contentState?.foolGrowth);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

export function foolStoredOf(tile) {
  const n = Number(tile?.contentState?.foolStored);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, Math.floor(n))) : 0;
}

export function addFoolGrowth(gs, ref, tile, amount) {
  const cs = stateOf(tile);
  const wasFull = foolStoredOf(tile) >= 1;
  cs.foolGrowth = Math.min(FOOL_THRESHOLD, foolGrowthOf(tile) + amount);
  if (foolGrowthOf(tile) < FOOL_THRESHOLD || wasFull) return { stored: 0, fieldDrop: false };

  let stored = 0;
  produce(gs, {
    ref, itemId: 'item_fool_melon', qty: 1, channel: CHANNEL.STORE,
    apply: (k) => {
      const before = foolStoredOf(tile);
      cs.foolStored = Math.min(1, before + k);
      stored = cs.foolStored - before;
      return stored;
    },
  });
  let fieldDrop = false;
  if (stored > 0 && Random.chance(FOOL_FIELD_DROP_RATE)) {
    addItem(gs, FOOL_ID, 1);
    fieldDrop = true;
    EventBus.emit(GE.TOAST_SHOW, { text: '🎃 额外获得呆瓜田块 ×1（已放入背包）', duration: 2200 });
  }
  return { stored, fieldDrop };
}

export const FoolField = defineField({
  id: FOOL_ID,
  emoji: '🎃',
  value: 2,

  register() {
    HookDispatcher.register('onPlace', ({ gs, tileIdx, tileRef, contentId }) => {
      if (contentId !== this.id) return;
      const tile = tileOf(gs, tileRef ?? tileIdx);
      if (tile) {
        const cs = stateOf(tile);
        cs.foolGrowth = foolGrowthOf(tile);
        cs.foolStored = foolStoredOf(tile);
      }
    }, this);

    HookDispatcher.register('onDailyEnd', ({ gs }) => {
      eachOwnTile(gs, this.id, (ref, tile) => {
        addFoolGrowth(gs, ref, tile, FOOL_DAILY_GROWTH);
        afterStorageChange(gs, ref);
      });
    }, this);

    registerSelfHook('onBlessed', this, ({ gs }, ref) => {
      const tile = tileOf(gs, ref);
      if (!tile) return;
      addFoolGrowth(gs, ref, tile, FOOL_BLESS_GROWTH);
      afterStorageChange(gs, ref);
      toast(`✨ 成长值 +${FOOL_BLESS_GROWTH}（${foolGrowthOf(tile)}/${FOOL_THRESHOLD}）`, 2200);
    });
  },
});
