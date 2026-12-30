// src/systems/PassiveItemSystem.js
// "获得后自动生效"类物品的统一处理：收藏品、魔导书。
//
// 设计文档 v0.5 §14.1：
//   魔导书 —— 为设施提供效果，获得后自动生效，自带【唯一】，不可出售
//   收藏品 —— 直接提供增益，绝大多数自带【唯一】，不可出售
//
// 两类物品都不需要玩家手动"使用"，所以统一在获得的那一刻（ITEM_GAINED）结算，
// 之后常驻生效的通过 HookDispatcher 挂到对应触发点。
// 技能不再经过中间物品：购买 / 获得技能物品即直接入背包，未放置前就是物品。

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { HookDispatcher, wireOnceByEpoch } from '../core/HookDispatcher.js';
import { devLog } from '../core/Logger.js';
import { COLLECTIBLES } from '../data/collectibles.js';
import { ITEMS } from '../data/items.js';
import { drawFromPool } from './RandomPool.js';
import * as InventorySystem from './InventorySystem.js';
import { HealSystem, applyMaxHp } from './HealSystem.js';
import { setStatBonus, STAT_BONUS } from './StatBonusSystem.js';
import { FieldEffects } from './FieldEffects.js';
import { contentEntries } from '../core/TileAccess.js';
import { produce } from './ProduceSystem.js';
import { isSuppressed } from './SuppressSystem.js';
import { tickAlcoholAddiction } from './AlcoholGrimoires.js';

let wiredEpoch = -1;
let hpListenerAttached = false;

/** 挂常驻/触发型收藏品的 hook（实际注册逻辑；外层 wireHooks 按 epoch 去重） */
function wireHooksInner() {
  // 睡觉时：皇家枕头回 15% 生命
  HookDispatcher.register('onSleep', ({ gs }) => {
    if (InventorySystem.countItem(gs, 'collectible_royal_pillow') < 1) return;
    const pct = COLLECTIBLES.collectible_royal_pillow.effectParams.percent;
    HealSystem.healPlayerByPercent(gs, pct, { source: 'collectible_royal_pillow' });
  });

  // 移动后：枯木新枝回（6 + 1%）生命
  HookDispatcher.register('onMoveEnd', ({ gs }) => {
    if (InventorySystem.countItem(gs, 'collectible_deadwood') < 1) return;
    const p = COLLECTIBLES.collectible_deadwood.effectParams;
    const amount = p.flat + Math.floor(gs.player.maxHp * p.percent);
    HealSystem.healPlayer(gs, amount, { source: 'collectible_deadwood' });
  });

  // 每一日结束时：穗粒满 → 每块小麦田块 +1 小麦
  // （仓廪实生效时，水稻田块同样视同小麦田块，一起计入）
  HookDispatcher.register('onDailyEnd', ({ gs }) => {
    if (InventorySystem.countItem(gs, 'grimoire_grain_full') < 1) return;
    // 【压制】禁用该地块所有特性：被压制的麦田不再计入穗粒满的日末产出
    const n = FieldEffects.fieldTileRefs(gs, FieldEffects.FIELD_TYPES.WHEAT)
      .filter(ref => !isSuppressed(gs, ref)).length;
    if (n > 0) {
      InventorySystem.addItem(gs, 'item_wheat', n);
      devLog.info('[Passive] 穗粒满 小麦 +', n);
    }
  });

  // 每一回合开始时：稻香远 → 回复 2 × 稻草田块数量 点生命（受上限截断）
  HookDispatcher.register('onTurnStart', ({ gs }) => {
    if (InventorySystem.countItem(gs, 'grimoire_rice_scent') < 1) return;
    const n = FieldEffects.countFieldTiles(gs, FieldEffects.FIELD_TYPES.RICE);
    if (n <= 0) return;
    HealSystem.healPlayer(gs, 2 * n, { source: 'grimoire_rice_scent' });
  });

  // 经过时：黄金浪 → 处于「≥3 小麦田块相连」簇内的田块，经过时获得小麦 ×1
  HookDispatcher.register('onPass', ({ gs, tileIdx, tileRef }) => {
    if (InventorySystem.countItem(gs, 'grimoire_golden_wave') < 1) return;
    const ref = tileRef ?? tileIdx;
    if (!FieldEffects.hasGoldenWaveTrait(gs, ref)) return;
    if (isSuppressed(gs, ref)) return;
    // 黄金浪属于「魔导书赋予该地块的特性」→ 算地块内容产出，参与【产出时】
    produce(gs, { ref, itemId: 'item_wheat', qty: 1 });
    devLog.info('[Passive] 黄金浪 经过田块', typeof ref === 'number' ? ref : `f:${ref.row},${ref.col}`, '→ 小麦 +1');
  });
}

/** 按 epoch 补挂 hook（clearAll 之后自动重挂一次） */
function wireHooks() {
  wiredEpoch = wireOnceByEpoch(wireHooksInner, wiredEpoch);
}

export function hasGrimoire(gs, id) {
  return InventorySystem.countItem(gs, id) >= 1;
}

/**
 * 是否存在"≥n 个水稻田块相连"的簇（四方向相邻，栅栏内不算）
 * 保留此导出供既有调用方使用，实现已收敛到 FieldEffects（含仓廪实视同）。
 */
export function hasConnectedRice(gs, n = 3) {
  return FieldEffects.hasFieldCluster(gs, FieldEffects.FIELD_TYPES.RICE, n);
}

/**
 * 「食为先」：角色生命值低于 50% 时立即回复（3% × 小麦田块数量）生命值，每天限 1 次。
 * 由 GE.HP_CHANGE（生命下降）驱动；回复走 HealSystem，天然不会突破生命上限。
 * 口径：向下取整，至少 1 点；小麦田块数量为 0 时不消耗当日次数。
 */
export function tryFoodFirstHeal(gs, payload) {
  if (!gs || !gs.player) return 0;
  if (!payload || !(payload.delta < 0)) return 0;
  if (InventorySystem.countItem(gs, 'grimoire_food_first') < 1) return 0;
  if (gs.player.hp <= 0) return 0;
  if (gs.player.hp >= gs.player.maxHp * 0.5) return 0;

  gs.flags = gs.flags || {};
  if (gs.flags.foodFirstDay === gs.day) return 0;

  const n = FieldEffects.countFieldTiles(gs, FieldEffects.FIELD_TYPES.WHEAT);
  if (n <= 0) return 0;

  gs.flags.foodFirstDay = gs.day;   // 先记账再回复：OnHeal 链上不会二次触发
  const amount = Math.max(1, Math.floor(gs.player.maxHp * 0.03 * n));
  const healed = HealSystem.healPlayer(gs, amount, { source: 'grimoire_food_first' });
  if (healed > 0) {
    EventBus.emit(GE.TOAST_SHOW, { text: `📖 食为先：回复 ${healed} 生命`, duration: 1800 });
    devLog.info('[Passive] 食为先 回复', healed, '（小麦田块', n, '）');
  }
  return healed;
}

/** 商店折扣（会员卡） */
export function shopDiscount(gs) {
  return InventorySystem.countItem(gs, 'collectible_membership_card') >= 1 ? 0.5 : 0;
}

/**
 * 获得物品时的即时结算
 */
export function onItemGained(gs, itemId) {
  const def = ITEMS[itemId];
  if (!def) return;

  // ── 收藏品 ──
  if (def.tier3 === '收藏品') {
    switch (itemId) {
      case 'collectible_memoir': {
        const base = gs.player.maxHp;
        const add = Math.max(1, Math.floor(base * 0.02));
        const delta = applyMaxHp(gs.player, base + add); // 上限 +2% → 当前生命按百分比同步
        EventBus.emit(GE.HP_CHANGE, { newValue: gs.player.hp, delta, reason: 'collectible_memoir' });
        break;
      }
      case 'collectible_membership_card': {
        gs.flags = gs.flags || {};
        gs.flags.shopDiscount = 0.5;
        EventBus.emit(GE.TOAST_SHOW, { text: '💳 会员卡：商店商品 -50%', duration: 2000 });
        break;
      }
      case 'collectible_farm_guide': {
        // ITM-COL-005「获得3个随机田块」：田块池 = POOL-01（设施池已拆为 POOL-13）
        let granted = 0;
        for (let i = 0; i < 3; i++) {
          for (let attempt = 0; attempt < 8; attempt++) {
            const [hit] = drawFromPool('POOL-01', 1, { gs });
            if (hit?.id && !hit.placeholder && hit.id !== 'facility_wild_seed') {
              InventorySystem.addItem(gs, hit.id, 1);
              granted += 1;
              break;
            }
          }
        }
        EventBus.emit(GE.TOAST_SHOW, { text: `📘 《农业指南》：获得 ${granted} 个随机田块`, duration: 2200 });
        break;
      }
      case 'collectible_sad_pumpkin': {
        // 被动：场上每储存 1 个作物 → 最大生命/攻击 +2%（在 _syncPumpkin 里按需重算）
        syncPumpkin(gs);
        break;
      }
      default:
        break;
    }
  }

  // ── 魔导书 ──
  if (def.tier3 === '魔导书') {
    gs.flags = gs.flags || {};
    const toast = (text) => EventBus.emit(GE.TOAST_SHOW, { text, duration: 2200 });
    switch (itemId) {
      case 'grimoire_harvest_cereal':
        toast('📕 庆丰收：相连水稻田产出翻倍');
        break;
      case 'grimoire_grain_full':
        toast('📗 穗粒满：小麦田每日结束时 +1 小麦');
        break;
      case 'grimoire_rice_scent':
        toast('📖 稻香远：每回合开始时回复生命');
        break;
      case 'grimoire_spring_glow':
        toast('📖 春光好：草元素伤害提升');
        break;
      case 'grimoire_food_first':
        toast('📖 食为先：低血量时自动回复（每日 1 次）');
        break;
      case 'grimoire_golden_wave':
        toast('📖 黄金浪：相连麦田经过时 +1 小麦');
        break;
      case 'grimoire_granary_full':
        toast('📖 仓廪实：水稻田块与小麦田块互为视同');
        break;
      case 'grimoire_potato_hardship':
        toast('📖 薯道难：土豆田块共用储存容量；地雷伤害=土豆总量');
        break;
      case 'grimoire_potato_mine':
        toast('📖 土豆地雷：每日在栅栏内埋雷（场上至多 5 个）');
        break;
      case 'grimoire_fries_quartet':
        toast('📖 薯条四重奏：土豆田块数为 4 的倍数时容量 +10');
        break;
      case 'grimoire_bubble':
        toast('📖 泡沫：郁金香日波动 -11~+18（价值可为负）');
        break;
      case 'grimoire_tulip_simple':
        toast('📖 郁金香，简单！：改为每回合波动，可叠放郁金香（至多 99 株）');
        break;
      case 'grimoire_economy_up':
        toast('📖 经济上行：郁金香初始价值 +6');
        break;
      default:
        break;
    }
  }
}

/**
 * 悲伤的南瓜：按"场上储存的作物总数"给出最大生命/攻击加成。
 * 加成走 StatBonusSystem 的基数账本（百分比直接由基数重算），
 * 储存量反复增减、加成因全部移除后，数值精确回到原始值。
 */
/**
 * 新开局：初始测试背包/起始背包里的物品是直接写入 items 数组的，
 * 不经过 ITEM_GAINED，所以一次性被动需要在这里补结算（用户 2026-12-05 反馈）。
 * 只处理「获得时一次性结算」的收藏品与酒精；其余常驻效果本身按持有数实时判断。
 */
export function initInitialInventoryEffects(gs) {
  if (!gs?.inventory?.items?.length) return;
  const ids = new Set(gs.inventory.items.map((e) => e.itemId));
  for (const id of ['collectible_memoir', 'collectible_membership_card',
    'collectible_farm_guide', 'collectible_sad_pumpkin']) {
    if (ids.has(id)) onItemGained(gs, id);
  }
  if (ids.has('grimoire_alcohol')) {
    // 与正常获得路径一致：挂上成瘾 buff，但获得当天不叠层
    tickAlcoholAddiction(gs, { acquired: true });
  }
}

export function syncPumpkin(gs) {
  if (InventorySystem.countItem(gs, 'collectible_sad_pumpkin') < 1) return;
  // 场上储存的作物总数：土豆/草莓/豌豆按个数；蒲公英/幽怜草各为独立"储存 1 个作物"
  let stored = 0;
  // 外圈 + 生效小径格（栅栏格上的储存同样计入南瓜加成）
  for (const { tile: t } of contentEntries(gs)) {
    const st = t.contentState || {};
    stored += (st.potatoStored || 0) + (st.strawberryStored || 0);
    stored += (st.peaStored || 0) + (st.dandelionStored ? 1 : 0) + (st.ghostStored ? 1 : 0);
    // v0.6 新增储存类田块（用户 2026-11-21 确认「悲恸南瓜可以吃到新的储存类作物」）
    stored += (st.hopsStored || 0) + (st.mushroomStored || 0) + (st.blueStored || 0) + (st.pumpkinStored || 0);
  }
  gs._pumpkin = gs._pumpkin || { stored: 0 };
  gs._pumpkin.stored = stored;

  const pct = 0.02 * stored;
  setStatBonus(gs.player, STAT_BONUS.SAD_PUMPKIN, stored > 0 ? { hpPct: pct, atkPct: pct } : null);
}

/**
 * 系统初始化：挂 hook + 订阅获得事件
 * @param {() => object} getGS 取当前 GS 的方法（GameDirector.getGS）
 */
export function initPassiveItems(getGS) {
  wireHooks();
  // GameDirector.start() 会 HookDispatcher.clearAll()，把这里的 hook 一并清掉；
  // 每次 start 结束后都会发 BOOT，此时若 epoch 变了就补挂一次（否则收藏品效果全部失效）
  EventBus.on(GE.BOOT, () => { wireHooks(); });
  if (typeof getGS !== 'function') return;

  // 食为先：生命值下降后检查「低于 50%」—— 事件订阅只挂一次，避免多次 BOOT 后重复结算
  if (!hpListenerAttached) {
    hpListenerAttached = true;
    EventBus.on(GE.HP_CHANGE, (payload) => {
      const gs = getGS();
      if (gs) tryFoodFirstHeal(gs, payload);
    });
  }

  EventBus.on(GE.ITEM_GAINED, ({ itemId }) => {
    const gs = getGS();
    if (gs) onItemGained(gs, itemId);
  });
}

export const PassiveItemSystem = {
  initPassiveItems,
  initInitialInventoryEffects,
  onItemGained,
  hasGrimoire,
  hasConnectedRice,
  tryFoodFirstHeal,
  shopDiscount,
  syncPumpkin,
};
