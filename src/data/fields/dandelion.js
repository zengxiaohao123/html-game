// src/data/fields/dandelion.js
// 蒲公英田块（FAC-014）
// 【放置时】【受祝福时】储存蒲公英*1（至多 1）
// 【移动后】按本次移动的曼哈顿距离提升储存蒲公英价值（初始 1）
// 可随时采摘：获得等同当前价值的蒲公英 ×1，并失去该地块内容
//
// 每移动 1 格曼哈顿距离价值 +1（初始 1）；使用载具移动按起点到落点计算。

import { HookDispatcher } from '../../core/HookDispatcher.js';
import { EventBus } from '../../core/EventBus.js';
import { GE } from '../../core/GameEvents.js';
import { contentEntries } from '../../core/TileAccess.js';
import { syncPumpkin } from '../../systems/PassiveItemSystem.js';
import { isSuppressed } from '../../systems/SuppressSystem.js';
import { hasBook, grantItem } from '../../systems/GrimoireUtil.js';
import { gainVehicle } from '../../systems/VehicleSystem.js';
import { drawFromPool } from '../../systems/RandomPool.js';
import { defineField, getTile, isMine, refreshTile, toast } from './fieldKit.js';

/** 精灵与自由之风：记录蒲公英价值累计提升（每 25 点 1 个 momo 图腾，本日至多 3 次） */
export function recordDandelionValueGain(gs, gain) {
  if (!(gain > 0) || !hasBook(gs, 'grimoire_spirit_wind')) return 0;
  if (typeof gs.dandelionTotemDay !== 'number' || gs.dandelionTotemDay !== gs.day) {
    gs.dandelionTotemDay = gs.day;
    gs.dandelionTotemsToday = 0;
  }
  gs.dandelionValueGained = (Number(gs.dandelionValueGained) || 0) + gain;
  let grants = 0;
  while (gs.dandelionValueGained >= 25 && (gs.dandelionTotemsToday || 0) < 3) {
    gs.dandelionValueGained -= 25;
    gs.dandelionTotemsToday = (gs.dandelionTotemsToday || 0) + 1;
    gainVehicle(gs, 'vehicle_totem_momo');
    grants += 1;
  }
  if (grants > 0) toast(`🌼 精灵与自由之风：获得 momo 图腾 ×${grants}`, 2000);
  return grants;
}

export const DandelionField = defineField({
  id: 'facility_dandelion',
  emoji: '🌼',
  value: 1,

  register() {
    const ensureStored = (tile) => {
      const st = tile.contentState || (tile.contentState = {});
      if (!st.dandelionStored) {
        st.dandelionStored = true;
        st.dandelionValue = st.dandelionValue || 1;
      }
      return st;
    };

    HookDispatcher.register('onPlace', ({ gs, tileIdx, tileRef }) => {
      const ref = tileRef ?? tileIdx;
      if (!isMine(gs, ref, this.id)) return;
      if (isSuppressed(gs, ref)) return; // 【压制】禁用该地块所有特性
      const tile = getTile(gs, ref);
      const st = ensureStored(tile);
      st.dandelionValue = 1;
      refreshTile(gs, ref);
      syncPumpkin(gs); // A-12：储存作物数 +1
    }, this);

    HookDispatcher.register('onBlessed', ({ gs, tileIdx, tileRef }) => {
      const ref = tileRef ?? tileIdx;
      if (!isMine(gs, ref, this.id)) return;
      if (isSuppressed(gs, ref)) return; // 【压制】禁用该地块所有特性
      const tile = getTile(gs, ref);
      ensureStored(tile);   // 已储存则不叠加（至多 1 个）
      toast(`✨ 蒲公英价值提升至 ${Math.max(0, tile.contentState.dandelionValue)}`, 1800);
      refreshTile(gs, ref);
    }, this);

    // onMoveEnd：params.distance = 本次移动的曼哈顿距离（由 MovementSystem 传入）
    HookDispatcher.register('onMoveEnd', ({ gs, distance = 0 }) => {
      if (distance <= 0) return;
      const drifting = hasBook(gs, 'grimoire_drifting_wind');
      const mult = drifting ? 1.5 : 1;
      const gain = distance * mult;
      const tiles = contentEntries(gs).filter(e => e.tile.contentId === this.id);
      let totalGain = 0;
      for (const { ref, tile: t } of tiles) {
        if (isSuppressed(gs, ref)) continue; // 【压制】禁用该地块所有特性
        const st = t.contentState || (t.contentState = {});
        if (!st.dandelionStored) continue;
        st.dandelionValue = (st.dandelionValue || 1) + gain;
        totalGain += gain;
      }
      if (tiles.length) EventBus.emit(GE.TILE_UPDATED);
      // 精灵与自由之风与「只是飘零风中」是两本独立魔导书：价值累计单独结算
      if (totalGain > 0) recordDandelionValueGain(gs, totalGain);
    }, this);

    // 只是飘零风中：【祈福时】自动采摘蒲公英（任意祈福事件；不视为单独一次祈福）
    HookDispatcher.register('onBlessed', ({ gs, notPrayer }) => {
      if (notPrayer) return;
      if (!hasBook(gs, 'grimoire_drifting_wind')) return;
      const tiles = contentEntries(gs).filter(e => e.tile.contentId === this.id);
      let picked = 0;
      for (const { ref, tile } of tiles) {
        if (isSuppressed(gs, ref)) continue;
        const st = tile.contentState || {};
        if (!st.dandelionStored) continue;
        const value = Math.max(0, Number(st.dandelionValue) || 1);
        grantItem(gs, 'item_dandelion', 1, { value });
        if (hasBook(gs, 'grimoire_northern_journey') && value >= 50) {
          const picks = drawFromPool('POOL-03', 2, { gs });
          for (const p of picks) grantItem(gs, p.id, 1);
        }
        tile.contentId = null;
        tile.contentState = {};
        picked += 1;
        refreshTile(gs, ref);
      }
      if (picked > 0) {
        syncPumpkin(gs);
        toast(`🌼 只是飘零风中：自动采摘 ${picked} 株蒲公英`, 1800);
      }
    }, this);
  },
});
