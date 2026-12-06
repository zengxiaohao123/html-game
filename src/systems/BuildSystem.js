// src/systems/BuildSystem.js
// 建造系统：
//   enterBuildMode(gs) / exitBuildMode(gs)
//   placeContent(gs, tileIdx, contentId)   —— 放置地块内容（设施 / 资源 / 技能）
//   placeTerrain(gs, tileIdx, terrainId)   —— 放置地形（v0.5 新增：地形也是物品）
//   clearContent(gs, tileIdx)
//
// 替换规则（设计文档 **v0.5** §9）：
//   - 家（facility_home）不可替换（【永恒】）
//   - 技能被替换 / 拆除后**回背包**
//   - 其余旧内容一律直接消失（v0.5 已删除 v0.4 里"帐篷替换时旧内容回背包"的例外）
//   - 替换是原子操作：先拆后放，不出现中间态
//   - 替换后旧的 contentState（如郁金香价值、蒲公英储存）必须清空，不能带到新内容上
//
// 商店类额外约束（v0.5 §11.1 / §11.2）：每日至多放置 1 个；场上总数上限 2。

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { HookDispatcher } from '../core/HookDispatcher.js';
import { ITEMS } from '../data/items.js';
import { TERRAINS } from '../data/terrains.js';
import { SKILLS } from '../data/characters.js';
import { InventorySystem } from './InventorySystem.js';
import { LinkSkillSystem, getActiveGroupRoles } from './LinkSkillSystem.js';
import { removeCreaturesOwnedByTile } from './CreatureSystem.js';
import { TulipSystem, stackTulip } from './TulipSystem.js';
import { harvestCropBeforeRemove } from './CropHarvest.js';
import { fenceDimsOf } from '../core/Distance.js';
import { devLog } from '../core/Logger.js';
import {
  normalizeRef,
  getTile,
  isLegalStandRef,
  contentEntries,
  refsEqual,
  fenceIdxOf,
} from '../core/TileAccess.js';
import { recomputePathEffect } from './PathSystem.js';

/** 家（facility_home）拥有【永恒】词条，不可替换 */
const UNREPLACEABLE = new Set(['facility_home']);

/** 有"每日放置 1 个 / 场上上限 2"限制的地块内容 */
const PLACE_LIMITED = {
  resource_shop: { perDay: 1, onField: 2 },
  resource_magic_shop: { perDay: 1, onField: 2 },
};

/** 模式常量（探索 / 建造） */
export const GAME_MODE = {
  EXPLORE: 'explore',
  BUILD: 'build',
};

/**
 * 模式切换的唯一写入点（集中式入口）。
 * 规则（设计文档 v0.5 §16.14）：打开任何页面/面板都不得改变当前模式；
 * 玩家侧只有「建造图标按钮」与「Tab 快捷键」两条切换途径。
 * source 仅用于日志追溯（'ui' = 玩家操作；'story' = 剧情/事件预留入口）。
 * @returns {boolean} 是否真的发生了模式变更
 */
function applyMode(gs, mode, source = 'ui') {
  if (!gs) return false;
  const nextBuild = mode === GAME_MODE.BUILD;
  if (gs.buildMode === nextBuild) return false;
  gs.buildMode = nextBuild;
  if (typeof document !== 'undefined') document.body.style.cursor = nextBuild ? 'crosshair' : '';
  EventBus.emit(GE.UI_MODE_CHANGE, { mode: nextBuild ? GAME_MODE.BUILD : GAME_MODE.EXPLORE });
  EventBus.emit(GE.TOAST_SHOW, {
    text: nextBuild ? '🛠️ 进入建造模式' : '🚶 进入探索模式',
    duration: 1500,
  });
  devLog.info(`[Build] applyMode → ${nextBuild ? GAME_MODE.BUILD : GAME_MODE.EXPLORE} (source=${source})`);
  return true;
}

/**
 * 进入建造模式（幂等：已在建造模式则静默返回）
 * 调用方仅限：建造图标按钮（FuncBar）与 Tab 快捷键（InputManager）
 */
export function enterBuildMode(gs) {
  return applyMode(gs, GAME_MODE.BUILD, 'ui');
}

/**
 * 退出建造模式（幂等：已在探索模式则静默返回）
 * 调用方仅限：建造图标按钮（FuncBar）与 Tab 快捷键（InputManager）
 */
export function exitBuildMode(gs) {
  return applyMode(gs, GAME_MODE.EXPLORE, 'ui');
}

/**
 * 【预留】重要剧情 / 事件强制切换模式的集中入口。
 * 目前设计文档只声明规则、没有任何剧本这样设计，因此**不得在 src 内接入或触发**；
 * 未来剧情系统需要时调用此函数即可（Story 侧不要直接改 gs.buildMode）。
 * @param {object} gs
 * @param {'explore'|'build'} mode
 * @returns {boolean}
 */
export function forceModeByStory(gs, mode) {
  return applyMode(gs, mode, 'story');
}

/** 统计场上某种内容的数量（外圈 + 生效小径格） */
function countOnField(gs, contentId) {
  return contentEntries(gs).filter((e) => e.tile?.contentId === contentId).length;
}

/**
 * 解析放置目标：外圈格一律允许；栅栏格仅允许「生效小径格」（临时外圈地块）。
 * @returns {{ref:(number|object), tile:object, isFence:boolean}|null}
 */
function resolvePlacement(gs, refOrIdx) {
  const ref = normalizeRef(gs, refOrIdx);
  if (ref === null) return null;
  const isFence = typeof ref !== 'number';
  if (isFence && !isLegalStandRef(gs, ref)) return null;
  const tile = getTile(gs, ref);
  if (!tile) return null;
  return { ref, tile, isFence };
}

/** 事件 payload 便于 UI 同时兼容旧 tileIdx 与新 tileRef */
function tilePayload(gs, ref) {
  const isFence = typeof ref !== 'number';
  return {
    tileIdx: isFence ? null : ref,
    tileRef: ref,
    fenceIdx: isFence ? fenceIdxOf(gs, ref) : undefined,
  };
}

/**
 * 放置地形（v0.5 §4：地形在背包里是物品，放置后变成该地块的状态）
 * @returns {{ ok: boolean, reason?: string }}
 */
export function placeTerrain(gs, refOrIdx, terrainId) {
  const terrain = TERRAINS[terrainId];
  if (!terrain) return { ok: false, reason: 'unknownTerrain' };

  const target = resolvePlacement(gs, refOrIdx);
  if (!target) return { ok: false, reason: 'invalidTileIdx' };
  const { ref, tile, isFence } = target;

  if (InventorySystem.countItem(gs, terrainId) < 1) {
    EventBus.emit(GE.TOAST_SHOW, { text: `🛠️ 背包里没有 ${terrain.name}`, duration: 1600 });
    return { ok: false, reason: 'noItem' };
  }

  // 同种地形重复施加：地形不变、元素量回满（等价于用新的替换旧的）
  tile.terrain = terrainId;
  tile.terrainAmount = terrain.elementAmount;
  InventorySystem.removeItem(gs, terrainId, 1);

  EventBus.emit(GE.TILE_TERRAIN_CHANGED, { ...tilePayload(gs, ref) });
  EventBus.emit(GE.TOAST_SHOW, { text: `🧱 地形变为 ${terrain.name}（元素量 ${terrain.elementAmount}）`, duration: 1600 });
  // 地形变化可能让某条小径连通 / 断开（用户裁定 23：小径本身无元素量，不会自行耗尽）
  recomputePathEffect(gs, { reason: 'terrain' });
  devLog.info('[Build] placeTerrain tile', ref, '→', terrainId, isFence ? '(fence)' : '');
  return { ok: true };
}

/**
 * 放置地形到栅栏内地块（§4：地形可作用于任意栅栏内格子；设施/技能仍仅限外圈）
 * @param {object} gs
 * @param {number} row 栅栏内行号（0 = 网格第 1 行）
 * @param {number} col 栅栏内列号（0 = 网格第 1 列）
 * @param {string} terrainId
 * @returns {{ ok: boolean, reason?: string, fenceIdx?: number }}
 */
export function placeFenceTerrain(gs, row, col, terrainId) {
  const terrain = TERRAINS[terrainId];
  if (!terrain) return { ok: false, reason: 'unknownTerrain' };

  const fDims = fenceDimsOf(gs);
  if (!Number.isInteger(row) || !Number.isInteger(col)
    || row < 0 || col < 0 || row >= fDims.rows || col >= fDims.cols) {
    return { ok: false, reason: 'invalidFenceCell' };
  }
  const fenceIdx = row * fDims.cols + col;
  const cell = gs.map.fence?.[fenceIdx];
  if (!cell) return { ok: false, reason: 'invalidFenceCell' };

  if (InventorySystem.countItem(gs, terrainId) < 1) {
    EventBus.emit(GE.TOAST_SHOW, { text: `🛠️ 背包里没有 ${terrain.name}`, duration: 1600 });
    return { ok: false, reason: 'noItem' };
  }

  // 同种地形重复施加：地形不变、元素量回满（与外圈同口径）
  cell.terrain = terrainId;
  cell.terrainAmount = terrain.elementAmount;
  InventorySystem.removeItem(gs, terrainId, 1);

  EventBus.emit(GE.TILE_TERRAIN_CHANGED, { row, col, fenceIdx });
  EventBus.emit(GE.FENCE_TILE_UPDATED, { row, col, fenceIdx });
  EventBus.emit(GE.TOAST_SHOW, { text: `🧱 地形变为 ${terrain.name}（元素量 ${terrain.elementAmount}）`, duration: 1600 });
  recomputePathEffect(gs, { reason: 'terrain' });
  devLog.info('[Build] placeFenceTerrain fence', row, col, '→', terrainId);
  return { ok: true, fenceIdx };
}

/**
 * 放置地块内容（设施 / 资源 / 技能）
 * @returns {{ ok: boolean, reason?: string }}
 */
export function placeContent(gs, refOrIdx, contentId) {
  const target = resolvePlacement(gs, refOrIdx);
  if (!target) {
    devLog.warn('[Build] invalid tileRef:', refOrIdx);
    return { ok: false, reason: 'invalidTileIdx' };
  }
  if (!contentId) return { ok: false, reason: 'noContent' };

  // 地形走单独通道（不占「内容」槽位）
  if (contentId.startsWith('terrain_')) return placeTerrain(gs, target.ref, contentId);

  const { ref, tile, isFence } = target;
  const oldContentId = tile.contentId;

  // 天赋不可放置（天赋前缀 talent_）
  if (contentId.startsWith('talent_')) {
    EventBus.emit(GE.TOAST_SHOW, { text: '🚫 天赋不可放置到地图上', duration: 2000 });
    devLog.info('[Build] refuse talent placement:', contentId);
    return { ok: false, reason: 'talentForbidden' };
  }

  // 前缀校验：只接受 facility_ / resource_ / skill_ 三类
  if (!/^(facility_|resource_|skill_)/.test(contentId)) {
    EventBus.emit(GE.TOAST_SHOW, { text: `🛠️ 未知内容类型：${contentId}`, duration: 1500 });
    devLog.warn('[Build] unknown contentId prefix:', contentId);
    return { ok: false, reason: 'unknownType' };
  }

  // 【永恒】内容禁止放到临时外圈（生效小径格）上（用户裁定 24）
  if (isFence && UNREPLACEABLE.has(contentId)) {
    EventBus.emit(GE.TOAST_SHOW, { text: '🏠 【永恒】内容不能放在临时外圈地块上', duration: 2000 });
    return { ok: false, reason: 'eternalOnPath' };
  }

  // 编队校验（§12.1 L253）：只有编队内角色的技能可放置
  if (contentId.startsWith('skill_')) {
    const def = SKILLS[contentId];
    if (def?.roleId && !getActiveGroupRoles(gs).includes(def.roleId)) {
      EventBus.emit(GE.TOAST_SHOW, { text: `🚫 ${def.name} 的角色不在编队内，无法放置`, duration: 2000 });
      devLog.info('[Build] refuse skill placement: role not in team', contentId, def.roleId);
      return { ok: false, reason: 'roleNotInTeam' };
    }
  }

  // 库存检查
  if (InventorySystem.countItem(gs, contentId) < 1) {
    EventBus.emit(GE.TOAST_SHOW, { text: `🛠️ 背包里没有 ${ITEMS[contentId]?.name || contentId}`, duration: 1800 });
    devLog.info('[Build] no item in inventory:', contentId);
    return { ok: false, reason: 'noItem' };
  }

  // ── 郁金香叠放（魔导书《郁金香，简单！》）──
  //   在既有郁金香田块上再放一个郁金香：消耗 1 个物品，田块储存数量 +1（至多 99）；
  //   新郁金香拥有独立初始价值；不触发替换清理（contentState 必须保留）。
  if (contentId === TulipSystem.TULIP_ID
    && oldContentId === TulipSystem.TULIP_ID
    && TulipSystem.hasTulipSimple(gs)) {
    if (TulipSystem.tulipCount(tile) >= TulipSystem.TULIP_MAX_STORAGE) {
      EventBus.emit(GE.TOAST_SHOW, {
        text: `🌷 该田块已储存 ${TulipSystem.TULIP_MAX_STORAGE} 株郁金香，无法继续叠放`,
        duration: 1800,
      });
      return { ok: false, reason: 'full' };
    }
    const removed = InventorySystem.removeItem(gs, contentId, 1);
    if (removed < 1) {
      EventBus.emit(GE.TOAST_SHOW, { text: '🛠️ 库存不足（请稍后重试）', duration: 1800 });
      return { ok: false, reason: 'noItem' };
    }
    const st = stackTulip(gs, tile);
    const shown = TulipSystem.tulipDisplayValue(gs, tile, ref);
    EventBus.emit(GE.TILE_UPDATED, { ...tilePayload(gs, ref) });
    EventBus.emit(GE.INVENTORY_CHANGE, { type: 'stack', ...tilePayload(gs, ref), contentId });
    EventBus.emit(GE.TOAST_SHOW, {
      text: `🌷 叠放郁金香：田块现有 ${st.count} 株（总价值 ${shown}）`,
      duration: 2200,
    });
    devLog.info('[Build] tulip stacked at tile', ref, '→ count', st.count, 'value', shown);
    return { ok: true, stacked: true };
  }

  // 永恒词条保护
  if (oldContentId && UNREPLACEABLE.has(oldContentId)) {
    EventBus.emit(GE.TOAST_SHOW, { text: '🏠 家拥有【永恒】词条，不可替换', duration: 2000 });
    devLog.info('[Build] refuse to replace unreplaceable:', oldContentId);
    return { ok: false, reason: 'unreplaceable' };
  }

  // 商店类：每日 1 个 / 场上 2 个
  const limit = PLACE_LIMITED[contentId];
  if (limit) {
    const placedToday = gs.buildDailyPlaced?.[contentId] || 0;
    if (placedToday >= limit.perDay) {
      EventBus.emit(GE.TOAST_SHOW, { text: `🏪 今日已放置过 ${ITEMS[contentId]?.name || contentId}`, duration: 2000 });
      return { ok: false, reason: 'dailyLimit' };
    }
    // C-9：替换同类内容时，被替换的目标格本身不应计入（净数量不变，不应误拒）
    const onFieldExceptTarget = contentEntries(gs)
      .filter((e) => e.tile?.contentId === contentId && !refsEqual(e.ref, ref)).length;
    if (onFieldExceptTarget >= limit.onField) {
      EventBus.emit(GE.TOAST_SHOW, { text: `🏪 场上最多 ${limit.onField} 个 ${ITEMS[contentId]?.name || contentId}`, duration: 2000 });
      return { ok: false, reason: 'fieldLimit' };
    }
  }

  // ── 旧内容处理（v0.5：只有技能回背包，其余一律消失）──
  if (oldContentId) {
    // 通用规则：储存类 / 采摘类田块在拆除前先自动采摘一次（替换 = 先拆后放，同样适用）
    harvestCropBeforeRemove(gs, tile, ref);
    // 生物类内容被替换：归属生物全部死亡并移除（无任何掉落 / 金币 / 经验），容量计数随之下降
    removeCreaturesOwnedByTile(gs, tile, { reason: 'facilityReplaced' });
    if (oldContentId.startsWith('skill_')) {
      LinkSkillSystem.onSkillCardRemoved(gs, ref, oldContentId);
      InventorySystem.addItem(gs, oldContentId, 1);
      devLog.info('[Build] skill card returned to inventory:', oldContentId);
    } else {
      devLog.info('[Build] old content', oldContentId, 'discarded');
    }
    HookDispatcher.fire('onReplace', {
      gs, tileIdx: isFence ? null : ref, tileRef: ref, oldContentId, newContentId: contentId,
    });
  }
  // 旧的内容状态（郁金香价值 / 蒲公英储存 / 幽怜草价值…）必须清空；
  // 但【压制】是施加在「地块」上的负面状态：审判压制的空地块后来放了新内容，
  // 本日内仍然处于压制，因此单独保留压制计时字段。
  const _prevCs = tile.contentState || {};
  const _keep = {};
  if (typeof _prevCs.suppressUntilDay === 'number') _keep.suppressUntilDay = _prevCs.suppressUntilDay;
  if (typeof _prevCs.suppressTurns === 'number') _keep.suppressTurns = _prevCs.suppressTurns;
  if (_prevCs.suppressSource) _keep.suppressSource = _prevCs.suppressSource;
  if (typeof _prevCs.suppressReleaseUntilDay === 'number') _keep.suppressReleaseUntilDay = _prevCs.suppressReleaseUntilDay;
  tile.contentState = _keep;

  // ── 放置新内容 ──
  tile.contentId = contentId;

  const removed = InventorySystem.removeItem(gs, contentId, 1);
  if (removed < 1) {
    // 防御：库存被外部清空了 → 回滚
    tile.contentId = oldContentId;
    EventBus.emit(GE.TOAST_SHOW, { text: '🛠️ 库存不足（请稍后重试）', duration: 1800 });
    devLog.warn('[Build] removeItem failed, rollback:', contentId);
    return { ok: false, reason: 'noItem' };
  }

  if (limit) {
    if (!gs.buildDailyPlaced) gs.buildDailyPlaced = {};
    gs.buildDailyPlaced[contentId] = (gs.buildDailyPlaced[contentId] || 0) + 1;
  }

  // 连携技实例生命周期：放置即从 0 起算计数 / 清冷却 / 作废该实例旧窗口
  if (contentId.startsWith('skill_')) {
    LinkSkillSystem.onSkillCardPlaced(gs, ref, contentId);
  }

  // 【放置时】词条（野生种子变身、蒲公英/幽怜草初始化）——必须先跑，UI 才能拿到最终内容
  HookDispatcher.fire('onPlace', { gs, tileIdx: isFence ? null : ref, tileRef: ref, contentId });

  EventBus.emit(GE.TILE_CONTENT_CHANGED, {
    ...tilePayload(gs, ref), newContentId: contentId, oldContentId,
  });
  EventBus.emit(GE.INVENTORY_CHANGE, {
    type: 'place', ...tilePayload(gs, ref), contentId, oldContentId,
  });
  EventBus.emit(GE.TOAST_SHOW, { text: `🛠️ 放置 ${ITEMS[contentId]?.name || contentId}`, duration: 1500 });

  devLog.info('[Build] placeContent tile', ref, ':', oldContentId, '→', contentId, '(inventory -1)');
  return { ok: true };
}

/**
 * 拆除（清空 contentId）。skill_* 被拆除后回背包。
 */
export function clearContent(gs, refOrIdx) {
  if (!gs.buildMode) return { ok: false, reason: 'notInBuildMode' };
  const target = resolvePlacement(gs, refOrIdx);
  if (!target || target.tile.contentId === null) return { ok: false, reason: 'empty' };
  const { ref, tile, isFence } = target;
  if (UNREPLACEABLE.has(tile.contentId)) {
    EventBus.emit(GE.TOAST_SHOW, { text: '🏠 【永恒】不可拆除', duration: 2000 });
    return { ok: false, reason: 'unreplaceable' };
  }
  const removedId = tile.contentId;
  // 通用规则：储存类 / 采摘类田块在拆除前先自动采摘一次
  harvestCropBeforeRemove(gs, tile, ref);
  // 生物类内容被拆除：归属生物全部死亡并移除（含 housed；无掉落），容量实时下降
  removeCreaturesOwnedByTile(gs, tile, { reason: 'facilityCleared' });
  tile.contentId = null;
  tile.contentState = {};

  if (removedId.startsWith('skill_')) {
    LinkSkillSystem.onSkillCardRemoved(gs, ref, removedId);
    InventorySystem.addItem(gs, removedId, 1);
    EventBus.emit(GE.TOAST_SHOW, { text: `🛠️ 拆除技能卡 ${ITEMS[removedId]?.name || removedId} → 回背包`, duration: 1500 });
    devLog.info('[Build] skill card returned to inventory on clear:', removedId);
  }

  EventBus.emit(GE.TILE_CONTENT_CHANGED, { ...tilePayload(gs, ref) });
  EventBus.emit(GE.INVENTORY_CHANGE, { type: 'clear', ...tilePayload(gs, ref), contentId: removedId });
  devLog.info('[Build] clearContent', ref, 'removed', removedId, isFence ? '(fence)' : '');
  return { ok: true };
}

/**
 * 编队变更（§12.1 L253 / 用户裁定 3）：角色已不在编队 → 其已放置技能自动拆除回背包。
 * 通用技能（roleId 为 null，如移形）不受编队限制。
 * @returns {number} 自动拆除的技能卡数量
 */
export function autoRemoveSkillsOutsideTeam(gs) {
  const roles = getActiveGroupRoles(gs);
  let removed = 0;
  for (const entry of contentEntries(gs)) {
    const { ref, tile, isFence } = entry;
    const contentId = tile.contentId;
    if (!contentId || !contentId.startsWith('skill_')) continue;
    const def = SKILLS[contentId];
    if (!def?.roleId || roles.includes(def.roleId)) continue;
    tile.contentId = null;
    tile.contentState = {};
    LinkSkillSystem.onSkillCardRemoved(gs, ref, contentId);
    InventorySystem.addItem(gs, contentId, 1);
    removed++;
    EventBus.emit(GE.TILE_CONTENT_CHANGED, { ...tilePayload(gs, ref) });
    EventBus.emit(GE.INVENTORY_CHANGE, { type: 'clear', ...tilePayload(gs, ref), contentId });
    devLog.info('[Build] 角色离队 → 自动拆除技能卡', contentId, 'tile', ref, isFence ? '(fence)' : '');
  }
  if (removed > 0) {
    EventBus.emit(GE.TOAST_SHOW, { text: `🛠️ 角色离队：${removed} 张技能卡已自动拆除 → 回背包`, duration: 1600 });
  }
  return removed;
}

export const BuildSystem = {
  GAME_MODE,
  enterBuildMode,
  exitBuildMode,
  forceModeByStory,
  placeContent,
  placeTerrain,
  placeFenceTerrain,
  clearContent,
  autoRemoveSkillsOutsideTeam,
};
