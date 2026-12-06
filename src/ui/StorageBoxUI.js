// src/ui/StorageBoxUI.js
// 储存箱窗口（覆盖层 UI）
//
// 口径（用户 2026-11-29 修正）：
//   · 每个储存类田块各自独立窗口，可同时存在多个；可拖拽、可重叠遮挡；
//     正在操作的窗口层级最高；拒绝鼠标穿透
//   · 3 行 × 10 列 = 30 格，每格最多 99（按物品叠放规则）
//   · 左键 = 取 1；右键 = 取该格一半（向上取整）；Ctrl+左键 = 取该格全部；
//     右侧「一键取走」在规则允许时可用；规则不允许时禁用并显示原因
//   · 草莓：未满时该物品不可取；满仓后只允许 Ctrl+左键整条取走或一键取走；
//     箱内其它物品不受草莓规则影响
//   · 每格左上角统一显示该物品当前单价（不是总价）
//   · 查看不设限：离开田块 / 被【压制】都不关闭窗口；顶部显示取走条件与当前不满足原因
//   · 开窗不暂停实时；换日 / 存档 / 进入剧情或事件一律关闭全部窗口
//   · 关闭储存窗不会联动关闭信息区（用户明确要求）

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { createEl, iconEl } from './dom.js';
import { ITEMS } from '../data/items.js';
import { getTile } from '../core/TileAccess.js';
import {
  STORAGE_SLOTS,
  STORAGE_SLOT_STACK,
  getEntries,
  canViewStorage,
  takeEntry,
  takeAll,
  takeModeOf,
  stackLimitOf,
  storageMetaOf,
  takeRuleTextOf,
  takeBlockReasonOf,
} from '../systems/StorageSystem.js';
import { getItemValue } from '../systems/ValueSystem.js';

function refKeyOf(ref) {
  if (typeof ref === 'number') return `o:${ref}`;
  if (ref && typeof ref === 'object') return `f:${ref.row},${ref.col}`;
  return `x:${String(ref)}`;
}

class StorageBoxManager {
  constructor() {
    this.windows = new Map();
    this.zTop = 1200;
    this.offsetSeed = 0;
    this._wired = false;
  }

  _wire() {
    if (this._wired) return;
    this._wired = true;
    const closeAll = () => this.closeAll();
    EventBus.on(GE.DAY_START, closeAll);
    EventBus.on(GE.SAVE_DONE, closeAll);
    EventBus.on(GE.LOAD_DONE, closeAll);
    EventBus.on(GE.STORY_SHOW, closeAll);
    EventBus.on(GE.STORY_START, closeAll);
    EventBus.on(GE.TURN_ADVANCE, () => this.refreshAll());
    EventBus.on(GE.TILE_UPDATED, ({ tileIdx } = {}) => {
      const key = refKeyOf(tileIdx);
      const w = this.windows.get(key);
      if (w && !w.refresh()) {
        w.destroy();
        this.windows.delete(key);
      }
    });
  }

  open(gs, ref) {
    this._wire();
    const key = refKeyOf(ref);
    const existing = this.windows.get(key);
    if (existing) {
      existing.focus();
      existing.refresh();
      return existing;
    }
    const tile = getTile(gs, ref);
    if (!tile || !storageMetaOf(tile.contentId)) return null;
    if (!canViewStorage(gs, ref)) return null;

    const win = new StorageBoxWindow(this, gs, ref, tile);
    this.windows.set(key, win);
    this.offsetSeed += 1;
    win.mount(this.offsetSeed);
    win.focus();
    return win;
  }

  close(ref) {
    const key = refKeyOf(ref);
    const w = this.windows.get(key);
    if (w) {
      w.destroy();
      this.windows.delete(key);
    }
    // 注意：关闭储存窗不关闭信息区（用户 2026-11-29 更正）
  }

  closeAll() {
    for (const w of [...this.windows.values()]) w.destroy();
    this.windows.clear();
  }

  refreshAll() {
    for (const w of [...this.windows.values()]) {
      if (!w.refresh()) {
        w.destroy();
        this.windows.delete(w.key);
      }
    }
  }

  nextZ() {
    this.zTop += 1;
    return this.zTop;
  }
}

class StorageBoxWindow {
  constructor(manager, gs, ref, tile) {
    this.mgr = manager;
    this.gs = gs;
    this.ref = ref;
    this.tile = tile;
    this.key = refKeyOf(ref);
    this.meta = storageMetaOf(tile.contentId);
    this.root = null;
    this.grid = null;
    this.takeAllBtn = null;
    this._drag = null;
  }

  mount(seed) {
    const offset = ((seed - 1) % 5) * 26;
    this.root = createEl('div', {
      class: 'storage-window',
      style: {
        position: 'fixed',
        left: `${150 + offset}px`,
        top: `${110 + offset}px`,
        width: '620px',
        background: '#faf6ec',
        border: '3px solid #3a3a3a',
        borderRadius: '12px',
        boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
        zIndex: String(this.mgr.nextZ()),
        fontFamily: '"LXGW WenKai TC", sans-serif',
        color: '#3a2e20',
        userSelect: 'none',
        overflow: 'hidden',
      },
      parent: document.body,
    });
    this.root.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      this.focus();
    });
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());

    // 标题栏（拖拽 + 关闭）
    const header = createEl('div', {
      style: {
        display: 'flex', alignItems: 'center', gap: '8px',
        height: '38px', boxSizing: 'border-box',
        padding: '0 12px', cursor: 'move',
        borderBottom: '2px solid #b8a888', background: '#efe4c8',
      },
      parent: this.root,
    });
    createEl('div', {
      style: {
        flex: '1', minWidth: '0', fontSize: '16px', fontWeight: '700',
        color: '#5a4a2a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      },
      text: `📦 ${this.meta?.title || '储存'} · 储存箱`,
      parent: header,
    });
    const closeBtn = createEl('div', {
      style: {
        width: '24px', height: '24px', lineHeight: '22px', textAlign: 'center',
        borderRadius: '50%', cursor: 'pointer', fontSize: '15px', color: '#a03030',
        border: '2px solid #b07070', background: '#fff0f0', boxSizing: 'border-box',
      },
      text: '✕',
      parent: header,
    });
    closeBtn.addEventListener('mousedown', (e) => e.stopPropagation());
    closeBtn.addEventListener('click', () => this.mgr.close(this.ref));

    header.addEventListener('mousedown', (e) => {
      if (e.target === closeBtn) return;
      const rect = this.root.getBoundingClientRect();
      this._drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
      const onMove = (ev) => {
        if (!this._drag) return;
        this.root.style.left = `${ev.clientX - this._drag.dx}px`;
        this.root.style.top = `${ev.clientY - this._drag.dy}px`;
      };
      const onUp = () => {
        this._drag = null;
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    // 取走条件条：让玩家一眼看懂“进入时 / 随时采摘 / 满仓 / 特性失效”
    this.ruleEl = createEl('div', {
      style: {
        padding: '4px 12px 6px',
        fontSize: '12px',
        lineHeight: '1.45',
        color: '#6a563a',
        background: '#f7efdc',
        borderBottom: '1px solid #d8c8a8',
        whiteSpace: 'pre-line',
      },
      parent: this.root,
    });

    // 内容区：左侧 30 格（固定 10×3）+ 右侧一键取走
    const body = createEl('div', {
      style: { display: 'flex', alignItems: 'stretch', gap: '10px', padding: '12px' },
      parent: this.root,
    });
    this.grid = createEl('div', {
      style: {
        display: 'grid',
        gridTemplateColumns: 'repeat(10, 40px)',
        gridTemplateRows: 'repeat(3, 40px)',
        gap: '4px',
        background: '#d8c8a8',
        padding: '4px',
        borderRadius: '6px',
        flex: '0 0 auto',
      },
      parent: body,
    });
    const right = createEl('div', {
      style: {
        flex: '1', minWidth: '0',
        display: 'flex', flexDirection: 'column',
      },
      parent: body,
    });
    this.takeAllBtn = createEl('button', {
      class: 'action-btn',
      style: {
        flex: '1', width: '100%', fontSize: '16px', lineHeight: '1.3',
        padding: '6px 4px', background: '#ffe8b0', cursor: 'pointer',
        whiteSpace: 'pre-line', boxSizing: 'border-box',
      },
      text: '一键\n取走',
      parent: right,
    });
    this.takeAllBtn.addEventListener('click', () => {
      takeAll(this.gs, this.ref);
      this.refresh();
    });

    this.refresh();
  }

  focus() {
    if (this.root) this.root.style.zIndex = String(this.mgr.nextZ());
  }

  destroy() {
    if (this.root && this.root.parentNode) this.root.parentNode.removeChild(this.root);
    this.root = null;
  }

  /** @returns {boolean} 窗口是否仍然有效（false 表示需要关闭） */
  refresh() {
    if (!this.root) return false;
    if (!canViewStorage(this.gs, this.ref)) return false;
    const gs = this.gs;
    const ref = this.ref;
    const entries = getEntries(gs, ref);
    const blockReason = takeBlockReasonOf(gs, ref);
    if (this.ruleEl) {
      this.ruleEl.textContent = blockReason
        ? `取走条件：${takeRuleTextOf(gs, ref)}\n当前：${blockReason}`
        : `取走条件：${takeRuleTextOf(gs, ref)}`;
    }
    if (this.takeAllBtn) {
      this.takeAllBtn.disabled = !!blockReason;
      this.takeAllBtn.style.opacity = blockReason ? '0.5' : '1';
      this.takeAllBtn.style.cursor = blockReason ? 'not-allowed' : 'pointer';
      this.takeAllBtn.title = blockReason || '按规则取走所有可取条目';
    }

    while (this.grid.firstChild) this.grid.removeChild(this.grid.firstChild);

    // 展开成「格」：每个条目按物品叠放上限占格，最多 30 格
    const slots = [];
    for (const e of entries) {
      let left = e.qty;
      const stackMax = Math.min(STORAGE_SLOT_STACK, stackLimitOf(e.itemId));
      while (left > 0 && slots.length < STORAGE_SLOTS) {
        const stack = Math.min(left, stackMax);
        slots.push({ ...e, qty: stack, entryQty: e.qty });
        left -= stack;
      }
    }
    while (slots.length < STORAGE_SLOTS) slots.push(null);

    for (let i = 0; i < STORAGE_SLOTS; i += 1) {
      const slotData = slots[i];
      const mode = slotData ? takeModeOf(gs, ref, slotData) : 'none';
      const slot = createEl('div', {
        style: {
          position: 'relative',
          width: '40px',
          height: '40px',
          background: slotData ? '#fffaf0' : '#e9dcc0',
          border: '1px solid #b8a888',
          borderRadius: '3px',
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: slotData && mode !== 'none' ? 'pointer' : 'default',
          opacity: slotData && mode === 'none' ? '0.5' : '1',
          overflow: 'hidden',
        },
        parent: this.grid,
      });
      if (!slotData) continue;

      const def = ITEMS[slotData.itemId] || {};
      try {
        slot.appendChild(iconEl('items', slotData.itemId, {
          def,
          fallback: def.emoji || '❓',
          size: '24px',
        }));
      } catch (err) {
        slot.textContent = def.emoji || '❓';
      }

      // 左上角：该物品当前单价（所有物品都显示，不是总价）
      const unitPrice = getItemValue(gs, slotData.itemId, {
        baseValue: slotData.value !== undefined && slotData.value !== null
          ? slotData.value
          : def.value,
      });
      createEl('div', {
        style: {
          position: 'absolute', left: '2px', top: '-1px', fontSize: '10px',
          lineHeight: '12px', color: '#a06010', fontWeight: '700',
          textShadow: '0 0 2px #fff', pointerEvents: 'none',
        },
        text: String(Math.round(unitPrice)),
        parent: slot,
      });
      // 右下角：数量
      createEl('div', {
        style: {
          position: 'absolute', right: '2px', bottom: '-1px', fontSize: '10px',
          lineHeight: '12px', color: '#3a2e20', fontWeight: '700',
          textShadow: '0 0 2px #fff', pointerEvents: 'none',
        },
        text: String(slotData.qty),
        parent: slot,
      });
      slot.title = `${def.name || slotData.itemId} ×${slotData.qty}（单价 ${Math.round(unitPrice)}）`;

      slot.addEventListener('mousedown', (e) => e.stopPropagation());
      slot.addEventListener('click', (e) => {
        if (mode === 'none') return;
        const ctrl = e.ctrlKey || e.metaKey;
        if (mode === 'allOnly') {
          if (!ctrl) return;
          takeEntry(gs, ref, slotData, slotData.entryQty);
        } else {
          takeEntry(gs, ref, slotData, ctrl ? slotData.qty : 1);
        }
        this.refresh();
      });
      slot.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (mode !== 'normal') return; // 草莓只允许整条取走
        takeEntry(gs, ref, slotData, Math.ceil(slotData.qty / 2));
        this.refresh();
      });
    }

    // 一键取走：始终可点击，不保证能取走；规则由 takeEntry 逐项判定
    if (this.takeAllBtn) {
      this.takeAllBtn.disabled = false;
      this.takeAllBtn.style.opacity = '1';
      this.takeAllBtn.style.cursor = 'pointer';
    }
    return true;
  }
}

export const StorageBoxUI = new StorageBoxManager();
export default StorageBoxUI;
