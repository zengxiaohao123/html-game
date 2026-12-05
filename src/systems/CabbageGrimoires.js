// src/systems/CabbageGrimoires.js
// 卷心菜本批魔导书：迅捷打击（每回合向最近敌人投掷）、逐层剥开/招财白菜（投射物 onHit 在 ProjectileSystem）。
import { HookDispatcher } from '../core/HookDispatcher.js';
import { eachOwnTile } from '../data/fields/fieldKit.js';
import { isSuppressed } from './SuppressSystem.js';
import { spawnCabbage, nearestEnemy } from './ProjectileSystem.js';
import { hasBook } from './GrimoireUtil.js';

export const CABBAGE_ID = 'facility_cabbage';

export function registerCabbageGrimoires() {
  HookDispatcher.register('onTurnStart', ({ gs }) => {
    if (!hasBook(gs, 'grimoire_swift_strike')) return;
    eachOwnTile(gs, CABBAGE_ID, (ref) => {
      if (isSuppressed(gs, ref)) return;
      const target = nearestEnemy(gs, ref);
      if (!target) return;
      spawnCabbage(gs, ref, target);
    });
  });
}

export const CabbageGrimoires = { CABBAGE_ID, registerCabbageGrimoires };
export default CabbageGrimoires;
