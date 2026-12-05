// src/systems/GrimoireBatchSystem.js
// 本批 48 本魔导书的统一装配层：一次性注册 hooks、日初清理、实时投射物与结界同步。
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { HookDispatcher } from '../core/HookDispatcher.js';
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
import { tickSuppressionTurns, syncDictatorSuppression, revalidateBlackberrySuppression } from './SuppressSystem.js';
import { stepProjectiles } from './ProjectileSystem.js';
import { getTile } from '../core/TileAccess.js';
import { registerAlcoholGrimoires, tickAlcoholAddiction } from './AlcoholGrimoires.js';

let initialized = false;

function refFromPayload(p = {}) {
  return p.tileRef ?? p.tileIdx ?? null;
}

export function initGrimoireBatch(getGS) {
  if (initialized) return;
  initialized = true;

  initGrimoireValueSystem();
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

  EventBus.on(GE.BOOT, ({ gs } = {}) => {
    const g = gs || getGS?.();
    setGrimoireValueGs(g);
    syncGrimoireValueMultipliers(g);
    syncGrimoireAuras(g);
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
  });

  // 地块内容变化：紫罗兰残香 + 立即重算黑胡桃/独裁压制
  EventBus.on(GE.TILE_CONTENT_CHANGED, (p = {}) => {
    const gs = p.gs || getGS?.();
    if (!gs) return;
    if (p.oldContentId === 'facility_lavender' && p.newContentId !== 'facility_lavender') {
      const ref = refFromPayload(p);
      if (ref !== null) recordVioletResidual(gs, ref);
    }
    // 独裁一旦满足条件立刻压制/解除；黑胡桃来源消失后不残留旧压制
    syncDictatorSuppression(gs);
    revalidateBlackberrySuppression(gs);
    syncGrimoireAuras(gs);
  });
  EventBus.on(GE.INVENTORY_CHANGE, (p = {}) => {
    const gs = getGS?.();
    if (!gs) return;
    if (p.type === 'clear' && p.contentId === 'facility_lavender') {
      const ref = refFromPayload(p);
      if (ref !== null) recordVioletResidual(gs, ref);
    }
    if (p.type === 'remove' && String(p.itemId || '').startsWith('grimoire_')) {
      syncDictatorSuppression(gs);
      revalidateBlackberrySuppression(gs);
    }
    if (p.type === 'clear' || p.type === 'remove') syncGrimoireAuras(gs);
  });

  // 实时步进：投射物 + 结界
  getRealtimeClock(getGS).onStep((dt, gs) => {
    if (!gs) return;
    stepProjectiles(gs, dt);
    syncGrimoireAuras(gs);
  });
}

export const GrimoireBatchSystem = { initGrimoireBatch };
export default GrimoireBatchSystem;
