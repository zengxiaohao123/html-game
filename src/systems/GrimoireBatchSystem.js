// 本批 48 本魔导书的统一装配层：一次性注册 hooks、日初清理、实时投射物与结界同步。
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { HookDispatcher, wireOnceByEpoch } from '../core/HookDispatcher.js';
import { contentEntries, fenceIdxOf } from '../core/TileAccess.js';
import { getRealtimeClock } from './RealtimeClock.js';
import { syncGrimoireValueMultipliers, setGrimoireValueGs, initGrimoireValueSystem } from './GrimoireValueSystem.js';
import { twinStarDaily } from './StrawberryGrimoires.js';
import { registerCabbageGrimoires } from './CabbageGrimoires.js';
import { registerStarfruitGrimoires } from './StarfruitGrimoires.js';
import { registerSunflowerGrimoires } from './SunflowerGrimoires.js';
import { registerVioletGrimoires } from './VioletGrimoires.js';
import { registerPumpkinFoolPlace } from './PumpkinFoolPlace.js';
import { registerCornGrimoires } from './CornGrimoires.js';
import { syncGrimoireAuras, recordVioletResidual } from './GrimoireAuraSystem.js';
import { tileInVioletAura } from './AllyBonusSystem.js';
import { tickSuppressionTurns, syncDictatorSuppression } from './SuppressSystem.js';
import { stepProjectiles } from './ProjectileSystem.js';
import { getTile } from '../core/TileAccess.js';
import { registerAlcoholGrimoires, tickAlcoholAddiction } from './AlcoholGrimoires.js';

let initialized = false;
let wiredEpoch = -1;

function refFromPayload(p = {}) {
  return p.tileRef ?? p.tileIdx ?? null;
}

function emitTileUpdated(gs, ref) {
  if (typeof ref === 'number') {
    EventBus.emit(GE.TILE_UPDATED, { tileIdx: ref });
  } else if (ref && typeof ref === 'object') {
    EventBus.emit(GE.FENCE_TILE_UPDATED, { tileRef: ref, fenceIdx: fenceIdxOf(gs, ref) });
  }
}

/** 紫罗兰香气范围变化时，通知范围内所有地块（含空地块）立即重绘信息区 */
function refreshVioletAuraTiles(gs) {
  if (!gs) return;
  for (const { ref } of contentEntries(gs)) {
    if (tileInVioletAura(gs, ref)) emitTileUpdated(gs, ref);
  }
}

/**
 * 魔导书 hook 装配（实际注册逻辑；外层 wireHooks 按 epoch 去重）。
 * GameDirector.start() 会 HookDispatcher.clearAll()，所以 BOOT 后必须按 epoch 重新挂一次；
 * 否则这些魔导书的【经过时】等 hook 会在开局时被清空。
 */
function wireHooksInner() {
  registerCabbageGrimoires();
  registerStarfruitGrimoires();
  registerSunflowerGrimoires();
  registerVioletGrimoires();
  registerPumpkinFoolPlace();
  registerCornGrimoires();
  registerAlcoholGrimoires();

  HookDispatcher.register('onDailyStart', ({ gs }) => {
    twinStarDaily(gs);
    syncGrimoireAuras(gs);
  });

  HookDispatcher.register('onTurnStart', ({ gs }) => {
    tickSuppressionTurns(gs);
    syncDictatorSuppression(gs);
    syncGrimoireAuras(gs);
  });

  HookDispatcher.register('onMoveEnd', ({ gs }) => syncGrimoireAuras(gs));
  HookDispatcher.register('onPlace', ({ gs }) => syncGrimoireAuras(gs));
  HookDispatcher.register('onEnter', ({ gs }) => syncGrimoireAuras(gs));
  HookDispatcher.register('onDailyEnd', ({ gs }) => syncGrimoireAuras(gs));
}

/** 按 epoch 补挂 hook（clearAll 之后自动重挂一次） */
function wireHooks() {
  wiredEpoch = wireOnceByEpoch(wireHooksInner, wiredEpoch);
}

export function initGrimoireBatch(getGS) {
  if (!initialized) {
    initialized = true;
    initGrimoireValueSystem();

    EventBus.on(GE.BOOT, ({ gs } = {}) => {
      const g = gs || getGS?.();
      wireHooks();
      setGrimoireValueGs(g);
      syncGrimoireValueMultipliers(g);
      syncGrimoireAuras(g);
      refreshVioletAuraTiles(g);
    });
    EventBus.on(GE.DAY_START, ({ gs } = {}) => {
      const g = gs || getGS?.();
      setGrimoireValueGs(g);
      syncGrimoireValueMultipliers(g);
    });
    EventBus.on(GE.ITEM_GAINED, ({ itemId } = {}) => {
      const g = getGS?.();
      if (!g) return;
      // 新获得魔导书后立即刷新价值倍率（不必等日初）
      syncGrimoireValueMultipliers(g);
      if (itemId === 'grimoire_alcohol') tickAlcoholAddiction(g, { acquired: true });
      if (String(itemId || '').startsWith('grimoire_violet')) {
        syncGrimoireAuras(g);
        refreshVioletAuraTiles(g);
      }
    });

    // 地块内容变化：紫罗兰残香 + 立即重算独裁压制。
    // 黑胡桃的压制只在【每一日开始时】施加一次：拆除黑胡桃或内容变化都不回算，
    // 已施加的压制持续到当天结束（不能把一次性效果做成持续施加）。
    EventBus.on(GE.TILE_CONTENT_CHANGED, (p = {}) => {
      const gs = p.gs || getGS?.();
      if (!gs) return;
      const violetChanged = p.oldContentId === 'facility_lavender' || p.newContentId === 'facility_lavender';
      if (p.oldContentId === 'facility_lavender' && p.newContentId !== 'facility_lavender') {
        const ref = refFromPayload(p);
        if (ref !== null) recordVioletResidual(gs, ref);
      }
      // 独裁一旦满足条件立刻压制/解除；黑胡桃的当日压制不回算
      syncDictatorSuppression(gs);
      syncGrimoireAuras(gs);
      if (violetChanged) refreshVioletAuraTiles(gs);
    });
    EventBus.on(GE.INVENTORY_CHANGE, (p = {}) => {
      const gs = getGS?.();
      if (!gs) return;
      if (p.type === 'clear' && p.contentId === 'facility_lavender') {
        const ref = refFromPayload(p);
        if (ref !== null) recordVioletResidual(gs, ref);
        refreshVioletAuraTiles(gs);
      }
      if (p.type === 'remove' && String(p.itemId || '').startsWith('grimoire_')) {
        syncDictatorSuppression(gs);
      }
      if (p.type === 'clear' || p.type === 'remove') syncGrimoireAuras(gs);
      if (String(p.itemId || '').startsWith('grimoire_violet')) refreshVioletAuraTiles(gs);
    });

    // 实时步进：投射物 + 结界。
    // onStep 传入的是毫秒，而 ProjectileSystem 使用秒；这里必须 /1000，
    // 否则投射物每步移动 200 秒距离，会瞬间越过目标/寿命，表现为“只发射不造成伤害”。
    getRealtimeClock(getGS).onStep((dt, gs) => {
      if (!gs) return;
      stepProjectiles(gs, dt / 1000);
      syncGrimoireAuras(gs);
    });
  }

  // 首次调用时先挂一次；若随后 GameDirector.clearAll，BOOT 会按新 epoch 再挂。
  wireHooks();
}

export const GrimoireBatchSystem = { initGrimoireBatch };
export default GrimoireBatchSystem;
