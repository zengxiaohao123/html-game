// 紫罗兰香气回归：魔导书 hook 在 clearAll 后仍生效；空地块临时特性可即时刷新。
// 用法：node tools/smoke-violet-aura.mjs

import { createInitialState } from '../src/state/gameState.js';
import { HookDispatcher } from '../src/core/HookDispatcher.js';
import { registerFacilities } from '../src/data/facilities.js';
import { initGrimoireBatch } from '../src/systems/GrimoireBatchSystem.js';
import { EventBus } from '../src/core/EventBus.js';
import { GE } from '../src/core/GameEvents.js';
import { getGold } from '../src/systems/GoldSystem.js';
import { violetTempTraitsFor } from '../src/systems/VioletGrimoires.js';

let pass = 0, fail = 0;
function check(cond, msg, detail) {
  if (cond) { pass++; console.log(`  ✅ ${msg}`); }
  else { fail++; console.log(`  ❌ ${msg}`, detail ?? ''); }
}

const gs = createInitialState();
initGrimoireBatch(() => gs);
HookDispatcher.clearAll();       // 模拟 GameDirector.start()
registerFacilities();
EventBus.emit(GE.BOOT, { gs });  // 真实开局顺序：BOOT 后必须重新挂魔导书 hook

gs.map.outerTiles[0].contentId = 'facility_lavender';
gs.map.outerTiles[0].contentState = {};
gs.map.outerTiles[1].contentId = null;
gs.map.outerTiles[1].contentState = {};
gs.map.outerTiles[7].contentId = 'facility_tulip';
gs.map.outerTiles[7].contentState = { tulipValues: [3] };

const updated = new Set();
EventBus.on(GE.TILE_UPDATED, (p) => { if (p.tileIdx != null) updated.add(p.tileIdx); });
EventBus.emit(GE.TILE_CONTENT_CHANGED, {
  tileIdx: 0, oldContentId: null, newContentId: 'facility_lavender',
});

check(updated.has(1), '紫罗兰放下后，香气范围内空地块收到 TILE_UPDATED', [...updated]);
const emptyTraits = violetTempTraitsFor(gs, 1);
check(emptyTraits.length === 2, '空地块能立即读取两条紫罗兰临时特性', emptyTraits);

const gold0 = getGold(gs);
HookDispatcher.fire('onPass', { gs, tileIdx: 1 });
check(getGold(gs) === gold0 + 1, '经过香气空地块：庭院香气 +1 金币', getGold(gs));

HookDispatcher.fire('onPass', { gs, tileIdx: 7 });
check(JSON.stringify(gs.map.outerTiles[7].contentState.tulipValues) === '[7]',
  '经过香气作物地块：忠贞分别 +4（单株 3 → 7）', gs.map.outerTiles[7].contentState.tulipValues);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
