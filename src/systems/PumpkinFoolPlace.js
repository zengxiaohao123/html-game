// src/systems/PumpkinFoolPlace.js
// 呆瓜：【放置时】5% 概率把新放置的南瓜田块变为呆瓜田块（只对新放置生效）。
import { HookDispatcher } from '../core/HookDispatcher.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { Random } from '../core/Random.js';
import { tileOf, toast } from '../data/fields/fieldKit.js';
import { hasBook } from './GrimoireUtil.js';

export function registerPumpkinFoolPlace() {
  HookDispatcher.register('onPlace', ({ gs, tileIdx, tileRef, contentId }) => {
    if (contentId !== 'facility_pumpkin') return;
    if (!hasBook(gs, 'grimoire_fool')) return;
    if (!Random.chance(0.05)) return;
    const ref = tileRef ?? tileIdx;
    const tile = tileOf(gs, ref);
    if (!tile) return;
    tile.contentId = 'facility_fool';
    tile.contentState = { foolGrowth: 0, foolStored: 0 };
    EventBus.emit(GE.TILE_UPDATED, { tileIdx: typeof ref === 'number' ? ref : undefined });
    toast('🎃 呆瓜：南瓜田块变成了呆瓜田块！', 2400);
  });
}

export default registerPumpkinFoolPlace;
