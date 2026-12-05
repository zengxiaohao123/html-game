// src/systems/TileTraitTrigger.js
// 让指定地块的某类特性「单独触发一次」（星心藏黄玉 / 奇迹再现用）。
// 注意：这是「视为触发」，不是玩家祈福；会消耗目标特性的每日次数（能模拟的设置 dailyFlags）。
import { HookDispatcher } from '../core/HookDispatcher.js';
import { getTile } from '../core/TileAccess.js';
import { normalizeTerrain } from '../data/terrains.js';
import { produce, CHANNEL } from './ProduceSystem.js';
import { FieldEffects } from './FieldEffects.js';
import { addPotatoStored, potatoCapacity } from './PotatoSystem.js';
import { addMushroomStored, spreadMushroom } from '../data/fields/mushroom.js';
import { addStarfruitGrowth } from '../data/fields/starfruit.js';
import { addPumpkinGrowth } from '../data/fields/pumpkin.js';
import { addFoolGrowth } from '../data/fields/fool.js';
import { addHopsStored } from '../data/fields/hops.js';
import { spawnCabbage, nearestEnemy } from './ProjectileSystem.js';
import { hasBook } from './GrimoireUtil.js';

const ID = {
  wheat: 'facility_wheat', rice: 'facility_rice', potato: 'facility_potato',
  strawberry: 'facility_strawberry', pea: 'facility_pea', corn: 'facility_corn',
  cabbage: 'facility_cabbage', wild: 'facility_wild_seed', dandelion: 'facility_dandelion',
  ghost: 'facility_ghost_grass', mugwort: 'facility_mugwort', hops: 'facility_hops',
  pumpkin: 'facility_pumpkin', fool: 'facility_fool', starfruit: 'facility_starfruit',
  mushroom: 'facility_mushroom', blackberry: 'facility_blackberry', sorrel: 'facility_sorrel',
  blue: 'facility_blue_star_fruit',
};

function dailyProduce(gs, ref, tile, contentId, category) {
  switch (contentId) {
    case ID.wheat: {
      let qty = category === 'onDailyStart' ? 2 : 0;
      if (category === 'onDailyStart' && normalizeTerrain(tile.terrain) === 'terrain_grass') qty += 1;
      if (qty > 0) {
        qty *= FieldEffects.harvestMultiplier(gs, ref);
        produce(gs, { ref, itemId: 'item_wheat', qty });
      }
      return;
    }
    case ID.rice: {
      if (category !== 'onDailyStart') return;
      let qty = 1 + (normalizeTerrain(tile.terrain) === 'terrain_water' ? 2 : 0);
      qty *= FieldEffects.harvestMultiplier(gs, ref);
      produce(gs, { ref, itemId: 'item_rice_straw', qty });
      return;
    }
    case ID.potato: {
      if (category !== 'onDailyStart') return;
      produce(gs, {
        ref, itemId: 'item_potato', qty: 3, channel: CHANNEL.STORE,
        apply: (k) => addPotatoStored(gs, tile, k),
      });
      return;
    }
    case ID.cabbage: {
      if (category !== 'onDailyStart') return;
      produce(gs, { ref, itemId: 'item_cabbage', qty: 2 });
      const target = nearestEnemy(gs, ref);
      if (target) spawnCabbage(gs, ref, target);
      return;
    }
    case ID.hops: {
      if (category === 'onDailyStart' || category === 'onDailyEnd') {
        produce(gs, {
          ref, itemId: 'item_hops', qty: 1, channel: CHANNEL.STORE,
          apply: (k) => addHopsStored(gs, tile, k),
        });
      }
      return;
    }
    case ID.mushroom: {
      if (category !== 'onDailyStart') return;
      let overflow = false;
      let added = 0;
      produce(gs, {
        ref, itemId: 'item_mushroom', qty: 2, channel: CHANNEL.STORE,
        apply: (k) => {
          const r = addMushroomStored(tile, k);
          if (r.overflow) overflow = true;
          added += r.added;
          return r.added;
        },
      });
      if (added > 0 && overflow) spreadMushroom(gs, ref);
      return;
    }
    case ID.pumpkin: {
      if (category !== 'onDailyEnd') return;
      addPumpkinGrowth(gs, ref, tile, 12);
      return;
    }
    case ID.fool: {
      if (category !== 'onDailyEnd') return;
      addFoolGrowth(gs, ref, tile, 12);
      return;
    }
    case ID.starfruit: {
      if (category === 'onDailyStart' || category === 'onDailyEnd') addStarfruitGrowth(gs, ref, tile, 8);
      return;
    }
    case ID.blackberry: {
      if (category !== 'onDailyStart') return;
      produce(gs, { ref, itemId: 'item_blackberry', qty: 2 });
      return;
    }
    case ID.sorrel: {
      if (category !== 'onDailyEnd') return;
      produce(gs, { ref, itemId: 'item_sorrel', qty: 4 });
      return;
    }
    default:
  }
}

/**
 * @param {object} gs
 * @param {*} ref
 * @param {'onDailyStart'|'onDailyEnd'|'onEnter'|'onBlessed'} category
 */
export function triggerScopedTrait(gs, ref, category) {
  const tile = getTile(gs, ref);
  if (!tile?.contentId) return false;
  if (category === 'onEnter') {
    HookDispatcher.fire('onEnter', { gs, tileIdx: ref, tileRef: ref, scoped: true });
    return true;
  }
  if (category === 'onBlessed') {
    // 视为受到祝福，但不视为玩家祈福一次；各田块自己的【受祝福时】由 hook 统一触发
    HookDispatcher.fire('onBlessed', { gs, tileIdx: ref, tileRef: ref, scoped: true, notPrayer: true });
    return true;
  }
  dailyProduce(gs, ref, tile, tile.contentId, category);
  return true;
}

export const TileTraitTrigger = { triggerScopedTrait };
export default TileTraitTrigger;
