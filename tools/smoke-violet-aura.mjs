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
import { SKILLS } from '../src/data/characters.js';
import { fieldContentRows } from '../src/data/fieldTraits.js';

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
check(emptyTraits.length === 1 && emptyTraits[0].includes('获得金币'),
  '空地块：只获得庭院香气（忠贞只授予价值类田块）', emptyTraits);

// 同一块香气覆盖格依次换成四类地块内容，信息区都必须能读到临时特性
const tile1 = gs.map.outerTiles[1];
tile1.contentId = 'resource_shop';
check(violetTempTraitsFor(gs, 1).length === 1, '商店（资源）：信息区能读到庭院临时特性', violetTempTraitsFor(gs, 1));
tile1.contentId = 'facility_home';
check(violetTempTraitsFor(gs, 1).length === 1, '家（设施）：信息区能读到庭院临时特性', violetTempTraitsFor(gs, 1));
tile1.contentId = SKILLS[Object.keys(SKILLS)[0]].id;
check(violetTempTraitsFor(gs, 1).length === 1, '技能卡（技能）：信息区能读到庭院临时特性', violetTempTraitsFor(gs, 1));
tile1.contentId = 'facility_wheat';
check(violetTempTraitsFor(gs, 1).length === 1, '非价值田块：不显示忠贞临时特性', violetTempTraitsFor(gs, 1));
tile1.contentId = 'facility_tulip';
tile1.contentState = { tulipValues: [3] };
check(violetTempTraitsFor(gs, 1).length === 2, '价值类田块：庭院 + 忠贞两条临时特性', violetTempTraitsFor(gs, 1));
tile1.contentId = null;
tile1.contentState = {};

// 非田块内容也走同一特性行管线：临时特性必须在信息区数据里；压制时变红
const shopRows = fieldContentRows(gs, 'resource_shop', {
  extraTraits: [{ text: '💜 紫罗兰香气：【经过时】获得金币1' }],
});
check(shopRows.some((r) => r.text.includes('紫罗兰香气')), '商店信息区数据包含紫罗兰香气临时特性', shopRows);
const suppressedRows = fieldContentRows(gs, 'facility_home', {
  suppressed: true,
  extraTraits: [{ text: '💜 紫罗兰香气：【经过时】获得金币1' }],
});
check(suppressedRows.filter((r) => r.kind === 'trait').every((r) => r.suppressed),
  '被压制时设施信息区的临时特性同样红底删除线', suppressedRows);

const gold0 = getGold(gs);
HookDispatcher.fire('onPass', { gs, tileIdx: 1 });
check(getGold(gs) === gold0 + 1, '经过香气空地块：庭院香气 +1 金币', getGold(gs));

HookDispatcher.fire('onPass', { gs, tileIdx: 7 });
check(JSON.stringify(gs.map.outerTiles[7].contentState.tulipValues) === '[7]',
  '经过香气作物地块：忠贞分别 +4（单株 3 → 7）', gs.map.outerTiles[7].contentState.tulipValues);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
