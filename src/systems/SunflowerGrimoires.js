// src/systems/SunflowerGrimoires.js
// 向日葵本批魔导书：相信着你（助力）、奇迹再现（复制特性 7 次/日末）、安可（50% 再给予）。
// 授予主流程在 FieldAuraSystem；本文件负责复制特性的计数、日末清理与 UI 读取。
import { HookDispatcher } from '../core/HookDispatcher.js';
import { contentEntries, getTile } from '../core/TileAccess.js';
import { isSuppressed } from './SuppressSystem.js';
import { triggerScopedTrait } from './TileTraitTrigger.js';
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';

const CATS = ['onDailyStart', 'onDailyEnd', 'onEnter', 'onBlessed'];

export function registerSunflowerGrimoires() {
  for (const cat of CATS) {
    HookDispatcher.register(cat, ({ gs, tileIdx, tileRef }) => {
      const ref = tileRef ?? tileIdx;
      const tile = getTile(gs, ref);
      const mt = tile?.contentState?.miracleTrait;
      if (!mt || mt.category !== cat) return;
      if (mt.day !== gs.day) return;
      if (isSuppressed(gs, ref)) return;
      const cs = tile.contentState;
      if (cs.miracleTriggering) return;
      cs.miracleTriggering = true;
      try {
        triggerScopedTrait(gs, ref, cat);
        mt.usesLeft = Math.max(0, Number(mt.usesLeft) - 1);
        if (mt.usesLeft <= 0) delete cs.miracleTrait;
      } finally {
        cs.miracleTriggering = false;
      }
    });
  }

  HookDispatcher.register('onDailyStart', ({ gs }) => {
    for (const { tile } of contentEntries(gs)) {
      const cs = tile?.contentState;
      if (!cs) continue;
      if (cs.miracleTrait && cs.miracleTrait.day < gs.day) delete cs.miracleTrait;
      if (typeof cs.helpBuffDay === 'number' && cs.helpBuffDay < gs.day) cs.helpBuffDay = null;
    }
    EventBus.emit(GE.STAT_CHANGE);
  });
}

export const SunflowerGrimoires = { registerSunflowerGrimoires };
export default SunflowerGrimoires;
