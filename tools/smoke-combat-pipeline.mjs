// tools/smoke-combat-pipeline.mjs
// 第一段：战斗 / 治疗数值管线 + 结界 + 价值倍率 回归
// 用法：node tools/smoke-combat-pipeline.mjs

globalThis.localStorage = {
  _m: new Map(),
  getItem(id) { return this._m.has(id) ? this._m.get(id) : null; },
  setItem(id, v) { this._m.set(id, String(v)); },
  removeItem(id) { this._m.delete(id); },
};

import { createInitialState } from '../src/state/gameState.js';
import { CombatSystem, calculateDamage } from '../src/systems/CombatSystem.js';
import { HealSystem } from '../src/systems/HealSystem.js';
import * as ShieldSystem from '../src/systems/ShieldSystem.js';
import { AuraSystem } from '../src/systems/AuraSystem.js';
import { ValueSystem } from '../src/systems/ValueSystem.js';
import { HookDispatcher } from '../src/core/HookDispatcher.js';
import { refXY } from '../src/core/TileAccess.js';
import { GE } from '../src/core/GameEvents.js';

let pass = 0, fail = 0;
function check(cond, msg, detail) {
  if (cond) { pass++; console.log(`  ✅ ${msg}`); }
  else { fail++; console.log(`  ❌ ${msg}`, detail ?? ''); }
}

function probeGS() {
  const gs = createInitialState();
  return {
    player: gs.player,
    map: gs.map,
    inventory: { items: [], outbox: [] },
    team: {},
    flags: {},
    activeBuffs: [],
    creatures: [],
  };
}

function noCrit() { const orig = Math.random; Math.random = () => 0.99; return () => { Math.random = orig; }; }
function forceCrit() { const orig = Math.random; Math.random = () => 0; return () => { Math.random = orig; }; }

console.log('═══ 1. 抗性乘区：0 抗无收益 / 下限 0 / 上限 90 ═══');
{
  const gs = probeGS();
  const mk = (resist) => ({ kind: 'dummy', hp: 1000, maxHp: 1000, activeBuffs: [], resistances: { fire: resist } });
  let restore = noCrit();
  const r0 = calculateDamage({ atk: 100, defender: mk(0), element: 'fire', gs, player: gs.player });
  const rNeg = calculateDamage({ atk: 100, defender: mk(-50), element: 'fire', gs, player: gs.player });
  const r30 = calculateDamage({ atk: 100, defender: mk(30), element: 'fire', gs, player: gs.player });
  const r200 = calculateDamage({ atk: 100, defender: mk(200), element: 'fire', gs, player: gs.player });
  restore();
  check(r0.finalDamage === 100, `0 抗 → 100（实际 ${r0.finalDamage}）`);
  check(rNeg.finalDamage === 100, `负抗被约束到 0 → 100，减抗无收益（实际 ${rNeg.finalDamage}）`);
  check(r30.finalDamage === 70, `30 抗 → 70（实际 ${r30.finalDamage}）`);
  check(r200.finalDamage === 10, `200 抗被约束到 90 → 10（实际 ${r200.finalDamage}）`);
}

console.log('\n═══ 2. 伤害加成加算 / 最终伤害加成逐项乘算 ═══');
{
  const gs = probeGS();
  gs.player.damageBonus = 0.2;
  gs.player.elementDamageBonus = { fire: 0.5 };
  gs.activeBuffs.push({ id: 'x_atk', remainingTurns: 1, params: { damageBonus: 0.3 } });
  gs.activeBuffs.push({ id: 'x_ele', remainingTurns: 1, params: { elementDamageBonus: 0.25, element: 'fire' } });
  const d = { kind: 'dummy', hp: 10000, maxHp: 10000, activeBuffs: [] };
  const restore = noCrit();
  const r = calculateDamage({ atk: 100, defender: d, element: 'fire', gs, player: gs.player });
  restore();
  // 100 × (1+0.75) 元素 × (1+0.5) 伤害加成 = 262.5 → 262
  check(r.finalDamage === 262, `元素加成 75% 与伤害加成 50% 各自乘区 → 262（实际 ${r.finalDamage}）`);

  const gs2 = probeGS();
  gs2.player.finalDamageBonuses = [0.25, 0.25, 0.25, 0.25, 0.25, 0.25];
  const d2 = { kind: 'dummy', hp: 10000, maxHp: 10000, activeBuffs: [] };
  const r2no = noCrit();
  const r2 = calculateDamage({ atk: 100, defender: d2, element: 'physical', gs: gs2, player: gs2.player });
  r2no();
  // 100 × 1.25^6 = 381.469… → 381
  check(r2.finalDamage === 381, `6 个「提升至 125%」逐项乘算 → 381（实际 ${r2.finalDamage}）`);
}

console.log('\n═══ 3. 真实伤害：吃暴击/伤害加成/易伤，无视抗性/减伤/护盾 ═══');
{
  const gs = probeGS();
  gs.player.damageBonus = 0.5;
  gs.player.realDamageBonus = 0.2;
  const d = {
    kind: 'dummy', hp: 1000, maxHp: 1000,
    resistances: { fire: 80 }, damageReduction: 0.5,
    shields: [{ amount: 100, remainingTurns: 1 }],
    activeBuffs: [{ id: 'vulnerable', remainingTurns: 2, params: { strength: 0.3 } }],
  };
  const restore = forceCrit();
  const r = calculateDamage({ atk: 100, defender: d, element: 'fire', gs, player: gs.player, realDamage: true });
  restore();
  // 100 × 1.5(暴击) × 1.5(伤害加成) × 1.2(真实加成) × 1.3(易伤) = 351
  check(r.isCrit === true, '真实伤害吃暴击');
  check(r.finalDamage === 351, `真实伤害乘区正确 → 351（实际 ${r.finalDamage}）`);
  check(ShieldSystem.getShieldTotal(d) === 100, '真实伤害不消耗护盾');
}

console.log('\n═══ 4. 减伤 / 易伤同名取最高 ═══');
{
  const gs = probeGS();
  const d = {
    kind: 'dummy', hp: 1000, maxHp: 1000, damageReduction: 0.4,
    activeBuffs: [
      { id: 'vulnerable', remainingTurns: 2, params: { strength: 0.3 } },
      { id: 'vulnerable', remainingTurns: 2, params: { strength: 0.5 } },
    ],
  };
  const restore = noCrit();
  const r = calculateDamage({ atk: 100, defender: d, element: 'physical', gs, player: gs.player });
  restore();
  // 100 × (1-0.4) × (1+0.5) = 90
  check(r.finalDamage === 90, `减伤 40% × 易伤取最高 50% → 90（实际 ${r.finalDamage}）`);
}

console.log('\n═══ 5. 护盾：部分吸收 / 完全吸收 / 1 回合到期 ═══');
{
  const gs = probeGS();
  const mk = (amount) => ({
    kind: 'dummy', hp: 1000, maxHp: 1000, activeBuffs: [],
    shields: [{ amount, remainingTurns: 1 }],
  });
  const restore = noCrit();
  const part = mk(30);
  const r1 = calculateDamage({ atk: 50, defender: part, element: 'physical', gs, player: gs.player });
  check(part.hp === 980 && r1.absorbed === 30 && r1.hpDamage === 20, `部分吸收：盾 30 + 血 20（实际 hp ${part.hp}）`);

  const full = mk(100);
  const r2 = calculateDamage({ atk: 50, defender: full, element: 'physical', gs, player: gs.player });
  restore();
  check(full.hp === 1000 && r2.absorbed === 50 && r2.hpDamage === 0 && r2.damaged === false,
    '完全吸收：不掉血、只视为受到攻击');
  check(ShieldSystem.getShieldTotal(full) === 50, '完全吸收后剩余护盾 50');

  ShieldSystem.tickShields(full, 1);
  check(ShieldSystem.getShieldTotal(full) === 0, '护盾持续 1 回合后到期');
}

console.log('\n═══ 6. 治疗效率 / 受治疗效率 / 满血溢出 ═══');
{
  const gs = createInitialState();
  gs.player.hp = 50;
  gs.player.healEfficiency = 1.5;
  gs.player.healReceivedEfficiency = 1.2;
  const actual = HealSystem.healPlayer(gs, 10, { source: 'test' });
  // floor(10 × 1.5 × 1.2) = 18
  check(actual === 18 && gs.player.hp === 68, `两个效率乘区相乘 → 18（实际 ${actual}）`);

  const events = [];
  HookDispatcher.register('onHeal', ({ amount, overheal, healed }) => events.push({ amount, overheal, healed }));
  gs.player.hp = gs.player.maxHp;
  const over = HealSystem.healPlayer(gs, 10, { source: 'test_overheal' });
  check(over === 0, '满血实际回复 0');
  const last = events[events.length - 1];
  check(!!last && last.amount === 0 && last.overheal === last.healed && last.healed > 0,
    '满血被治疗仍视为受到治疗并记录溢出', last);
}

console.log('\n═══ 7. buff 三时间轴独立 + 同名取最高 + 99 视同无限 ═══');
{
  const c = { id: 'c1', kind: 'slime', hp: 10, maxHp: 10, activeBuffs: [] };
  CombatSystem.applyBuff({ buffId: 'vulnerable', target: c, duration: 3, days: 2, params: { strength: 0.5 } });
  CombatSystem.applyBuff({ buffId: 'vulnerable', target: c, duration: 1, params: { strength: 0.3 } });
  const b = c.activeBuffs.find((x) => x.id === 'vulnerable');
  check(b.remainingTurns === 3 && b.remainingDays === 2, '两时间轴独立记录（回合 3 / 天 2）');
  check(b.params.strength === 0.5, '同名强度取最高（0.5）');

  CombatSystem.tickBuffTimeline(c.activeBuffs, 'remainingTurns', 3);
  check(c.activeBuffs.some((x) => x.id === 'vulnerable'), '回合轴归零但天轴仍存活 → buff 不整体移除');
  CombatSystem.tickBuffTimeline(c.activeBuffs, 'remainingDays', 2);
  check(!c.activeBuffs.some((x) => x.id === 'vulnerable'), '两条时间轴都归零后才整体移除');

  const c2 = { id: 'c2', hp: 10, maxHp: 10, activeBuffs: [] };
  CombatSystem.applyBuff({ buffId: 'burn', target: c2, duration: 99 });
  CombatSystem.tickBuffTimeline(c2.activeBuffs, 'remainingTurns', 5);
  check(c2.activeBuffs[0].remainingTurns === 99, '99 视同无限，不随时间轴倒计时');
}

console.log('\n═══ 8. 结界：地块矩形 / 生物碰撞框 / 角色格中心三套判定 ═══');
{
  const gs = createInitialState();
  const p0 = refXY(gs, 0);
  const aura = { id: 'test_aura', x: p0.x + 0.5, y: p0.y + 0.5, radius: 0.5 };
  check(AuraSystem.tileInAura(gs, 0, aura), '地块自身矩形接触 → 在范围内');
  check(AuraSystem.tileCenterInAura(gs, 0, aura), '地块中心被覆盖 → 角色口径在范围内');

  const c = { id: 'c_aura', kind: 'slime', hp: 10, maxHp: 10, radius: 0.2, activeBuffs: [], pos: { x: p0.x + 0.5, y: p0.y + 0.5 } };
  gs.creatures = [c];
  gs.player.loc = { kind: 'outer', idx: 0 };
  gs.player.x = 0;
  gs.activeBuffs = [];

  const res = AuraSystem.syncAuraBuffs(gs, { ...aura, buffs: [{ buffId: 'vulnerable', params: { strength: 0.2 } }] });
  check(res.player === true && res.creatures.length === 1, '角色与生物均在结界内');
  const cb = c.activeBuffs.find((x) => x.id === 'vulnerable');
  check(!!cb && cb.auraId === 'test_aura' && cb.remainingTurns === 99, '生物获得 99 回合结界 buff 并带 auraId');
  check(gs.activeBuffs.some((x) => x.id === 'vulnerable' && x.auraId === 'test_aura'), '角色获得结界 buff');

  c.pos = { x: 50, y: 50 };
  gs.player.loc = { kind: 'outer', idx: 7 };
  gs.player.x = 7;
  AuraSystem.syncAuraBuffs(gs, { ...aura, buffs: [{ buffId: 'vulnerable', params: { strength: 0.2 } }] });
  check(!c.activeBuffs.some((x) => x.auraId === 'test_aura'), '离开结界 → 生物结界 buff 立刻移除');
  check(!gs.activeBuffs.some((x) => x.auraId === 'test_aura'), '离开结界 → 角色结界 buff 立刻移除');

  const c3 = { id: 'c3', hp: 10, maxHp: 10, activeBuffs: [{ id: 'vulnerable', auraId: 'gone', remainingTurns: 99 }], pos: { x: p0.x + 0.5, y: p0.y + 0.5 } };
  gs.creatures = [c3];
  AuraSystem.pruneAuraBuffs(gs, []);
  check(!c3.activeBuffs.some((x) => x.auraId === 'gone'), '结界消失 → prune 清理残留 buff');
}

console.log('\n═══ 9. 价值倍率加算 ═══');
{
  const gs = createInitialState();
  ValueSystem.setValueMultiplier(gs, { id: 'corn_group', items: ['item_corn_wine'], mult: 0.25 });
  ValueSystem.setValueMultiplier(gs, { id: 'wine_group', match: (id) => id === 'item_corn_wine', mult: 0.25 });
  const v = ValueSystem.getItemValue(gs, 'item_corn_wine', { baseValue: 10 });
  check(v === 15, `两个 +25% 加算 → 15（实际 ${v}）`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
