// 实时投射物回归：RealtimeClock 的 dt 是毫秒，ProjectileSystem 用秒。
// 若漏了 /1000，卷心菜/豌豆会“发射但不造成伤害”。
// 用法：node tools/smoke-realtime-combat.mjs

import { createInitialState } from '../src/state/gameState.js';
import { HookDispatcher } from '../src/core/HookDispatcher.js';
import { registerFacilities } from '../src/data/facilities.js';
import { initGrimoireBatch } from '../src/systems/GrimoireBatchSystem.js';
import { EventBus } from '../src/core/EventBus.js';
import { GE } from '../src/core/GameEvents.js';
import { getRealtimeClock } from '../src/systems/RealtimeClock.js';
import { triggerPeaField } from '../src/systems/PeaGrimoires.js';

let pass = 0, fail = 0;
function check(cond, msg, detail) {
  if (cond) { pass++; console.log(`  ✅ ${msg}`); }
  else { fail++; console.log(`  ❌ ${msg}`, detail ?? ''); }
}
const enemy = () => ({
  id: 'e1', kind: 'slime', name: '史莱姆', category: 'danger',
  hp: 100, maxHp: 100, pos: { x: 1.5, y: 0.5 }, radius: 0.3, activeBuffs: [],
});

const gs = createInitialState();
initGrimoireBatch(() => gs);
HookDispatcher.clearAll();
registerFacilities();
EventBus.emit(GE.BOOT, { gs });

let e = enemy();
gs.creatures = [e];
let t = gs.map.outerTiles[0];
t.contentId = 'facility_cabbage'; t.contentState = {};
HookDispatcher.fire('onDailyStart', { gs });
check(gs.projectiles.length === 1, '卷心菜日初投掷 1 个投射物', gs.projectiles.length);
for (let i = 0; i < 100; i++) getRealtimeClock().advance(200);
check(e.hp < 100, '卷心菜经实时步进后造成实际伤害', e.hp);

e = enemy();
e.pos = { x: 1.5, y: 1.5 }; // 栅栏中心：便于验证“随机方向朝内”的一发能命中
gs.creatures = [e];
gs.projectiles = [];
t = gs.map.outerTiles[1];
t.contentId = 'facility_pea'; t.contentState = {};
const origRandom = Math.random;
Math.random = () => 0.5; // 固定随机方向为朝栅栏中心，仅用于断言伤害，不改变游戏内随机行为
let r;
try {
  r = triggerPeaField(gs, 1, t);
} finally {
  Math.random = origRandom;
}
check(r && r.count === 2, '持有《豌豆射手》时发射 2 发豌豆', r);
for (let i = 0; i < 100; i++) getRealtimeClock().advance(200);
check(e.hp < 100, '豌豆随机朝内发射并经实时步进造成实际伤害', e.hp);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
