// tools/smoke-storage-system.mjs
// 第二段：储存系统数据层（条目化 / 容量 / 取走规则 / 共用池 / 压制）回归
// 用法：node tools/smoke-storage-system.mjs

globalThis.localStorage = {
  _m: new Map(),
  getItem(id) { return this._m.has(id) ? this._m.get(id) : null; },
  setItem(id, v) { this._m.set(id, String(v)); },
  removeItem(id) { this._m.delete(id); },
};

import { createInitialState } from '../src/state/gameState.js';
import { InventorySystem } from '../src/systems/InventorySystem.js';
import {
  STORAGE_META,
  getEntries,
  capacityOf,
  totalStored,
  eggStoredTotal,
  isStorageFull,
  canViewStorage,
  canTakeStorage,
  takeEntry,
  takeAll,
} from '../src/systems/StorageSystem.js';
import { GRIMOIRE_POTATO_HARDSHIP } from '../src/systems/PotatoSystem.js';

let pass = 0, fail = 0;
function check(cond, msg, detail) {
  if (cond) { pass++; console.log(`  ✅ ${msg}`); }
  else { fail++; console.log(`  ❌ ${msg}`, detail ?? ''); }
}

function fresh() {
  const gs = createInitialState();
  gs.player.x = 0;
  gs.player.loc = { kind: 'outer', idx: 0 };
  return gs;
}

function setTile(gs, idx, contentId, cs = {}) {
  const t = gs.map.outerTiles[idx];
  t.contentId = contentId;
  t.contentState = cs;
  return t;
}

console.log('═══ 1. 元数据与查看规则（进入时 = 站在该格） ═══');
{
  const gs = fresh();
  check(Object.keys(STORAGE_META).length >= 7, `储存元数据已注册 ${Object.keys(STORAGE_META).length} 类`);
  setTile(gs, 0, 'facility_strawberry', { strawberryStored: 3 });
  setTile(gs, 1, 'facility_strawberry', { strawberryStored: 1 });
  check(canViewStorage(gs, 0) === true, '站在该格 → 可查看');
  check(canViewStorage(gs, 1) === true, '不在该格 → 仍可查看（查看不设限）');
  const berryCap = capacityOf(gs, 0);
  check(berryCap >= 5, `草莓实际上限 ${berryCap}（含魔导书加成）`);

  gs.map.outerTiles[0].contentState.suppressUntilDay = gs.day;
  check(canViewStorage(gs, 0) === true, '被【压制】→ 仍可查看');
  check(canTakeStorage(gs, 0) === false, '被【压制】→ 取走特性失效，可看不可取');
}

console.log('\n═══ 2. 草莓：满仓才可取走 ═══');
{
  const gs = fresh();
  const t = setTile(gs, 0, 'facility_strawberry', { strawberryStored: 3 });
  const cap = capacityOf(gs, 0);
  check(isStorageFull(gs, 0) === false, `3/${cap} 未满`);
  check(canTakeStorage(gs, 0) === false, '未满 → 禁用全部取走');
  check(takeAll(gs, 0) === 0, '未满时一键取走无效');

  t.contentState.strawberryStored = cap;
  check(isStorageFull(gs, 0) === true, `${cap}/${cap} 已满`);
  check(canTakeStorage(gs, 0) === true, '已满 → 允许取走');
  const got = takeAll(gs, 0);
  check(got === cap && InventorySystem.countItem(gs, 'item_strawberry') === cap, `一键取走 ${cap} 个草莓（实际 ${got}）`);
  check(t.contentState.strawberryStored === 0, '取走后旧字段归零');
}

console.log('\n═══ 3. 条目化结构 + 实例价值 ═══');
{
  const gs = fresh();
  const t = setTile(gs, 0, 'facility_henhouse', {
    storage: [{ itemId: 'item_egg', qty: 4, value: 2 }],
  });
  const entries = getEntries(gs, 0);
  check(entries.length === 1 && entries[0].qty === 4 && entries[0].value === 2, '读取条目化储存与实例价值');
  const got = takeEntry(gs, 0, entries[0], 2);
  check(got === 2, '取走 2 个');
  check(t.contentState.storage[0].qty === 2, '条目化结构回写 qty=2');
}

console.log('\n═══ 4. 鸡舍：鸡蛋上限 10，饲料不计入但共用箱 ═══');
{
  const gs = fresh();
  const t = setTile(gs, 0, 'facility_henhouse', {
    eggStored: 2, eggStoredGolden: 1,
    henhouseFeed: { item_rice_straw: 3, item_wheat: 1 },
  });
  check(getEntries(gs, 0).length === 4, '鸡蛋/优质蛋/稻草/小麦 共 4 条');
  check(eggStoredTotal(gs, 0) === 3, '鸡蛋组 = 3');
  check(isStorageFull(gs, 0) === false, '3/10 未满（饲料不占鸡蛋上限）');
  t.contentState.eggStored = 9; t.contentState.eggStoredGolden = 1;
  check(isStorageFull(gs, 0) === true, '鸡蛋组 10/10 → 满');
  const feed = getEntries(gs, 0).find((e) => e.itemId === 'item_rice_straw');
  const got = takeEntry(gs, 0, feed, 2);
  check(got === 2 && t.contentState.henhouseFeed.item_rice_straw === 1, '可取回饲料，且不影响鸡蛋上限');
}

console.log('\n═══ 5. 薯道难：任意土豆田块打开公共池 ═══');
{
  const gs = fresh();
  InventorySystem.addItem(gs, GRIMOIRE_POTATO_HARDSHIP, 1);
  setTile(gs, 0, 'facility_potato', { potatoStored: 4 });
  setTile(gs, 1, 'facility_potato', { potatoStored: 6 });
  const entries = getEntries(gs, 0);
  check(entries.length === 1 && entries[0].shared === 'potato' && entries[0].qty === 10, '公共池显示总量 10');
  const beforePotato = InventorySystem.countItem(gs, 'item_potato');
  const got = takeEntry(gs, 0, entries[0], 3);
  check(got === 3, '从公共池取走 3');
  const left = gs.map.outerTiles[0].contentState.potatoStored + gs.map.outerTiles[1].contentState.potatoStored;
  check(left === 7, `公共池剩余 7（实际 ${left}）`);
  check(InventorySystem.countItem(gs, 'item_potato') === beforePotato + 3, '土豆进入背包');
}

console.log('\n═══ 6. 多格展开与总容量 ═══');
{
  const gs = fresh();
  setTile(gs, 0, 'facility_hops', { hopsStored: 100 });
  check(totalStored(gs, 0) === 100, '总储存按个数累计');
  const cap = capacityOf(gs, 0);
  check(Number.isFinite(cap) && cap > 0, `啤酒花容量 ${cap}`);
  check(canViewStorage(gs, 0) === true, '啤酒花可查看');
  check(canTakeStorage(gs, 0) === false, '啤酒花只有经过时自动取走，不能手动取走');
}

console.log('\n═══ 7. 郁金香 / 蒲公英 / 幽怜草 / 南瓜已并入储存类 ═══');
{
  const gs = fresh();
  setTile(gs, 0, 'facility_tulip', { tulipValue: 10, tulipStacks: 0 });
  gs.player.x = 7;
  gs.player.loc = { kind: 'outer', idx: 7 };
  check(canViewStorage(gs, 0) === true, '郁金香是随时型：不在该格也能查看储存');
  const tulip = getEntries(gs, 0);
  check(tulip.length === 1 && tulip[0].itemId === 'item_tulip' && tulip[0].value === 10, '郁金香作为单个储存条目并带实例价值');
  const beforeTulip = InventorySystem.countItem(gs, 'item_tulip');
  takeAll(gs, 0);
  check(InventorySystem.countItem(gs, 'item_tulip') === beforeTulip + 1 && gs.map.outerTiles[0].contentId === null,
    '郁金香可在任意位置直接取走，取走后田块清空');
  gs.player.x = 0;
  gs.player.loc = { kind: 'outer', idx: 0 };

  // 多株郁金香：按「当前结算价值」分堆，不同价值不叠放
  setTile(gs, 0, 'facility_tulip', { tulipValues: [3, 3, 7] });
  const grouped = getEntries(gs, 0);
  check(grouped.length === 2, '不同当前价值的郁金香分成 2 个不可叠放条目', grouped.length);
  const g7 = grouped.find((e) => e.value === 7);
  const g3 = grouped.find((e) => e.value === 3);
  check(g7?.qty === 1 && g3?.qty === 2, '同价值郁金香合并、不同价值分开', [g7?.qty, g3?.qty]);
  const invBefore = InventorySystem.countItem(gs, 'item_tulip');
  takeEntry(gs, 0, g3, 1);
  const afterTake = getEntries(gs, 0);
  check(InventorySystem.countItem(gs, 'item_tulip') === invBefore + 1
    && afterTake.length === 2 && afterTake.find((e) => e.value === 3)?.qty === 1,
  '按价值条目取走 1 株只扣该价值组');
  takeAll(gs, 0);
  check(gs.map.outerTiles[0].contentId === null, '多株郁金香一键取走后田块清空');

  setTile(gs, 0, 'facility_dandelion', { dandelionValue: 7 });
  gs.player.x = 7;
  gs.player.loc = { kind: 'outer', idx: 7 };
  check(canViewStorage(gs, 0) === true && canTakeStorage(gs, 0) === true,
    '蒲公英可以随时采摘：不在该格也能查看与取走');
  const dand = getEntries(gs, 0);
  check(dand.length === 1 && dand[0].value === 7, '蒲公英单价进入储存条目');
  takeAll(gs, 0);
  check(gs.map.outerTiles[0].contentId === null, '蒲公英取走后田块清空');
  gs.player.x = 0;
  gs.player.loc = { kind: 'outer', idx: 0 };

  setTile(gs, 0, 'facility_ghost_grass', { ghostValue: 28 });
  const ghost = getEntries(gs, 0);
  check(ghost.length === 1 && ghost[0].value === 28, '幽怜草单价进入储存条目');
  takeAll(gs, 0);
  check(gs.map.outerTiles[0].contentId === null, '幽怜草取走后田块清空');

  setTile(gs, 0, 'facility_pumpkin', { pumpkinGrowth: 100, pumpkinStored: 1 });
  const pk = getEntries(gs, 0);
  check(pk.length === 1 && pk[0].itemId === 'item_pumpkin' && pk[0].qty === 1, '南瓜进入储存条目');
  takeAll(gs, 0);
  check(gs.map.outerTiles[0].contentId === null, '南瓜取走后田块消失');
}

console.log('\n═══ 8. 草莓混箱：未满只锁草莓，其它产物可一键取走 ═══');
{
  const gs = fresh();
  const t = setTile(gs, 0, 'facility_strawberry', {
    strawberryStored: 3,
    storage: [{ itemId: 'item_potato', qty: 1 }],
  });
  const berry = getEntries(gs, 0).find((e) => e.itemId === 'item_strawberry');
  check(takeEntry(gs, 0, berry, 1) === 0 && takeEntry(gs, 0, berry, berry.qty) === 0,
    '未满时草莓任何方式都取不走');
  const beforePotato = InventorySystem.countItem(gs, 'item_potato');
  const got = takeAll(gs, 0);
  check(got === 1 && InventorySystem.countItem(gs, 'item_potato') === beforePotato + 1 && t.contentState.strawberryStored === 3,
    '一键取走只取走土豆，草莓保留', { got, left: t.contentState.strawberryStored });

  t.contentState.strawberryStored = capacityOf(gs, 0);
  const berry2 = getEntries(gs, 0).find((e) => e.itemId === 'item_strawberry');
  check(takeEntry(gs, 0, berry2, 1) === 0, '满仓后仍不能用左键单个取草莓');
  const beforeBerry = InventorySystem.countItem(gs, 'item_strawberry');
  check(takeEntry(gs, 0, berry2, berry2.qty) === berry2.qty, `满仓后 Ctrl 整条取走 ${berry2.qty} 个草莓`);
  check(InventorySystem.countItem(gs, 'item_strawberry') === beforeBerry + berry2.qty, '草莓进入背包');
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
