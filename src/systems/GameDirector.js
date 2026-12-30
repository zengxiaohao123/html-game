// src/systems/GameDirector.js
// 主导演类：游戏核心逻辑的入口和调度中心
// 职责：
//   1. 持有全局 GS 对象（单一真相源）
//   2. 启动时注册所有设施 hook（registerFacilities）
//   3. 提供对外操作接口（move / sleep），被 InputManager 调用
//   4. 手动放置 Phase 1 所需的设施（因为 gameState 初始只有 home）

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { HookDispatcher } from '../core/HookDispatcher.js';
import { createInitialState } from '../state/gameState.js';
import { initPathOnLoad } from './PathSystem.js';
import { migrateGS } from '../state/migrate.js';
import { DayBaseline } from '../state/DayBaseline.js';
import { devLog } from '../core/Logger.js';
import { registerFacilities } from '../data/facilities.js';
import { SLIME_KINDS } from '../data/creatures.js';
import { CreatureSystem } from './CreatureSystem.js';
import { MovementSystem } from './MovementSystem.js';
import { TurnSystem } from './TurnSystem.js';
import { SleepSystem } from './SleepSystem.js';
import { autoRemoveSkillsOutsideTeam } from './BuildSystem.js';
import { SkillSystem } from './SkillSystem.js';
import { InventorySystem } from './InventorySystem.js';
import { TalentSystem } from './TalentSystem.js';
import { LinkSkillSystem } from './LinkSkillSystem.js';
import { syncTalentVehicles } from './VehicleSystem.js';
import { getRealtimeClock } from './RealtimeClock.js';
import { canMoveNow, markMoved, resetMoveCooldown } from './MoveCooldown.js';
import { initInitialInventoryEffects } from './PassiveItemSystem.js';

/** 初始小麦田放置的格 idx（Phase 1 演示用） */
const INITIAL_WHEAT_TILE_IDX = 2; // 右上位置
/** 新开局演示生物数（§18.9：3 只随机史莱姆，真实生物并占容量；读档不注入） */
export const INITIAL_SLIME_COUNT = 3;

export class GameDirector {
  constructor() {
    /** @type {object} 全局状态对象（单一真相源） */
    this.gs = null;
    /** @type {object|null} 日初基线（本日开始时的冻结状态；存档只写它） */
    this.baseline = null;
    /** 是否已启动 */
    this.started = false;
    /** Panel 栈 —— 后开的在上，ESC 先关栈顶 */
    this.openPanels = [];
    /** 面板实例登记表（key → 面板/helper）：用于校验栈内条目是否真的显示着 */
    this.panelRefs = {};
    /** 已注册的 EventBus listener 标记（防止 start() 重复注册） */
    this._listenersRegistered = false;
    /**
     * 进入游戏场景回调（由 main.js 注入）：只有「新的游戏」与「读档成功」才会触发。
     * @type {((gs: object, mode: 'new' | 'load') => void) | null}
     */
    this.onEnterGame = null;
  }

  /**
   * 登记面板实例（供栈自愈校验用；main.js 装配时调用）
   * @param {string} key UI_PANEL_OPEN 使用的 panel key
   * @param {object} instance 面板实例（暴露 visible 或 helper.visible）
   */
  registerPanel(key, instance) {
    if (!key || !instance) return;
    this.panelRefs[key] = instance;
  }

  /** 读取面板实际可见性；未登记或无法判断时返回 null（不做判断） */
  _panelVisible(key) {
    const inst = this.panelRefs[key];
    if (!inst) return null;
    if (typeof inst.visible === 'boolean') return inst.visible;
    if (typeof inst.helper?.visible === 'boolean') return inst.helper.visible;
    return null;
  }

  /** 回收「栈里有、屏幕外没有」的幽灵条目（自愈，不抛错、不影响正常面板） */
  pruneOpenPanels(reason = '') {
    let removed = 0;
    for (const panel of [...this.openPanels]) {
      if (this._panelVisible(panel) === false) {
        this.openPanels = this.openPanels.filter((p) => p !== panel);
        removed += 1;
        devLog.warn('[GameDirector] 栈自愈：移除未显示的面板', panel, '原因=', reason || 'unknown');
      }
    }
    if (removed > 0) devLog.info('[GameDirector] openPanels 自愈后 →', this.openPanels);
    return removed;
  }

  /**
   * 校验刚入栈的面板是否真的打开了（面板 open 失败 / 提前 return 时不留下幽灵条目）
   * 延迟到当前事件分发结束后执行，等面板自身的 show() 完成。
   */
  _validatePanelEntry(key) {
    if (!this.openPanels.includes(key)) return;
    if (this._panelVisible(key) === false) {
      this.openPanels = this.openPanels.filter((p) => p !== key);
      devLog.warn('[GameDirector] 面板', key, '未实际显示 → 回收栈条目 →', this.openPanels);
    }
  }

  _registerOnce() {
    if (this._listenersRegistered) return;
    this._listenersRegistered = true;

    // 解耦订阅：CombatSystem.emit ELEMENT_DAMAGE_APPLIED → LinkSkillSystem.onElementDamage
    EventBus.on(GE.ELEMENT_DAMAGE_APPLIED, (payload) => {
      if (payload && payload.gs) {
        LinkSkillSystem.onElementDamage(payload.gs, {
          element: payload.element,
          byRoleId: payload.byRoleId,
          target: payload.target,
        });
      }
    });

    // B-2：载具移动同样推进回合（§6.3 一切移动消耗回合），并补【移动后】hook、
    //      移形距离累计（A-6）与强制睡觉检查 —— 与 GameDirector.move 的徒步路径对齐
    EventBus.on(GE.MOVE, (payload) => {
      if (!payload || !payload.byVehicle) return;
      const gs = this.gs;
      if (!gs) return;
      const distance = payload.distance || 1;
      LinkSkillSystem.onVehicleMoved(gs, { distance });
      HookDispatcher.fire('onMoveEnd', { gs, distance, fromIdx: payload.fromIdx, toIdx: payload.toIdx });
      TalentSystem.onMoveEnd(gs);
      const turnResult = TurnSystem.advanceTurn(gs, 1);
      if (turnResult.forcedSleep) {
        SleepSystem.sleep(gs, /* isAuto = */ true);
      }
    });

    // 编队修改 → 重新 fire passive（烹饪/蹁跹等常驻天赋按 roleId guard）
    EventBus.on(GE.TEAM_CHANGE, () => {
      // 裁定 3：角色离队 → 其已放置技能自动拆除回背包，再重算常驻天赋
      autoRemoveSkillsOutsideTeam(this.gs);
      TalentSystem.firePassive(this.gs);
      // 比翼 buff 跟随陆悠悠；巧遇跟随夏阳（进队补发 / 离队收回）
      TalentSystem.onTeamChange(this.gs);
      syncTalentVehicles(this.gs);
    });

    // Panel 栈维护（§16.20 / §16.21 / §16.14 中央接线）
    EventBus.on(GE.UI_PANEL_OPEN, ({ panel }) => {
      if (!panel) return;
      // 'magicShop' 与 'shop' 是同一个商店面板（§16.22），栈内统一记作 'shop'
      const key = panel === 'magicShop' ? 'shop' : panel;

      // §16.14：打开任何界面都**不改变**当前模式（探索/建造均保持），
      // 模式切换只允许「建造图标按钮」与「Tab」两条途径（BuildSystem.applyMode）。

      // §16.20：按其他界面快捷键 → 立即关闭当前界面，再打开新界面
      // §16.21 例外：商店已打开时，其他界面叠在商店之上（保留商店，关闭叠层回商店）
      const keepShop = key !== 'shop' && this.openPanels.includes('shop');
      for (const p of [...this.openPanels]) {
        if (p === key) continue;
        if (keepShop && p === 'shop') continue;
        EventBus.emit(GE.UI_PANEL_CLOSE, { panel: p });
      }

      if (!this.openPanels.includes(key)) {
        this.openPanels.push(key);
      }
      devLog.info('[GameDirector] openPanels +', key, '→', this.openPanels);
      // 只记录「确实已显示」的面板：当前事件分发结束后校验，open 失败的立刻回收
      if (this.panelRefs[key]) {
        setTimeout(() => this._validatePanelEntry(key), 0);
      }
    });
    EventBus.on(GE.UI_PANEL_CLOSE, ({ panel }) => {
      if (!panel) return;
      const idx = this.openPanels.indexOf(panel);
      if (idx >= 0) this.openPanels.splice(idx, 1);
      devLog.info('[GameDirector] openPanels -', panel, '→', this.openPanels);
      // 关闭路径兜底：顺手回收其他「不可见却仍在栈里」的幽灵条目
      this.pruneOpenPanels('panelClose:' + panel);
    });
  }

  /**
   * 新游戏（主菜单入口）：先清理 Panel 栈再 start()
   */
  startNewGame() {
    this.openPanels = [];
    // 先关闭所有已开的 Panel（逐个发 CLOSE 事件让 UI 清理）
    // 不发 STATE_RESET —— 某些订阅者（MapView 等）会解构 {gs}，但 start() 之前 gs 是 null
    // start() 末尾会发 BOOT 事件，所有 UI 模块都会收到并初始化
    this.start();
    this._notifyEnterGame('new');
  }

  /** 进入游戏场景（挂地图 / HUD）。只有新游戏与读档成功会调用。 */
  _notifyEnterGame(mode) {
    if (typeof this.onEnterGame === 'function' && this.gs) {
      this.onEnterGame(this.gs, mode);
    }
  }

  /**
   * 新开局预设：HotBar 预设格 + 初始技能卡（只在新游戏进入时注入，读档不注入）。
   * 历史上这段在 main.js 的 applyNewGamePresets 里，与 start() 的 INITIAL_ITEMS 分两处；
   * 现统一到 GameDirector，作为"新开局注入"的单一入口。数值保持原样，不合并。
   * @param {object} gs
   */
  applyNewGamePresets(gs) {
    const PRESET_HOTBAR = [
      { itemId: 'skill_yumo_slash',             qty: 1 },
      { itemId: 'skill_xiayang_flame_strike',   qty: 1 },
      { itemId: 'skill_luyouyou_careful_shot',  qty: 1 },
      { itemId: 'facility_tent',               qty: 2 },
      { itemId: 'facility_potato',              qty: 3 },
      { itemId: 'facility_strawberry',          qty: 1 },
      { itemId: 'facility_pea',                 qty: 1 },
      { itemId: 'resource_shop',                qty: 1 },
    ];
    PRESET_HOTBAR.forEach((p, i) => {
      gs.hotbar[i] = { itemId: p.itemId };  // 只存 itemId，不存 qty
      InventorySystem.addItem(gs, p.itemId, p.qty);
    });

    // 初始技能卡（按 characters.js 实导出的 SKILLS）：每人 2 张常用卡
    const PRESET_SKILL_CARDS = [
      { itemId: 'skill_yumo_slash',          qty: 1 },
      { itemId: 'skill_yumo_desperate',      qty: 1 },
      { itemId: 'skill_yumo_pioneer',         qty: 1 },
      { itemId: 'skill_xiayang_flame_strike', qty: 1 },
      { itemId: 'skill_xiayang_ignite',      qty: 1 },
      { itemId: 'skill_luyouyou_careful_shot', qty: 1 },
      { itemId: 'skill_luyouyou_wind_stop',   qty: 1 },
    ];
    PRESET_SKILL_CARDS.forEach((p) => InventorySystem.addItem(gs, p.itemId, p.qty));
    devLog.info('[GameDirector] 初始技能卡', PRESET_SKILL_CARDS.map((p) => p.itemId).join(', '));
  }

  /**
   * 启动游戏：创建 GS + 注册设施 + 广播 BOOT
   */
  start() {
    devLog.info('=== GameDirector.start() ===');

    // 防重复注册 EventBus listener
    this._registerOnce();

    // 1. 创建初始 GS
    this.gs = createInitialState();

    // 2. 手动放置小麦田（Phase 1 演示用：gameState 初始只有 home）
    if (this.gs.map.outerTiles[INITIAL_WHEAT_TILE_IDX]) {
      this.gs.map.outerTiles[INITIAL_WHEAT_TILE_IDX].contentId = 'facility_wheat';
      devLog.info('[GameDirector] 放置初始麦田, idx =', INITIAL_WHEAT_TILE_IDX);
    }

    // 3. 注册所有设施 hook 到 HookDispatcher
    HookDispatcher.clearAll(); // 先清空 Phase 0 的 demo hook
    registerFacilities();

    // 4. 统一实时时钟（单一定时器）：固定 200ms 逻辑步按 §18.3 顺序执行
    // 连携窗口过期 → 条件扫描 → 生物连续积分；原 1000ms 轮询与生物 2000ms 跳格已移除
    getRealtimeClock(() => this.gs).start();

    // 5. Phase 4：Agent 3 —— 天赋 passive
    TalentSystem.firePassive(this.gs);
    // 5.5 天赋限定载具（心想事成 → 巧遇）：夏阳在队即持有
    syncTalentVehicles(this.gs);

    // 6. 初始背包物品（让玩家有东西可选来建造）
    // A-13：skill_heart_force 为未知物品（数据库/设计文档均无此条目）—— 移除
    const INITIAL_ITEMS = [
      { id: 'facility_tent',       qty: 2 },
      { id: 'facility_rice',       qty: 2 },
      { id: 'facility_potato',     qty: 2 },
      { id: 'facility_tulip',      qty: 1 },
      { id: 'resource_shop',       qty: 1 },
      { id: 'resource_bus',        qty: 1 },
      { id: 'skill_yumo_slash',    qty: 1 },
    ];
    for (const it of INITIAL_ITEMS) {
      InventorySystem.addItem(this.gs, it.id, it.qty);
    }
    // 初始测试背包/起始背包是直接写入数组的，补结算一次性被动（会员卡/回忆录等）
    initInitialInventoryEffects(this.gs);
    devLog.info('[GameDirector] 初始化背包物品 ✓');

    // 6.5 新开局演示生物：3 只随机史莱姆（§18.9）
    //     真实调用 spawnCreature → 占容量、可移动/可战斗，不是装饰；
    //     只在 start()（新开局）注入，loadGame 读档不注入。
    const slimePool = SLIME_KINDS.slice();
    for (let i = 0; i < INITIAL_SLIME_COUNT; i++) {
      const pickIdx = Math.floor(Math.random() * slimePool.length);
      const kind = slimePool.splice(pickIdx, 1)[0];
      CreatureSystem.spawnCreature(this.gs, kind);
    }
    devLog.info(`[GameDirector] 新开局注入 ${INITIAL_SLIME_COUNT} 只史莱姆 ✓`);

    // 6.8 v0.6：初始化小径连通状态（新开局通常无小径，这里保持幂等）
    initPathOnLoad(this.gs);

    // 6. 广播 BOOT 事件（UI 模块会收到）
    EventBus.emit(GE.BOOT, { gs: this.gs });
    // 7. 同步 STATE_RESET（让缓存了 this.gs 的 UI 模块（TopBar 等）也能更新到新 GS 引用）
    EventBus.emit(GE.STATE_RESET, { gs: this.gs });

    // 8. 标记启动完成
    this.started = true;
    resetMoveCooldown(this.gs);

    // 8.5 【日初基线】新开局末尾冻结第 1 天开始基线（初始背包/家/玩家位置就绪、无任何演出）
    this.baseline = DayBaseline.capture(this.gs);
    DayBaseline.setCurrent(this.baseline);

    // 9. 栈自愈：BOOT / STATE_RESET 后只保留真正显示着的面板
    this.pruneOpenPanels('start');
    devLog.info('GameDirector 启动完成 ✓ day=', this.gs.day, 'stamina=', this.gs.player.stamina);
  }

  /**
   * 重新从存档加载 GS（Storage.load 成功后调用）
   * @param {object} loadedGs 从 Storage.load 拿到的 GS
   */
  loadGame(loadedGs) {
    if (!loadedGs) {
      devLog.warn('[GameDirector.loadGame] loadedGs 为空');
      return false;
    }
    migrateGS(loadedGs);  // ← 迁移：补全旧存档缺失字段 + 旧实时档归一化为日初基线
    // 读档后补齐天赋限定载具（旧档可能没有巧遇），必须在冻结基线之前完成
    syncTalentVehicles(loadedGs);

    // 直接读档（未经过新开局）时也必须先注册中央接线（MOVE / TEAM_CHANGE / 面板栈）
    this._registerOnce();

    // 载入的就是「本日开始」基线：冻结一份作为当前基线，再装回运行时（清演出/窗口/墙钟）
    this.baseline = DayBaseline.capture(loadedGs);
    DayBaseline.setCurrent(this.baseline);
    this.gs = DayBaseline.install(loadedGs);

    // 读档后确保统一实时时钟在跑（start() 幂等，时钟 getter 始终读 this.gs）
    getRealtimeClock(() => this.gs).start();

    // 读档后重新 fire passive（确保烹饪/蹁跹 maxHp/dodgeRate 正确）
    TalentSystem.firePassive(this.gs);

    // v0.6：读档后重算小径连通，并静默校正玩家位置（栅栏格可能已失效）
    initPathOnLoad(this.gs);

    EventBus.emit(GE.STATE_RESET, { gs: this.gs });
    EventBus.emit(GE.TILE_UPDATED);
    EventBus.emit(GE.STAT_CHANGE);
    resetMoveCooldown(this.gs);
    this.pruneOpenPanels('loadGame');
    devLog.info('[GameDirector.loadGame] 读档成功 day=', this.gs.day);
    this._notifyEnterGame('load');
    return true;
  }

  // ── 对外操作接口（供 InputManager 调用） ──

  /**
   * 尝试移动玩家（WASD / 相邻格「前往」共用）
   * 1 格移动统一走 MovementSystem.moveStep：
   * 载具规则允许落到该相邻格时按「使用载具」结算（VehicleSystem.tryMove 已发 MOVE/byVehicle，
   * 回合推进 / 【移动后】hook / 移形由下面的 GE.MOVE 订阅完成），这里不再重复推进；
   * 装备载具但该载具不允许该格时整键拦截（什么都不做）；未装备载具时按徒步跋涉推进回合。
   * @param {string} direction 'up' | 'right' | 'down' | 'left'
   * @returns {number|null} 成功返回最终停留格 idx，失败返回 null
   */
  move(direction) {
    // §5.2：两次移动之间至少间隔 0.5 秒。冷却期间直接忽略（不排队、不累积）。
    if (!canMoveNow(this.gs)) {
      devLog.info('[GameDirector] 移动冷却中，忽略本次移动:', direction);
      return null;
    }
    const result = MovementSystem.moveStep(this.gs, direction);
    if (result.blocked) {
      // 装备了载具但该载具不允许这 1 格：本次 WASD 整体拦截
      // 不移动、不扣行动力、不推进回合、不记冷却、不发 MOVE / 任何事件
      return null;
    }
    if (!result.ok) return null;

    if (result.byVehicle) {
      // 载具移动：markMoved / 回合 / 强制睡觉 / 移形等已在 VehicleSystem.tryMove
      // 与 GE.MOVE 订阅中完成，避免重复推进
      return result.finalIdx;
    }

    // 只有真正走动了才记录时间戳（撞墙/边界不占用冷却）
    markMoved(this.gs);

    // 推进回合
    const turnResult = TurnSystem.advanceTurn(this.gs, 1);

    // 检查是否强制睡觉
    if (turnResult.forcedSleep) {
      SleepSystem.sleep(this.gs, /* isAuto = */ true);
    }

    return result.finalIdx;
  }

  /**
   * 睡觉换日（立即执行，不做二次确认）
   * 玩家入口请走 requestSleep()：按钮 / P 键共用 ConfirmAction 状态机。
   * @returns {boolean} 是否成功睡觉
   */
  sleep() {
    if (!this.gs) return false;
    SleepSystem.sleep(this.gs, /* isAuto = */ false);
    return true;
  }

  /**
   * 玩家主动睡觉入口（🛌 按钮 / P 键，二者同一条链路）
   * §16.10：行动力 > 0 → 先弹文字弹窗（说明行动力尚未耗尽，选项 取消 / 睡觉）；
   * 弹窗里点「睡觉」才进入二次确认（按钮变底色 + 「你确定这么做？」），再点一次同一 tick 换日。
   * 行动力已耗尽 → 无需弹窗，直接睡。
   * @returns {boolean} 本次是否已真正执行睡觉
   */
  requestSleep() {
    if (!this.gs) return false;
    if (this.gs.player.stamina <= 0) return this.sleep();
    EventBus.emit(GE.DIALOG_SHOW, {
      title: '睡觉',
      content: '行动力尚未耗尽，是否确定睡觉？',
      // 与信息区同手感：出现时向左滑入、选完后快速向右滑出（仅睡觉 / 跳过两个入口）
      slide: true,
      options: [
        { label: '取消', safe: true, onSelect: () => {} },
        { label: '睡觉', onSelect: () => { SleepSystem.sleep(this.gs, /* isAuto = */ false); } },
      ],
    });
    return false;
  }

  /**
   * 获取当前 GS（供 UI 层只读使用）
   * @returns {object}
   */
  getGS() {
    return this.gs;
  }

  /**
   * 获取日初基线（存档只写这份冻结副本，不是日内实时状态）
   * @returns {object|null}
   */
  getBaseline() {
    return DayBaseline.getCurrent() || this.baseline;
  }

  /**
   * ESC 层级栈关闭：关栈顶的 Panel，栈空则打开设置
   * 二级子面板（如 TeamPanel 的快捷编队）由各 Panel 内部自行关闭
   */
  handleESC() {
    // §16.14：ESC 不是模式切换途径（只切建造图标 / Tab），此处只处理面板层级
    // SettingsPanel 打开时：直接关闭它，不经过 openPanels 栈
    // （SettingsPanel 通过 GE.UI_PANEL_OPEN/CLOSE 自己管理 visible，不在 openPanels 里）
    if (this.settingsPanel?.visible) {
      this.settingsPanel.hide();
      devLog.info('[GameDirector] ESC → 关闭设置面板');
      return;
    }
    // 栈顶优先关
    const stackTop = this.openPanels[this.openPanels.length - 1];
    if (stackTop) {
      EventBus.emit(GE.UI_PANEL_CLOSE, { panel: stackTop });
      devLog.info('[GameDirector] ESC 关闭栈顶:', stackTop);
      return;
    }
    // 栈空 → 打开设置
    EventBus.emit(GE.UI_PANEL_OPEN, { panel: 'settings' });
    devLog.info('[GameDirector] ESC 栈空 → 打开设置');
  }
}

export default GameDirector;
