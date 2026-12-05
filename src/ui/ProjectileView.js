// src/ui/ProjectileView.js
// 投射物渲染：豌豆（直线）/ 卷心菜（抛物线）。
import { createEl } from './dom.js';

const EMOJI = {
  pea: '🫛',
  fire_pea: '🔥',
  ice_pea: '❄️',
  thunder_pea: '⚡',
  giant_pea: '🟢',
  cabbage: '🥬',
};

export class ProjectileView {
  constructor(layer) {
    this.layer = layer;
    this.nodes = new Map();
  }

  paint(gs, tileSize) {
    const list = Array.isArray(gs?.projectiles) ? gs.projectiles : [];
    const alive = new Set();

    for (const p of list) {
      if (!p || !p.id) continue;
      alive.add(p.id);
      let node = this.nodes.get(p.id);
      if (!node) {
        const root = createEl('div', {
          style: {
            position: 'absolute',
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          },
          parent: this.layer,
        });
        const inner = createEl('div', {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            lineHeight: '1',
          },
          parent: root,
        });
        node = { root, inner, type: '' };
        this.nodes.set(p.id, node);
      }

      const d = Math.max(10, (p.radius || 0.16) * 2.4 * tileSize);
      const arc = p.homing ? Math.sin(Math.min(1, Math.max(0, p.arc || 0)) * Math.PI) * 0.55 : 0;
      node.root.style.width = `${d}px`;
      node.root.style.height = `${d}px`;
      node.root.style.left = `${(p.x || 0) * tileSize - d / 2}px`;
      node.root.style.top = `${((p.y || 0) - arc) * tileSize - d / 2}px`;
      node.root.style.opacity = p.homing ? String(1 - 0.25 * (p.arc || 0)) : '1';

      if (node.type !== p.type) {
        node.type = p.type;
        node.inner.textContent = EMOJI[p.type] || '•';
        node.inner.style.fontSize = `${Math.round(d * 0.95)}px`;
      }
    }

    for (const [id, node] of this.nodes) {
      if (alive.has(id)) continue;
      node.root.remove();
      this.nodes.delete(id);
    }
  }

  destroy() {
    for (const node of this.nodes.values()) node.root.remove();
    this.nodes.clear();
  }
}

export default ProjectileView;
