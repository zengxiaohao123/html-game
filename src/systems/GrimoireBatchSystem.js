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
import { tickSuppressionTurns, syncDictatorSuppression } from './SuppressSystem.js';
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

  // 紫罗兰被拆除/替换：记录 3 天残留香气
  EventBus.on(GE.TILE_CONTENT_CHANGED, (p = {}) => {
    if (p.oldContentId !== 'facility_lavender') return;
    if (p.newContentId === 'facility_lavender') return;
    const gs = p.gs || getGS?.();
    const ref = refFromPayload(p);
    if (!gs || ref === null) return;
    recordVioletResidual(gs, ref);
    syncGrimoireAuras(gs);
  });
  EventBus.on(GE.INVENTORY_CHANGE, (p = {}) => {
    if (p.type !== 'clear' || p.contentId !== 'facility_lavender') return;
    const gs = getGS?.();
    const ref = refFromPayload(p);
    if (!gs || ref === null) return;
    recordVioletResidual(gs, ref);
    syncGrimoireAuras(gs);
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
