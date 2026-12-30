// src/core/GameEvents.js
// 所有 EventBus 事件名常量集中管理，禁止直接使用字符串字面量。
// 新增事件时请同步更新 architecture-spec.md §2.3。

export const GE = {
  // ── 生命周期 ──
  BOOT: 'boot',
  STATE_RESET: 'state:reset',

  // ── 玩家操作 ──
  MOVE: 'player:move',
  MOVE_BLOCKED: 'player:moveBlocked',
  SLEEP: 'player:sleep',
  BLESS: 'player:bless',
  BLESS_START: 'player:blessStart',   // 抽奖动画开始（按下瞬间已结算完毕，此事件只带表现数据）
  BLESS_DONE: 'player:blessDone',     // 祈福结算完成（按下瞬间触发：状态已挂、hook 已 fire、回合已推进）
  BLESS_FINISH: 'player:blessFinish', // 动画结束（只解锁 uiState.blessing，不再结算）

  // ── 回合 / 时间 ──
  TURN_ADVANCE: 'turn:advance',
  DAY_START: 'day:start',
  DAY_END: 'day:end',

  // ── 数值变化 ──
  STAMINA_CHANGE: 'stamina:change',
  HP_CHANGE: 'hp:change',
  GOLD_CHANGE: 'gold:change',
  ATK_CHANGE: 'atk:change',
  STAT_CHANGE: 'stat:change',

  // ── 地图 ──
  TILE_UPDATED: 'tile:updated',
  TILE_CLICKED: 'tile:clicked',
  FENCE_TILE_CLICKED: 'fence:tile_clicked',
  FENCE_TILE_UPDATED: 'fence:tile_updated',   // 栅栏内地块状态变化（地形等）
  TILE_TERRAIN_CHANGED: 'tile:terrain_changed', // 某格地形变化（payload: tileIdx 或 fenceIdx）
  TILE_CONTENT_CHANGED: 'tile:content_changed', // 某格内容/放置道具变化（payload: tileIdx 或 fenceIdx）
  TERRAIN_DEPLETED: 'terrain:depleted',
  PATH_EFFECT_CHANGED: 'path:effect_changed', // 小径连通状态变化（生效/还原）
  MAP_EXPANDED: 'map:expanded',       // 农场扩建：外圈行/列数变化，整图需重排

  // ── 背包 / 放置 ──
  INVENTORY_CHANGE: 'inventory:change',
  ITEM_GAINED: 'item:gained',
  ITEM_LOST: 'item:lost',
  PLACEMENT: 'placement',

  // ── 生物 ──
  CREATURE_SPAWNED: 'creature:spawned',
  CREATURE_DEFEATED: 'creature:defeated',
  CREATURE_STATE_CHANGED: 'creature:stateChanged', // 生物实例运行时状态变化（如吃到草 →【已投喂】，payload: { creatureId }）
  CAPACITY_CHANGE: 'capacity:change',

  // ── 战斗 / 技能 ──
  SKILL_TRIGGERED: 'skill:triggered',
  SKILL_USED_ON_TILE: 'skill:usedOnTile',    // 主动技能在某地块结算（UI 层据此做该地块红色瞬时高亮）
  DAMAGE_DEALT: 'damage:dealt',
  DAMAGE_TAKEN: 'damage:taken',
  DAMAGE_DODGED: 'damage:dodged',            // Phase 4：闪避成功
  SHIELD_ABSORB: 'damage:shieldAbsorb',      // 护盾吸收伤害（部分或全部）
  ATTACK_HIT: 'damage:attackHit',            // 命中但未造成伤害（例如护盾完全挡下）
  ELEMENT_IMMUNE_HIT: 'element:immuneHit',   // Phase 3：元素免疫命中
  ELEMENT_DAMAGE_APPLIED: 'element:damageApplied', // Agent 3：元素伤害应用后（LinkSkill 解耦）
  LINK_SKILL_READY: 'linkskill:ready',
  LINK_SKILL_EXPIRE: 'linkskill:expire',

  // ── Debuff / Buff ──
  BUFF_APPLIED: 'buff:applied',              // Phase 3
  BUFF_REMOVED: 'buff:removed',              // Phase 3

  // ── UI ──
  UI_PANEL_OPEN:  'ui:panel:open',
  UI_PANEL_CLOSE: 'ui:panel:close',
  UI_MODE_CHANGE: 'ui:mode:change',
  TOAST_SHOW:     'toast:show',
  INFO_SHOW_BLESS: 'ui:infoShowBless',   // 点击精灵 → 信息区切到祈福 tab

  // —— 道具指向（需要选目标地块的消耗道具）——
  TARGETING_START: 'targeting:start',
  TARGETING_END:   'targeting:end',
  HOTBAR_SELECT_SLOT: 'hotbar:selectSlot',

  // ── Phase 4 —— 角色 / 编队 / 合成 / 商店 / 载具 / 连携技 / 任务 ──
  DIALOG_SHOW:        'dialog:show',
  SHOP_OPEN:          'shop:open',
  SHOP_BUY:           'shop:buy',
  FORGE_COMPLETE:     'forge:complete',
  VEHICLE_GAIN:       'vehicle:gain',
  VEHICLE_ATTACH:     'vehicle:attach',
  CHARACTER_SELECTED: 'character:selected',
  TEAM_CHANGE:        'team:change',
  LINK_SKILL_QUEUE:   'linkSkill:queue',
  TASK_COMPLETE:      'task:complete',
  TASK_OPEN:          'task:open',

  // ── 剧情 / 事件（§16.5）──
  STORY_SHOW:  'story:show',   // 请求播放一段剧情/事件脚本（payload: {script, ctx})
  STORY_START: 'story:start',  // 剧情区已打开（payload: {id, title})
  STORY_NODE:  'story:node',   // 推进到某个节点（payload: {id, nodeKey})
  STORY_END:   'story:end',    // 剧情/事件结束、输入恢复（payload: {id, reason})

  // ── 存档 ──
  SAVE_DONE: 'save:done',
  LOAD_DONE: 'load:done',
};
