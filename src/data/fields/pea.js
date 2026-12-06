// src/data/fields/pea.js
// 豌豆田块（FAC-005）
// 基础：【使用技能时】储存豌豆*1（至多 10，每 2 回合限 1 次）；【进入时】可取走；【受祝福时】自动取走
// 本批魔导书：
//   《豌豆射手》特性修改为同时发射豌豆投射物；《双发射手》上限+10、每次产出/发射+1；
//   《杂交豌豆》每次事件内同种随机变体，共用储存上限。

import { HookDispatcher } from '../../core/HookDispatcher.js';
import { devLog } from '../../core/Logger.js';
import { tileRefKey } from '../../core/TileAccess.js';
import { syncPumpkin } from '../../systems/PassiveItemSystem.js';
import { isSuppressed } from '../../systems/SuppressSystem.js';
import {
  PEA_BASE_CAP, peaCapacity, triggerPeaField, harvestAllPeas, storedPeaTotal,
} from '../../systems/PeaGrimoires.js';
import {
  afterStorageChange, defineField, eachOwnTile, getTile, isMine, refreshTile, registerSelfHook, stateOf, toast,
} from './fieldKit.js';

export const PEA_MAX = PEA_BASE_CAP;

export const PeaField = defineField({
  id: 'facility_pea',
  emoji: '🫛',
  value: 4,

  register() {
    HookDispatcher.register('onUseSkill', ({ gs }) => {
      if (gs.capacity?.friendlyOverloaded) {
        devLog.info('[pea] skip：友善生物超载（friendlyOverloaded）');
        return;
      }
      // 压制中的豌豆不沉默玩家：跳过但写入程序员日志，便于排查「放久了不再生产/攻击」
      eachOwnTile(gs, this.id, (ref, tile) => {
        if (isSuppressed(gs, ref)) {
          devLog.info('[pea] skip：地块被压制', tileRefKey(ref), 'until day', tile?.contentState?.suppressUntilDay);
          return;
        }
        const state = stateOf(tile);
        const turn = Number(gs.turn) || 0;
        const day = Number(gs.day) || 0;
        const lastTurn = Number(state.peaLastSkillTurn ?? -999);
        const lastDay = Number(state.peaLastSkillDay ?? -1);
        // 跨日 gs.turn 会归零：旧回合数必须作废，否则会误判“冷却未到”而看起来永久失效
        const stale = !Number.isFinite(lastTurn) || lastDay !== day || turn < lastTurn;
        if (!stale && turn - lastTurn < 2) {
          devLog.info('[pea] skip：2 回合冷却未到（day', day, 'turn', turn, '/ last day', lastDay, 'turn', lastTurn, '）');
          return;
        }
        state.peaLastSkillTurn = turn;
        state.peaLastSkillDay = day;
        const r = triggerPeaField(gs, ref, tile);
        devLog.info('[pea] tile', tileRefKey(ref), r.variant, 'x', r.added, '(turn', gs.turn, '), now', storedPeaTotal(tile));
        refreshTile(gs, ref);
      }, { skipSuppressed: false });
      syncPumpkin(gs);
    }, this);

    HookDispatcher.register('onEveryNTurn', () => {
      // 每 2 回合限 1 次由 onUseSkill 的 turn 差判断
    }, this);

    HookDispatcher.register('onEnter', ({ gs, tileIdx, tileRef }) => {
      if (!isMine(gs, tileRef ?? tileIdx, this.id)) return;
      devLog.info('[pea] onEnter (manual harvest via InfoPanel now)');
    }, this);

    registerSelfHook('onBlessed', this, ({ gs }, ref) => {
      const tile = getTile(gs, ref);
      if (!tile) return;
      const stored = storedPeaTotal(tile);
      if (stored <= 0) return;
      const taken = harvestAllPeas(gs, ref);
      toast(`✨ 祝福自动收获 +${taken} 豌豆`, 2000);
      afterStorageChange(gs, ref);
    });
  },
});
