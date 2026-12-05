// src/state/gameState.js
// 全局状态（单一真相源）—— GS 对象 schema
// 完整结构定义见 architecture-spec.md §3
//
// 不可变更新约定：
//   所有系统修改 GS 前先 EventBus.emit(GE.XXX_CHANGE, payload)，再直接改 GS 属性。
//   UI 层只订阅事件刷新 DOM，不直接读/写 GS（只读）。

import { FENCE_ROW_COLS_INITIAL, CAPACITY_FRIENDLY_INITIAL, CAPACITY_DANGER_INITIAL, INITIAL_GOLD } from '../utils/constants.js';
import { createStarterInventory } from '../data/starterPack.js';
import { clampGold } from '../systems/GoldSystem.js';

/**
 * 创建初始 GS 对象
 * 地图初始 3×3，外圈 8 格全为 'none' 地形/虚空/无内容，
 * 左下 idx=6 自动放【家】(facility_home)。
 * 玩家初始位置在左下（家的位置 idx=6）。
 *
 * @param {{gold?: number}} [opts] 测试可覆盖初始金币（正式版默认 INITIAL_GOLD = 0）
 */
export function createInitialState(opts = {}) {
  const size = 3;
  const ring = size - 1; // = 2
  const outerTiles = [];
  for (let idx = 0; idx < 4 * ring; idx++) {
    outerTiles.push({
      idx,
      terrain: 'terrain_none',   // 开局 8 格全为无地形（v0.5 §9）；扩图生成的新格按 §4 的 50/40/10 抽取
      terrainAmount: 0,
      contentId: null,        // Phase 0 默认无内容
      states: [],             // 祝福/debuff 等临时状态
      dailyFlags: {},         // 每回合/每日限次标记，格式如 { 'facility_home_onEnter_0': 0 }
    });
  }

  // 左下 idx=6 放家
  const HOME_IDX = 6;
  outerTiles[HOME_IDX].contentId = 'facility_home';

  // 栅栏内初始化（初始 1×1）
  const fenceRowCols = FENCE_ROW_COLS_INITIAL; // = 1
  const fence = [];
  for (let r = 0; r < fenceRowCols; r++) {
    for (let c = 0; c < fenceRowCols; c++) {
      fence.push({
        row: r,
        col: c,
        terrain: 'terrain_none',
        terrainAmount: 0,
        creatures: [],
        items: [],
        // v0.6「小径」：栅栏格也可以成为地块内容载体（生效小径 = 临时外圈地块）
        contentId: null,
        contentState: {},
        states: [],
        dailyFlags: {},
        isPathOuter: false,
      });
    }
  }

  return {
    // ── 基础 ──
    gameOver: false,
    day: 1,
    turn: 0,
    // 日历（v0.5 §6.1）：开局 1 年 3 月 1 日 星期一；周 7 天 / 月 28 天 / 一年 4 个月
    calendar: { year: 1, month: 3, dayOfMonth: 1, weekday: 1 },

    // ── 随机 ──
    // 只记录主种子（日种子 = hash(masterSeed, day)）；日内已抽过的进度不入档
    rng: { masterSeed: Math.floor(Math.random() * 0x7fffffff) },

    // ── 事件池占用（§18.4）──
    // revealedToday：本日已揭露（受祝福显示 / 进入）的每日限1次与一次性事件
    // consumedOnce：本存档已进入过的一次性事件
    eventPool: { day: 1, revealedToday: [], consumedOnce: [] },

    // ── 玩家 ──
    player: {
      faction: 'party',     // 我方共用实体（含全部角色属性；见 data/factions.js）
      x: HOME_IDX,          // 初始在家（左下）
      y: 0,                 // 外圈格索引模式下 y 暂不使用
      // v0.6：玩家可站在生效小径所在的栅栏格；loc 是权威位置，x/position 仅为兼容镜像
      loc: { kind: 'outer', idx: HOME_IDX },
      hp: 100,
      maxHp: 100,
      atk: 10,
      stamina: 8,
      maxStamina: 8,
      minStamina: -3,
      gold: clampGold(opts.gold ?? INITIAL_GOLD),   // 正式版 0；测试脚本可传 { gold } 覆盖
      position: 'outer',
      // Phase 4 天赋相关字段
      dodgeRate: 0,              // 蹁跹天赋
      nextMoveNoStamina: false,  // 芋圆精灵
    },

    // ── 地图 ──
    map: {
      size,                 // 3
      outerTiles,
      fence,
      fenceRowCols,
    },

    // ── 容量 ──
    capacity: {
      friendly: CAPACITY_FRIENDLY_INITIAL,   // 4
      danger: CAPACITY_DANGER_INITIAL,       // 4
      extreme: 0,
      friendlyOverdue: 0,
      dangerOverdue: 0,
      extremeOverdue: 0,
    },

    // ── 生物 ──
    creatures: [],

    // ── 场上实体：土豆地雷（魔导书《土豆地雷》，栅栏内实体，非地块内容） ──
    //    每项 { id, sourceTileIdx, x, y, radius, blastRadius, turnsLeft, surfaced }
    mines: [],
    minesNextId: 1,

    // ── 场上实体：投射物（豌豆 / 卷心菜；实时实体，不入日初基线） ──
    projectiles: [],
    projectilesNextId: 1,

    // ── 本批魔导书跨日计数器 ──
    dandelionValueGained: 0,   // 精灵与自由之风：全场蒲公英累计提升价值
    dandelionTotemsToday: 0,   // 本日已获得 momo 图腾次数
    dandelionTotemDay: 1,
    violetResiduals: [],       // 紫罗兰残留香气 [{x,y,ref,untilDay}]
    sorrelSuppressedToday: [], // 过绽放：本日受过压制的地块键

    // ── 背包 ──
    inventory: {
      items: createStarterInventory(),   // 开局测试包（见 data/starterPack.js）
      outbox: [],           // 出货箱 12 格
    },

    // ── 快捷栏 ──
    hotbar: Array(10).fill(null), // 10 格，每格 null 或 { itemId }

    // ── 编队 ──
    team: {
      activeGroup: 0,
      groups: [
        { roles: ['yumo'], spirit: 'momo' },   // 第一组：余默 + momo
        { roles: [], spirit: null },
        { roles: [], spirit: null },
        { roles: [], spirit: null },
      ],
      dailyModifyCount: 0,
      // Phase 4 天赋/连携技相关字段
      dailyElementDamages: [],              // 何以为我天赋（本日元素种类）
      twinBuffNextAtkCritRateBonus: 0,      // 比翼天赋
      twinBuffActiveDays: 0,                // 比翼天赋
      xiayangRebornCooldownDay: 0,          // 涅槃天赋
      // ── 每日结算字段（DaySystem 跨天重置） ──
      dailyBlessCount: 0,                   // §12.2 momo 每日首次祈福计数
      dailyQingfengAtkBonus: 0,             // §12.8 晴风攻击加成层数
      qingfengAtkApplied: 0,                // B-1：本日晴风累计 atk 增量（跨天回滚）
      dailyInspireAtkApplied: 0,            // A-3 鼓舞：本日累计 atk 增量（跨天回滚）
      allWishesActive: false,               // 众愿：本日内火伤 +20% / 其余 -10%
      dailyDistanceMoved: 0,                // 移形：今日累计移动距离
      yumoNextElementOverride: null,        // 汲取：余默下一次攻击元素改写
      luyouyouNextCritBonus: 0,             // 屏息瞄准：陆悠悠下一次攻击暴击率加成
    },

    // ── 祝福 ──
    // Phase 2A 说明：全局 blessingQueue 已废弃，blessed 状态统一挂 tile.states[]（tile 级真相源）
    blessingQueue: [],  // 保留字段兼容存档，但已不参与游戏逻辑

    // ── 建造模式 ──
    buildMode: false,

    // ── 连携技 ──
    linkSkillQueue: [],
    // 连携技实例计数（按放置实例 `tileIdx|skillId` 独立：count / elements）
    linkSkillCounters: {},
    lastTurnLinkSkill: 0,

    // ── 每日限次计数器 ──
    dailyCounters: {},

    // ── Buff/Debuff ──
    activeBuffs: [],

    // ── 载具系统（Phase 4） ──
    // 载具是独立实体：每件一个实例（instanceId），同名不合并、不叠放、不入背包
    vehicle: {
      current: null,          // { instanceId, vehicleId, usageLeft }
      available: [],          // [{ instanceId, vehicleId, usageLeft }]
      nextInstanceId: 1,      // 实例 id 自增计数（稳定、可存档、不用时间戳）
      chanceUsedToday: false,
    },

    // ── 冷却记录（Phase 4） ──
    skillCooldowns: {},         // SkillSystem 用
    linkSkillCooldowns: {},     // LinkSkillSystem 用（键为放置实例 `tileIdx|skillId`）
    itemCooldowns: {},          // UseItemSystem 用（剩余回合数，TurnSystem 每回合递减）

    // ── 选中 / UI 状态 ──
    uiState: {
      selectedTileIdx: null,
      infoTab: 'content',
      activePanel: null,
      blessing: false,          // 祈福动画中标记
    },
  };
}
