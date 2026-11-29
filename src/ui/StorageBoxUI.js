// src/ui/StorageBoxUI.js
// 储存箱窗口（覆盖层 UI）
//
// 设计口径（用户 2026-11-29）：
//   · 每个储存类田块各自独立窗口，可同时存在多个；可拖拽、可重叠遮挡；
//     正在操作的窗口层级最高；拒绝鼠标穿透，只有最上层窗口响应点击
//   · 3 行 × 10 列 = 30 格，每格最多 99（按物品叠放规则）
//   · 左键 = 取 1；右键 = 取一半（向上取整）；Ctrl+左键 = 取该格全部；
//     窗口右侧「一键取走」= 取走该箱全部
//   · 草莓等「满时取走」：未满时禁用鼠标取走与一键取走
//   · 被【压制】/离开「进入时」田块 → 立刻关闭对应窗口
//   · 开窗不暂停实时；换日 / 存档 / 进入剧情或事件一律关闭全部窗口
//   · 允许随时打开的储存箱，若未关窗就移动/祈福，则每回合刷新一次

import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { createEl, iconEl } from './dom.js';
import { ITEMS } from '../data/items.js';
import { getTile } from '../core/TileAccess.js';
import {
  STORAGE_SLOTS,
  STORAGE_SLOT_STACK,
  getEntries,
  capacityOf,
  totalStored,
  isStorageFull,
  canViewStorage,
  canTakeStorage,
  takeEntry,
  takeAll,
  stackLimitOf,
  storageMetaOf,
} from '../systems/StorageSystem.js';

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
    // 回合推进：刷新（随时可开的箱子按回合实时更新；离开「进入时」田块则关闭）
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
    this.summary = null;
    this.takeAllBtn = null;
    this._drag = null;
  }

  mount(seed) {
    const offset = ((seed - 1) % 5) * 28;
    this.root = createEl('div', {
      style: {
        position: 'fixed',
        left: `${140 + offset}px`,
        top: `${110 + offset}px`,
        width: '430px',
        background: 'rgba(250, 246, 236, 0.98)',
        border: '3px solid #3a3a3a',
        borderRadius: '12px',
        boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
        zIndex: String(this.mgr.nextZ()),
        fontFamily: '"LXGW WenKai TC", sans-serif',
        color: '#3a2e20',
        userSelect: 'none',
      },
      parent: document.body,
    });
    // 拒绝鼠标穿透：整个窗口吞掉指针事件
    this.root.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      this.focus();
    });
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());

    // 标题栏（拖拽 + 关闭）
    const header = createEl('div', {
      style: {
        display: 'flex', alignItems: 'center', gap: '8px',
        padding: '8px 10px', cursor: 'move', borderBottom: '2px solid #b8a888',
        background: '#efe4c8', borderRadius: '9px 9px 0 0',
      },
      parent: this.root,
    });
    createEl('div', {
      style: { flex: '1', fontSize: '15px', fontWeight: '700', color: '#5a4a2a' },
      text: `📦 ${this.meta?.title || '储存'} · 储存箱`,
      parent: header,
    });
    const closeBtn = createEl('div', {
      style: {
        width: '24px', height: '24px', lineHeight: '22px', textAlign: 'center',
        borderRadius: '50%', cursor: 'pointer', fontSize: '15px', color: '#a03030',
        border: '2px solid #b07070', background: '#fff0f0',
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

    // 内容区：左侧 30 格 + 右侧操作列
    const body = createEl('div', {
      style: { display: 'flex', gap: '10px', padding: '10px' },
      parent: this.root,
    });
    const left = createEl('div', { style: { flex: '1', minWidth: '0' }, parent: body });
    this.summary = createEl('div', {
      style: { fontSize: '12px', color: '#6a5a3a', marginBottom: '6px' },
      text: '',
      parent: left,
    });
    this.grid = createEl('div', {
      style: {
        display: 'grid',
        gridTemplateColumns: `repeat(10, 1fr)`,
        gridTemplateRows: `repeat(3, 1fr)`,
        gap: '3px',
        background: '#d8c8a8',
        padding: '4px',
        borderRadius: '6px',
      },
      parent: left,
    });
    const right = createEl('div', {
      style: { width: '76px', display: 'flex', flexDirection: 'column', gap: '6px' },
      parent: body,
    });
    this.takeAllBtn = createEl('button', {
      class: 'action-btn',
      style: { width: '100%', fontSize: '12px', padding: '10px 4px', background: '#ffe8b0' },
      text: '一键\n取走',
      parent: right,
    });
    this.takeAllBtn.addEventListener('click', () => {
      takeAll(this.gs, this.ref);
      this.refresh();
    });
    createEl('div', {
      style: { fontSize: '10px', color: '#8a7a5a', lineHeight: '1.4' },
      text: '左键 1\n右键 一半\nCtrl+左键 全部',
      parent: right,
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
    const cap = capacityOf(gs, ref);
    const total = totalStored(gs, ref);
    const full = isStorageFull(gs, ref);
    const canTake = canTakeStorage(gs, ref);
    const fullRule = this.meta?.takeRule === 'full';

    this.summary.textContent = fullRule
      ? `已储存 ${total} / ${cap}（满仓后可取走${full ? ' · 已满' : ''}）`
      : `已储存 ${total} / ${cap} · 理论 ${STORAGE_SLOTS * STORAGE_SLOT_STACK}`;

    while (this.grid.firstChild) this.grid.removeChild(this.grid.firstChild);

    // 展开成「格」：每个条目占 ceil(qty/99) 格（同物品可跨格），上限 30 格
    const slots = [];
    for (const e of entries) {
      let left = e.qty;
      const stackMax = Math.min(STORAGE_SLOT_STACK, stackLimitOf(e.itemId));
      while (left > 0 && slots.length < STORAGE_SLOTS) {
        const stack = Math.min(left, stackMax);
        slots.push({ ...e, qty: stack });
        left -= stack;
      }
    }
    while (slots.length < STORAGE_SLOTS) slots.push(null);

    for (let i = 0; i < STORAGE_SLOTS; i += 1) {
      const slotData = slots[i];
      const slot = createEl('div', {
        style: {
          position: 'relative',
          width: '34px',
          height: '34px',
          background: slotData ? '#fffaf0' : 'rgba(255,255,255,0.35)',
          border: '1px solid #b8a888',
          borderRadius: '3px',
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: slotData && canTake ? 'pointer' : 'default',
          opacity: slotData && !canTake ? '0.55' : '1',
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
          size: '20px',
        }));
      } catch (err) {
        slot.textContent = def.emoji || '❓';
      }
      if (slotData.value !== undefined && slotData.value !== null) {
        createEl('div', {
          style: {
            position: 'absolute', left: '1px', top: '0', fontSize: '9px',
            color: '#a06010', fontWeight: '700', textShadow: '0 0 2px #fff',
          },
          text: String(slotData.value),
          parent: slot,
        });
      }
      createEl('div', {
        style: {
          position: 'absolute', right: '1px', bottom: '0', fontSize: '9px',
          color: '#3a2e20', fontWeight: '700', textShadow: '0 0 2px #fff',
        },
        text: String(slotData.qty),
        parent: slot,
      });
      slot.title = `${def.name || slotData.itemId} ×${slotData.qty}`;

      slot.addEventListener('mousedown', (e) => e.stopPropagation());
      slot.addEventListener('click', (e) => {
        if (!canTake) return;
        const qty = (e.ctrlKey || e.metaKey) ? slotData.qty : 1;
        takeEntry(gs, ref, slotData, qty);
        this.refresh();
      });
      slot.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!canTake) return;
        takeEntry(gs, ref, slotData, Math.ceil(slotData.qty / 2));
        this.refresh();
      });
    }

    if (this.takeAllBtn) {
      const disabled = !canTake || total <= 0;
      this.takeAllBtn.disabled = disabled;
      this.takeAllBtn.style.opacity = disabled ? '0.45' : '1';
      this.takeAllBtn.style.cursor = disabled ? 'not-allowed' : 'pointer';
    }
    return true;
  }
}

export const StorageBoxUI = new StorageBoxManager();
export default StorageBoxUI;
