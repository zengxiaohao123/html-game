// src/ui/panels/InventoryPanel.js
// 第 5 批 UI 对齐（§16.15 背包页面 + §16.14 背包放置按钮）
//   ▸ 面板：非全屏占大半个屏幕，四周留一点背景可见；内容不会撑大
//   ▸ 顶部：8 tab —— 总览/设施/资源/技能/地形/产物/道具/杂物（总览含全部，其余互斥）
//   ▸ 左：  该分类物品图标格（无文字，iconEl 渲染 + 固定空槽渲染）
//   ▸ 右上：详情卡（图标 + 名称 + 数量 + 单价/总价值 + 描述）
//   ▸ 右中：行动区（固定存在，点物品才激活；滑块默认 1 + min/-1/+1/max 四按钮 + 确认/取消）
//   ▸ 右下：出货箱 2×6 共 12 格（不同物品各占一格、同物品自动叠放；固定渲染，空格也画）
//   ▸ 交互：左键点物品（背包 or 出货箱）→ 行动区激活选数量 → 确认（背包选中=放入出货箱，出货箱选中=取回）
//   ▸ §16.14：建造模式下背包里可放置物品（地块内容类）有「放置」按钮，点击关背包走 pendingPlaceContentId 流程
//   ▸ UI_PANEL_OPEN('inventory') 幂等显示：已显示只刷新，绝不 toggle 关闭
//
// 订阅：GE.INVENTORY_CHANGE / GE.STATE_RESET / GE.UI_PANEL_OPEN/ CLOSE('inventory') / GE.UI_MODE_CHANGE

import { EventBus } from '../../core/EventBus.js';
import { GE } from '../../core/GameEvents.js';
import { Assets } from '../../core/Assets.js';
import { ITEMS } from '../../data/items.js';
import { SKILLS } from '../../data/characters.js';
import { POTIONS } from '../../data/potions.js';
import { UseItemSystem } from '../../systems/UseItemSystem.js';
import { ItemTargeting } from '../../systems/ItemTargeting.js';
import { getDef as getFacilityDef } from '../../data/facilities.js';
import { InventorySystem } from '../../systems/InventorySystem.js';
import { OUTBOX_SLOTS } from '../../utils/constants.js';
import { createEl, qs, iconEl } from '../dom.js';
import { renderTraitBadges, renderContentRows, rowsFromDescription } from '../TraitBadges.js';
import { rarityFill, fieldContentRows } from '../../data/fieldTraits.js';
import { renderTermText } from '../TermText.js';
import { CATEGORY_TABS as TABS, createCategoryBar } from '../CategoryBar.js';

/** 8 个 tab 定义统一由 CategoryBar 提供（与商店售卖页同一份实现，禁止面板内另拼） */

export class InventoryPanel {
  constructor(director) {
    this.director = director;
    this.mask = null;
    this.panel = null;
    this.tabBar = null;
    this.tabBtns = [];
    this.listEl = null;          // 左：背包大网格（固定宽高）
    this.detailEl = null;        // 右上：详情卡（固定宽高）
    this.actionEl = null;        // 右中：行动区（固定存在，点物品才激活）
    this.outboxGridEl = null;    // 右下：出货箱 12 格（固定宽高）
    this.actionQtyLabel = null;  // 行动区当前数量显示 DOM（缓存，render 时复用）
    this.selectedTabIdx = 0;
    this.selectedItemId = null;  // 当前选中 itemId
    this.selectedTagKey = '';    // 当前选中堆的展示词条键（词条不同 = 不同物品堆）
    this.selectedValue = undefined; // 当前选中堆的实例价值（郁金香等：同 itemId 不同价值是不同堆）
    this.selectedFrom = null;    // 'items' | 'outbox'
    this.currentQty = 1;         // 行动区当前数量
    this.maxQty = 1;             // 行动区数量上限
    this.visible = false;
  }

  // ─────────────────────── 构建 DOM（固定布局，内容不会撑大） ───────────────────────
  mount(parent = qs('body')) {
    // 全屏遮罩（黑色半透明）：层级 6000，高于左上角 HUD / 容量条（80）与商店（5500）；
    // 低于设置（6200）/ 连接技能（6500）/ 剧情对话框（9000）。
    this.mask = createEl('div', {
      class: ['panel-mask', 'inventory-mask'],
      style: { zIndex: 6000 },
      parent,
      onclick: (e) => { if (e.target === this.mask) this.hide(); },
    });

    this.panel = createEl('div', {
      class: ['panel-card', 'inventory-panel'],
      style: { position: 'relative' },
      parent: this.mask,
    });

    // 右上角 ✖（绝对定位、不占流）：删除标题行后保留唯一关闭控件；
    // 原本标题行占用的整块高度全部还给 .inv-body（面板外框尺寸不变）
    createEl('button', {
      class: 'inventory-close', text: '✖', parent: this.panel,
      style: { position: 'absolute', top: '6px', right: '8px', zIndex: '2' },
      onclick: () => this.hide(),
    });

    // 主 body：左列（tabBar + 背包网格） / 右列（详情卡 + 行动区 + 出货箱）
    const body = createEl('div', { class: 'inv-body', parent: this.panel });
    const leftCol = createEl('div', { class: 'inv-left', parent: body });
    const rightCol = createEl('div', { class: 'inv-right', parent: body });

    // Tab bar —— 隶属于左侧部分（不是横跨整个面板顶部）
    // 与商店售卖页共用同一实现（src/ui/CategoryBar.js），保证分组/顺序/选中态不漂移
    const tabBarWrap = createEl('div', { class: 'inv-left-top', parent: leftCol });
    const tabRes = createCategoryBar({
      parent: tabBarWrap,
      activeIdx: 0,
      onSelect: (i) => this._switchTab(i),
    });
    this.tabBar = tabRes.bar;
    this.tabBtns = tabRes.btns;

    // 左：tab bar 下方是背包大网格
    this.listEl = createEl('div', { class: 'inv-grid-wrap', parent: leftCol });

    // 右：上半（融为一体，内部左右分栏）+ 下半（出货箱）
    // 内联抬高右上区（详情新增数量/合成材料行，200px 不够）
    const rightTop = createEl('div', { class: 'inv-right-top', style: { flex: '0 0 252px' }, parent: rightCol });
    this.detailEl = createEl('div', { class: 'inv-right-top-left', parent: rightTop });
    this.actionEl = createEl('div', { class: 'inv-right-top-right', parent: rightTop });

    // 右下：出货箱 —— 标题木条 + 木框 + 格子
    const outboxWrap = createEl('div', { class: 'inv-outbox-wrap', parent: rightCol });
    createEl('div', { class: 'inv-outbox-title', text: '📦 出货箱', parent: outboxWrap });
    const outboxFrame = createEl('div', { class: 'inv-outbox-frame', parent: outboxWrap });
    this.outboxGridEl = createEl('div', { class: 'outbox-grid', parent: outboxFrame });

    this._subscribeEvents();
    this.mask.style.display = 'none';
  }

  // ─────────────────────── 事件订阅 ───────────────────────
  _subscribeEvents() {
    // 事件开始 / 结束时刷新行动区（事件期间行动区不渲染，结束后恢复）
    EventBus.on(GE.STORY_START, () => this.visible && this._reRender());
    EventBus.on(GE.STORY_END, () => this.visible && this._reRender());
    EventBus.on(GE.INVENTORY_CHANGE, () => this.visible && this._reRender());
    EventBus.on(GE.STATE_RESET, () => this.visible && this._reRender());
    EventBus.on(GE.UI_PANEL_OPEN, ({ panel }) => {
      if (panel === 'settings' && this.visible) this.hide();
      // 幂等显示：已显示只刷新内容，绝不 toggle 关闭（开新面板关旧面板由 GameDirector 中央处理）
      if (panel === 'inventory') {
        if (this.visible) this._reRender();
        else this.show();
      }
    });
    EventBus.on(GE.UI_PANEL_CLOSE, ({ panel }) => {
      if (panel === 'inventory' && this.visible) this.hide();
    });
    // Tab 切换探索/建造模式时实时刷新（物品"放入出货箱/放置"两种行为依赖当前模式）
    EventBus.on(GE.UI_MODE_CHANGE, () => this.visible && this._reRender());
  }

  // ─────────────────────── 开关 ───────────────────────
  show() {
    if (!this.mask || this.visible) return;
    this.visible = true;
    this.mask.style.display = 'flex';
    this.mask.classList.add('visible');
    const gs = this._getGS();
    if (gs) { gs.uiState = gs.uiState || {}; gs.uiState.activePanel = 'inventory'; }
    this.selectedItemId = null;
    this.selectedTagKey = '';
    this.selectedValue = undefined;
    this.selectedFrom = null;
    this.currentQty = 1;
    this.maxQty = 1;
    this._reRender();
    if (this.listEl) this.listEl.scrollTop = 0;
  }

  hide() {
    if (!this.mask || !this.visible) return;
    this.visible = false;
    this.mask.classList.remove('visible');
    this.mask.style.display = 'none';
    const gs = this._getGS();
    if (gs && gs.uiState && gs.uiState.activePanel === 'inventory') gs.uiState.activePanel = null;
    EventBus.emit(GE.UI_PANEL_CLOSE, { panel: 'inventory' });
  }

  _switchTab(idx) {
    if (idx < 0 || idx >= TABS.length) return;
    this.selectedTabIdx = idx;
    this.tabBtns.forEach((b, i) => i === idx ? b.classList.add('active') : b.classList.remove('active'));
    this.selectedItemId = null;
    this.selectedTagKey = '';
    this.selectedValue = undefined;
    this.selectedFrom = null;
    this.currentQty = 1;
    this.maxQty = 1;
    this._reRender();
    if (this.listEl) this.listEl.scrollTop = 0;
  }

  _reRender() {
    // 点击物品查看详情会重建列表；保留滚动位置，避免背包页面向回跳
    const keptScroll = this.listEl ? this.listEl.scrollTop : 0;
    this._renderList();
    this._renderDetail();
    this._renderActionZone();
    this._renderOutbox();
    if (this.listEl) this.listEl.scrollTop = keptScroll;
  }

  // ─────────────────────── 左：背包大网格（固定高度，空槽也渲染） ───────────────────────
  _renderList() {
    this.listEl.innerHTML = '';
    const gs = this._getGS();
    if (!gs) return;

    const tabDef = TABS[this.selectedTabIdx];
    if (tabDef.phaseReady === false) {
      createEl('div', {
        style: { padding: '60px 20px', textAlign: 'center', color: '#b0a090', fontSize: '14px' },
        text: '✨ 该分类将在后续阶段开放 ✨',
        parent: this.listEl,
      });
      return;
    }

    const list = (gs.inventory?.items || []).filter(e => tabDef.match(e.itemId));

    const grid = createEl('div', { class: 'inv-big-grid', parent: this.listEl });
    if (list.length === 0) {
      // 即使没物品，也渲染几行空槽保持固定布局（用户要求"固定空间和空白"）
      for (let i = 0; i < 15; i++) {
        const emptySlot = createEl('div', { class: ['inv-big-slot', 'empty'], parent: grid });
        emptySlot.style.visibility = 'hidden'; // 占位但不可见（实际不可点击）
      }
      return;
    }

    for (const entry of list) {
      const entryTagKey = InventorySystem.tagKeyOf(entry.tags);
      const entryValue = entry.value;
      const selected = this.selectedFrom === 'items'
        && this.selectedItemId === entry.itemId
        && this.selectedTagKey === entryTagKey
        && this.selectedValue === entryValue;
      const slot = createEl('div', {
        class: ['inv-big-slot', selected ? 'selected' : ''],
        parent: grid,
      });
      // 槽位整体按物品稀有度染色（稀有度 0 / 99 原色）
      slot.style.background = rarityFill(ITEMS[entry.itemId]?.rarity);

      const name = this._resolveName(entry.itemId);
      const tagSuffix = Array.isArray(entry.tags) && entry.tags.length > 0
        ? `（${entry.tags.map(t => `【${t}】`).join('')}）` : '';
      // §16.15：左侧物品图标格，无文字（iconEl 渲染）
      const iconWrap = createEl('div', { class: 'inv-big-emoji', parent: slot });
      iconWrap.appendChild(this._iconElFor(entry.itemId, '38px'));
      // 数量角标：右下角常驻（数量为 1 也显示），pointer-events:none 不影响格子点击
      createEl('div', { class: 'inv-big-qty', text: `×${entry.qty}`, parent: slot });
      // 展示词条角标（【湛蓝】【违禁品】）：词条不同的堆分别展示
      if (Array.isArray(entry.tags) && entry.tags.length > 0) {
        createEl('div', {
          style: {
            position: 'absolute', left: '2px', top: '2px', right: '2px',
            fontSize: '10px', lineHeight: '1.1', color: '#2b6cff',
            fontWeight: '700', textAlign: 'left', pointerEvents: 'none',
            overflow: 'hidden',
          },
          text: entry.tags.map(t => `【${t}】`).join(''),
          parent: slot,
        });
      }
      slot.title = `${name}${tagSuffix} ×${entry.qty}`;

      // 拖拽（§16.15 / §16.19 / §16.23）：所有背包物品都可拖进 HotBar（产物 / 消耗道具 /
      // 放置型道具 / 装备 / 收藏品）。拖拽开始后背包自动关闭露出地图与快捷栏：
      //   · 松手在 HotBar → 放入该槽位；
      //   · 松手在地块 → 地块内容类放置、放置型道具进入既有指向模式，
      //     其余（产物 / 装备 / 收藏品）由 MapView 拒绝并提示，不消耗。
      const isPlacedItem = this._isPlacedItem(entry.itemId);
      slot.setAttribute('draggable', 'true');
      slot.addEventListener('dragstart', (e) => {
        // 放置型道具：进入既有「指向模式」——复用同一套可放置高亮 / 落点提示 / ESC 取消，
        // 不另做道具专属视觉；非法落点在建靶前就被拒绝（无法进入拖拽），不消耗道具。
        if (isPlacedItem) {
          const gs = this._getGS();
          const started = gs ? ItemTargeting.start(gs, entry.itemId) : { ok: false };
          if (!started?.ok) {
            e.preventDefault();
            window.__invDrag = false;
            return;
          }
        }
        if (e.dataTransfer) {
          e.dataTransfer.setData('text/plain', entry.itemId);
          e.dataTransfer.effectAllowed = 'move';
        }
        // 第 9 批：全局拖拽标记——拖背包格期间 MapView 不得触发拖拽平移
        window.__invDrag = true;
        // 背包自动关闭露出地图与 HotBar。
        // B-01：同步 hide() 会移除拖拽源节点 → 浏览器立即取消 drag（dragend 紧随 dragstart）。
        // 延迟到下一帧再隐藏，保证 drag 会话成立。
        setTimeout(() => this.hide(), 0);
      });
      slot.addEventListener('dragend', () => {
        window.__invDrag = false;
        // 未落到合法地块 = 取消：退出指向模式，移除高亮与落点提示
        if (isPlacedItem && ItemTargeting.isActive()
          && ItemTargeting.currentItem() === entry.itemId) {
          ItemTargeting.cancel('dragCancel');
        }
      });

      slot.addEventListener('click', (e) => {
        e.stopPropagation();
        this._activateAction('items', entry.itemId, entry.qty, entryTagKey, entryValue);
      });
    }
  }

  // ─────────────────────── 右上：详情卡（固定高度，没选中物品也占位） ───────────────────────
  _renderDetail() {
    this.detailEl.innerHTML = '';

    if (!this.selectedItemId) {
      createEl('div', {
        class: 'inv-detail-empty',
        parent: this.detailEl,
        text: '← 点击左侧 / 右下物品查看详情',
      });
      return;
    }

    const entry = this._findEntry(this.selectedFrom, this.selectedItemId, this.selectedTagKey, this.selectedValue);
    if (!entry) {
      this.selectedItemId = null;
      return this._renderDetail();
    }

    const ITEM = ITEMS[this.selectedItemId];
    const name = this._resolveName(this.selectedItemId);
    // value 查找：entry.value（郁金香动态 value）> ITEMS[].value（静态）> facilities value
    let value = entry.value;
    if (value === undefined || value === null || typeof value !== 'number') {
      value = ITEM?.value;
      if (typeof value !== 'number') {
        const fd = getFacilityDef(this.selectedItemId);
        if (fd && typeof fd.value === 'number') value = fd.value;
      }
    }
    const desc = ITEM?.description || '（暂无描述）';

    // ══ 详情左半：上半行（图标左 + 价值行整体居右） + 描述 ══
    const topRow = createEl('div', { class: 'inv-detail-toprow', parent: this.detailEl });

    // 左：大图标（iconEl 渲染）
    const emojiWrap = createEl('div', { class: 'inv-detail-emoji', parent: topRow });
    emojiWrap.appendChild(this._iconElFor(this.selectedItemId, '46px'));

    // 图标右侧紧贴：名字（上）+ 数量（下，图标 + 数字，不出现文字标签）
    const nameCol = createEl('div', { class: 'inv-detail-name-col', parent: topRow });
    createEl('div', { class: 'inv-detail-name', text: name, parent: nameCol });
    createEl('div', {
      class: 'inv-value-line',
      parent: nameCol,
      html: `<span class="inv-value-icon">📦</span><span class="inv-value-num">×${entry.qty}</span>`,
    });

    // 左区最右：单价 / 总价值（居右排布，图标 + 数字，不出现文字标签）
    const priceCol = createEl('div', { class: 'inv-detail-price-col', parent: topRow });
    createEl('div', {
      class: 'inv-value-line',
      parent: priceCol,
      html: `<span class="inv-value-icon">🪙</span><span class="inv-value-num">${typeof value === 'number' ? `×${value}` : '—'}</span>`,
    });
    createEl('div', {
      class: 'inv-value-line',
      parent: priceCol,
      html: `<span class="inv-value-icon">💰</span><span class="inv-value-num">${typeof value === 'number' ? `×${value * entry.qty}` : '—'}</span>`,
    });

    // 显性词条：统一徽章入口，不混入描述正文
    renderTraitBadges(this.detailEl, ITEM?.traits);
    // 该堆的展示词条（【湛蓝】【违禁品】）：随堆显示，不写进物品静态词条
    renderTraitBadges(this.detailEl, entry.tags, { marginTop: '4px' });

    // 描述（topRow 下方独立一行；pre-line 保留数据里的换行；其中【术语】行内可点开释义)
    // 田块：按特性来源上底色（原生原色 / 已购魔导书的稀有度色），图鉴口径不受进度影响
    if (ITEM?.tier2 === '田块') {
      renderContentRows(this.detailEl, fieldContentRows(this._getGS(), this.selectedItemId));
    } else if (ITEM?.tier1 === '地块内容') {
      renderContentRows(this.detailEl, rowsFromDescription(desc));
    } else {
      renderTermText(this.detailEl, desc, { tag: 'div', class: 'inv-detail-desc' });
    }
  }

  // ─────────────────────── 右中：行动区（固定存在，点物品才激活） ───────────────────────
  _renderActionZone() {
    this.actionEl.innerHTML = '';

    // §18.3 事件 / 剧情期间背包只允许查看：行动区（放入出货箱 / 取回 / 放置 / 使用药水）
    // 全部会改动游戏数据，这里直接不渲染，避免玩家在事件中改变存档数据。
    if (this.director?.storyUI?.visible) return;

    if (!this.selectedItemId) {
      createEl('div', {
        class: 'inv-action-empty',
        parent: this.actionEl,
        text: '（未选中物品）',
      });
      return;
    }

    const entry = this._findEntry(this.selectedFrom, this.selectedItemId, this.selectedTagKey, this.selectedValue);
    if (!entry) {
      this.selectedItemId = null;
      return this._renderActionZone();
    }

    const label = this.selectedFrom === 'items' ? '放入出货箱' : '取回背包';

    // ── §16.14：建造模式 + 从背包选中可放置物品（地块内容类）→「放置」按钮，替代 slider 链路 ──
    // 可放置判定对齐 BuildSystem.placeContent：facility_ / resource_ / skill_ / terrain_（地形走 placeTerrain 通道）
    const gs = this._getGS();
    if (gs?.buildMode === true && this.selectedFrom === 'items' && this._isPlaceable(this.selectedItemId)) {
      createEl('button', {
        class: 'action-btn',
        style: { display: 'block', width: '100%', marginTop: '12px', background: '#ffe099', color: '#5a4a3a', fontSize: '15px' },
        text: '🛠️ 放置到地图（点地块）',
        parent: this.actionEl,
        onclick: () => {
          if (!gs.uiState) gs.uiState = {};
          gs.uiState.pendingPlaceContentId = this.selectedItemId;
          EventBus.emit(GE.TOAST_SHOW, { text: '🖱️ 请点要放置的地块…', duration: 2500 });
          this.hide();
        },
      });
      return; // 跳过原版 slider 链路
    }

    // ── slider 行动区（探索模式 / 从出货箱选中 / 建造模式选中不可放置物品） ──
    // 当前数量显示（大数字，slider 实时联动）
    this.actionQtyLabel = createEl('div', {
      class: 'inv-action-qty',
      parent: this.actionEl,
      text: String(this.currentQty),
    });

    // Slider（range）：1 到 maxQty，实时绑定到 actionQtyLabel + 金色填充
    const slider = createEl('input', {
      attrs: { type: 'range', min: 1, max: this.maxQty, value: this.currentQty },
      class: 'inv-action-slider',
      parent: this.actionEl,
    });
    const pct = (v) => ((Number(v) - 1) / (this.maxQty - 1)) * 100;
    slider.style.setProperty('--slider-percent', pct(this.currentQty) + '%');
    slider.addEventListener('input', () => {
      const v = Number(slider.value);
      this.currentQty = v;
      if (this.actionQtyLabel) this.actionQtyLabel.textContent = String(v);
      slider.style.setProperty('--slider-percent', pct(v) + '%');
    });

    // 4 个数量调整按钮：min / -1 / +1 / max（调完同步 slider）
    const btnRow = createEl('div', { class: 'inv-action-btns', parent: this.actionEl });
    const mkBtn = (text, vFn) => createEl('button', {
      class: 'inv-step-btn', text, parent: btnRow,
      onclick: () => {
        const v = vFn();
        this._setQty(v);
        // 同步 slider + 金色填充
        slider.value = this.currentQty;
        slider.style.setProperty('--slider-percent', pct(this.currentQty) + '%');
      },
    });
    mkBtn('min', () => 1);
    mkBtn('-1', () => Math.max(1, this.currentQty - 1));
    mkBtn('+1', () => Math.min(this.maxQty, this.currentQty + 1));
    mkBtn('max', () => this.maxQty);

    // 操作按钮行
    const actionRow = createEl('div', { class: 'inv-action-confirm', parent: this.actionEl });
    createEl('button', {
      class: ['action-btn', 'cancel'],
      text: '❌ 取消',
      parent: actionRow,
      onclick: () => {
        this.selectedItemId = null;
        this.selectedTagKey = '';
        this.selectedValue = undefined;
        this.selectedFrom = null;
        this.currentQty = 1;
        this.maxQty = 1;
        this._reRender();
      },
    });
    createEl('button', {
      class: 'action-btn',
      text: `✅ ${label}`,
      parent: actionRow,
      onclick: () => {
        const gs = this._getGS();
        if (!gs) return;
        InventorySystem.moveItemBetween(
          gs,
          this.selectedFrom,
          this.selectedFrom === 'items' ? 'outbox' : 'items',
          this.selectedItemId,
          this.currentQty,
          this.selectedTagKey,
          this.selectedValue,
        );
        // 清空选中状态，让 UI 回到"未选中"
        this.selectedItemId = null;
        this.selectedTagKey = '';
        this.selectedValue = undefined;
        this.selectedFrom = null;
        this.currentQty = 1;
        this.maxQty = 1;
        this._reRender();
      },
    });

    // ── 功能选项（如初级肥料的选择地块）：位于右侧行动区，不再占用左区描述空间 ──
    const potion = POTIONS[this.selectedItemId];
    if (potion?.useEffect) {
      const needTarget = ItemTargeting.needsTarget(this.selectedItemId);
      const isPlaced = potion.useEffect.type.startsWith('placed_');
      const funcLabel = needTarget
        ? (isPlaced ? `📦 选择地块放置（${potion.name}）` : `🎯 选择地块使用（${potion.name}）`)
        : `✅ 使用 ${potion.name}`;
      const btn = createEl('button', {
        class: ['action-btn', 'inv-action-func'],
        style: {
          marginTop: '4px', width: '100%', fontSize: '12px',
          background: needTarget ? '#fff3d0' : '#e8ffe8',
          border: needTarget ? '2px solid #d9a441' : undefined,
        },
        text: funcLabel,
        parent: this.actionEl,
      });
      btn.onclick = () => {
        const gs = this._getGS();
        if (!gs) return;
        if (needTarget) {
          // 需要指定地块：先关背包，回到地图点选（ESC 可取消）
          this.hide();
          ItemTargeting.start(gs, this.selectedItemId);
          return;
        }
        const res = UseItemSystem.useItem(gs, this.selectedItemId, { tileIdx: gs.player.x });
        if (res.ok) this._reRender();
      };
    }
  }

  /** 行动区按钮点击：更新数量显示 */
  _setQty(v) {
    if (!Number.isFinite(v) || v < 1) v = 1;
    if (v > this.maxQty) v = this.maxQty;
    this.currentQty = v;
    // 只更新 label 文字，不重渲染整个面板（避免行动区交互闪烁）
    if (this.actionQtyLabel) this.actionQtyLabel.textContent = String(v);
  }

  /** 点物品激活行动区（只更新 selected 状态 + 重渲染详情/行动） */
  _activateAction(from, itemId, maxQty, tagKey = '', value = undefined) {
    this.selectedItemId = itemId;
    this.selectedTagKey = tagKey;
    this.selectedValue = value;
    this.selectedFrom = from;
    this.maxQty = maxQty;
    this.currentQty = 1; // 默认从 1 开始（每次选物品默认只搬 1 个，玩家再调整）
    this._reRender();
  }

  // ─────────────────────── 右下：出货箱 12 格（固定，空格也画） ───────────────────────
  _renderOutbox() {
    this.outboxGridEl.innerHTML = '';
    const gs = this._getGS();
    const outbox = gs?.inventory?.outbox || [];

    for (let i = 0; i < OUTBOX_SLOTS; i++) {
      const entry = outbox[i];
      const slot = createEl('div', {
        class: ['inv-outbox-slot', entry ? '' : 'empty'],
        parent: this.outboxGridEl,
      });
      if (entry) slot.style.background = rarityFill(ITEMS[entry.itemId]?.rarity);

      if (entry) {
        const iconWrap = createEl('div', { class: 'inv-big-emoji', parent: slot });
        iconWrap.appendChild(this._iconElFor(entry.itemId, '22px'));
        if (entry.qty > 1) createEl('div', { class: 'inv-big-qty', text: `×${entry.qty}`, parent: slot });
        if (Array.isArray(entry.tags) && entry.tags.length > 0) {
          createEl('div', {
            style: {
              position: 'absolute', left: '1px', top: '1px', right: '1px',
              fontSize: '9px', lineHeight: '1.1', color: '#2b6cff', fontWeight: '700',
              overflow: 'hidden', pointerEvents: 'none',
            },
            text: entry.tags.map(t => `【${t}】`).join(''),
            parent: slot,
          });
        }

        // M-10：优先显示条目实际价值（如郁金香每日随机价），回退物品库静态价值
        const ITEM = ITEMS[entry.itemId];
        const val = (typeof entry.value === 'number')
          ? entry.value
          : (ITEM && typeof ITEM.value === 'number' ? ITEM.value : null);
        if (val !== null) {
          createEl('div', {
            class: 'inv-outbox-value',
            text: `🪙${val}`,
            parent: slot,
          });
        }

        slot.addEventListener('click', (e) => {
          e.stopPropagation();
          this._activateAction('outbox', entry.itemId, entry.qty, InventorySystem.tagKeyOf(entry.tags), entry.value);
        });
      } else {
        createEl('div', {
          style: { fontSize: '16px', color: '#b0a090' },
          text: '—',
          parent: slot,
        });
      }
    }
  }

  // ─────────────────────── 工具 ───────────────────────
  _findEntry(from, itemId, tagKey = this.selectedTagKey || '', value = this.selectedValue) {
    const gs = this._getGS();
    if (!gs) return null;
    const list = from === 'outbox'
      ? (gs.inventory?.outbox || [])
      : (gs.inventory?.items || []);
    return list.find(e => e && e.itemId === itemId
      && InventorySystem.tagKeyOf(e.tags) === tagKey
      && (value === undefined ? e.value === undefined : e.value === value));
  }

  _getGS() {
    if (this.director?.getGS) return this.director.getGS();
    if (window.__gameDirector?.getGS) return window.__gameDirector.getGS();
    return null;
  }

  /** §16.14 可放置判定（对齐 BuildSystem.placeContent 的前缀校验） */
  _isPlaceable(itemId) {
    // 六类可放置对象：田块/设施/资源/技能/地形（前缀）+ 放置型道具（需要指定地块的使用效果）
    return /^(facility_|resource_|skill_|terrain_)/.test(itemId || '')
      || ItemTargeting.needsTarget(itemId);
  }

  /** 放置型消耗道具（陷阱 / 艾草熏香 / 初级肥料等）：与地块内容一样支持拖拽放置 */
  _isPlacedItem(itemId) {
    return ItemTargeting.needsTarget(itemId);
  }

  /** 物品图标（iconEl）：group 按物品库 tier1/tier2 归类，原 emoji 作回退 */
  _iconElFor(itemId, size) {
    const d = ITEMS[itemId];
    const group = (d?.tier2 === '田块' || d?.tier2 === '设施') ? 'facilities'
      : d?.tier2 === '资源' ? 'resources'
      : d?.tier1 === '地形' ? 'terrains'
      : 'items';
    return iconEl(group, itemId, { size, def: d || undefined, fallback: this._resolveEmoji(itemId) });
  }

  _resolveEmoji(itemId) {
    if (!itemId) return '❓';
    // 郁金香等带动态 value 的产物：直接查 ITEMS
    const d = ITEMS[itemId];
    if (d?.emoji) return d.emoji;
    // 设施（facility_*） / 资源（resource_*）
    const facilityEmoji = Assets.getEmoji('facilities', itemId);
    if (facilityEmoji !== '❓') return facilityEmoji;
    const resourceEmoji = Assets.getEmoji('resources', itemId);
    if (resourceEmoji !== '❓') return resourceEmoji;
    // 技能卡（skill_*）：从 SKILLS 数组查
    if (itemId.startsWith('skill_')) {
      const skill = SKILLS?.[itemId];
      if (skill?.emoji) return skill.emoji;
    }
    // items 兜底
    return Assets.getEmoji('items', itemId) || '❓';
  }

  _resolveName(itemId) {
    if (!itemId) return '未知';
    const d = ITEMS[itemId];
    if (d?.name) return d.name;
    // 优先从 facilities.js 读设施/资源名（单一数据源，避免硬编码漂移）
    const fd = getFacilityDef(itemId);
    if (fd?.name) return fd.name;
    return itemId;
  }
}

export default InventoryPanel;
