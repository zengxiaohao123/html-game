// src/systems/ProjectileSystem.js
// 本批新增投射物：豌豆（直线、栅栏反弹）、卷心菜（追踪抛物线）、玉米加农炮爆炸。
// 投射物是实时实体，不入日初基线；来源统一记录为发射它的地块（sourceRef）。
import { EventBus } from '../core/EventBus.js';
import { GE } from '../core/GameEvents.js';
import { devLog } from '../core/Logger.js';
import { fenceRect, tileCenter } from '../core/Geometry.js';
import { getTile, neighborRefs8 } from '../core/TileAccess.js';
import { FACTION, factionOf, isHostileTo } from '../data/factions.js';
import { CombatSystem } from './CombatSystem.js';
import { PendingDeathQueue } from './PendingDeathQueue.js';
import { hasBook, grantGold } from './GrimoireUtil.js';

export const MAX_PROJECTILES = 300;

export const PROJECTILE_DEFS = {
  pea: { radius: 0.16, speed: 4.0, life: 5, damage: 10, element: 'grass' },
  fire_pea: { radius: 0.16, speed: 4.0, life: 5, damage: 10, element: 'fire', variant: 'fire' },
  ice_pea: { radius: 0.16, speed: 4.0, life: 5, damage: 10, element: 'ice', variant: 'ice' },
  thunder_pea: { radius: 0.16, speed: 4.0, life: 5, damage: 10, element: 'thunder', variant: 'thunder', pierce: true },
  giant_pea: { radius: 0.32, speed: 2.0, life: 6, damage: 60, element: 'grass', variant: 'giant' },
  cabbage: { radius: 0.22, speed: 3.5, life: 9, damage: 20, element: 'grass', homing: true },
};

const isEnemy = (c) => !!c && isHostileTo(FACTION.PARTY, factionOf(c));

export function ensureProjectiles(gs) {
  if (!Array.isArray(gs.projectiles)) gs.projectiles = [];
  if (typeof gs.projectilesNextId !== 'number') gs.projectilesNextId = 1;
}

function trimSafe(gs) {
  while (gs.projectiles.length > MAX_PROJECTILES) gs.projectiles.shift();
}

/** 取一个栅栏内合法出生点（靠来源田块一侧），并让方向朝向栅栏内部 */
function spawnInsideFence(gs, sourceRef, radius) {
  const rect = fenceRect(gs);
  const center = tileCenter(gs, sourceRef) || { x: (rect.x0 + rect.x1) / 2, y: (rect.y0 + rect.y1) / 2 };
  const x = Math.min(rect.x1 - radius - 0.001, Math.max(rect.x0 + radius + 0.001, center.x));
  const y = Math.min(rect.y1 - radius - 0.001, Math.max(rect.y0 + radius + 0.001, center.y));
  const fx = (rect.x0 + rect.x1) / 2;
  const fy = (rect.y0 + rect.y1) / 2;
  const base = Math.atan2(fy - y, fx - x);
  const angle = base + (Math.random() * 2 - 1) * (Math.PI * 0.42);
  return { x, y, angle };
}

function makeProjectile(gs, type, sourceRef, extra = {}) {
  ensureProjectiles(gs);
  const def = PROJECTILE_DEFS[type];
  if (!def) return null;
  const p = {
    id: `proj_${gs.projectilesNextId++}`,
    type,
    ...def,
    sourceRef,
    sourceKind: 'field',
    ownerFaction: FACTION.PARTY,
    age: 0,
    hitIds: [],
    ...extra,
  };
  gs.projectiles.push(p);
  trimSafe(gs);
  return p;
}

/** 豌豆齐射：count 个同种投射物 */
export function spawnPea(gs, sourceRef, count = 1, variant = 'pea') {
  const typeMap = { pea: 'pea', fire: 'fire_pea', ice: 'ice_pea', thunder: 'thunder_pea', giant: 'giant_pea' };
  const type = typeMap[variant] || 'pea';
  const made = [];
  const target = nearestEnemy(gs, sourceRef);
  for (let i = 0; i < Math.max(0, count); i++) {
    const def = PROJECTILE_DEFS[type];
    const sp = spawnInsideFence(gs, sourceRef, def.radius);
    // 有敌人时瞄准最近敌人；没有目标才沿用原来的朝栅栏中心随机方向。
    // 多发射击给一点点横向散布，避免完全重叠。
    const baseAngle = target?.pos
      ? Math.atan2(target.pos.y - sp.y, target.pos.x - sp.x)
      : sp.angle;
    const angle = baseAngle + (i - (count - 1) / 2) * 0.04;
    const vx = Math.cos(angle) * def.speed;
    const vy = Math.sin(angle) * def.speed;
    made.push(makeProjectile(gs, type, sourceRef, { x: sp.x, y: sp.y, vx, vy, angle }));
  }
  if (made.length) devLog.info('[Projectile] pea volley', type, made.length, 'from', sourceRef);
  return made;
}

/** 最近的敌对生物（按到来源地块中心距离） */
export function nearestEnemy(gs, sourceRef) {
  const center = tileCenter(gs, sourceRef);
  if (!center) return null;
  let best = null;
  let bestD = Infinity;
  for (const c of (gs.creatures || [])) {
    if (!c || c.hp <= 0 || c.dead || c.housed || !c.pos || !isEnemy(c)) continue;
    const d = Math.hypot(c.pos.x - center.x, c.pos.y - center.y);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

/** 卷心菜投掷：追踪目标；目标死亡后飞向死亡位置 */
export function spawnCabbage(gs, sourceRef, target) {
  const center = tileCenter(gs, sourceRef);
  if (!center || !target) return null;
  const tx = target.pos?.x ?? center.x;
  const ty = target.pos?.y ?? center.y;
  const startDist = Math.max(0.001, Math.hypot(tx - center.x, ty - center.y));
  const p = makeProjectile(gs, 'cabbage', sourceRef, {
    x: center.x, y: center.y,
    targetId: target.id ?? null,
    tx, ty,
    startDist,
    traveled: 0,
    arc: 0,
  });
  return p;
}

function bounceFence(gs, p) {
  const rect = fenceRect(gs);
  const r = p.radius;
  if (p.x - r < rect.x0) { p.x = rect.x0 + r; p.vx = Math.abs(p.vx); }
  if (p.x + r > rect.x1) { p.x = rect.x1 - r; p.vx = -Math.abs(p.vx); }
  if (p.y - r < rect.y0) { p.y = rect.y0 + r; p.vy = Math.abs(p.vy); }
  if (p.y + r > rect.y1) { p.y = rect.y1 - r; p.vy = -Math.abs(p.vy); }
}

function hitPea(gs, p, target, deaths) {
  const src = p.sourceRef;
  const res = CombatSystem.applyElementalDamageToCreature(gs, target, p.damage, p.element, {
    source: 'pea_projectile',
    sourceRef: src,
  });
  if (p.variant === 'fire') {
    CombatSystem.applyBuff({ buffId: 'burn', target, duration: 3, params: { layers: 3 } });
  } else if (p.variant === 'ice') {
    CombatSystem.applyCold(target, gs, 2);
  }
  if (target.hp <= 0) deaths.markDead(target);
  EventBus.emit(GE.TOAST_SHOW, {
    text: `🫛 豌豆命中 ${target.name || target.kind || '敌人'}，造成 ${res?.hpDamage ?? 0} 点伤害`,
    duration: 1200,
  });
}

/** 【逐层剥开】：每次命中叠 1 层，各层独立叠加但上限固定；刷新 2 天 */
export function applyPeelStacks(gs, target) {
  const existing = (target?.activeBuffs || []).find((b) => b.id === 'peel_layers');
  const stacks = Math.max(0, Number(existing?.params?.stacks) || 0) + 1;
  const grass = Math.min(30, stacks * 6);
  const other = Math.min(10, stacks * 2);
  const resistanceMods = [{ element: 'grass', add: -grass }];
  for (const el of ['physical', 'fire', 'water', 'thunder', 'ice', 'wind', 'rock']) {
    resistanceMods.push({ element: el, add: -other });
  }
  CombatSystem.applyBuff({
    buffId: 'peel_layers',
    target,
    days: 2,
    params: { stacks, resistanceMods },
  });
}

function hitCabbage(gs, p, target, deaths) {
  if (!target || target.hp <= 0) return;
  const res = CombatSystem.applyElementalDamageToCreature(gs, target, p.damage, 'grass', {
    source: 'cabbage_projectile',
    sourceRef: p.sourceRef,
  });
  if (hasBook(gs, 'grimoire_peel_layers')) applyPeelStacks(gs, target);
  if (hasBook(gs, 'grimoire_lucky_cabbage')) {
    if (Math.random() < 0.10) grantGold(gs, 1);
    // 目标已被击杀则不再递归生成（避免飞向尸体）
    if (target.hp > 0 && Math.random() < 0.45) spawnCabbage(gs, p.sourceRef, target);
  }
  if (target.hp <= 0) deaths.markDead(target);
  EventBus.emit(GE.TOAST_SHOW, {
    text: `🥬 卷心菜命中 ${target.name || target.kind || '敌人'}，造成 ${res?.hpDamage ?? 0} 点伤害`,
    duration: 1200,
  });
}

/** 实时步进（由 RealtimeClock.onStep 调用） */
export function stepProjectiles(gs, dt = 0.2) {
  if (!Array.isArray(gs?.projectiles) || gs.projectiles.length === 0) return 0;
  if (!(dt > 0)) return 0;
  const deaths = new PendingDeathQueue(gs);
  let removed = 0;
  const creatures = (gs.creatures || []).filter((c) => c && !c.housed && c.pos && (c.hp > 0 || c.dead));

  for (const p of [...gs.projectiles]) {
    const life = Number(p.life) || 5;
    p.age = (p.age || 0) + dt;
    if (p.age >= life) {
      gs.projectiles = gs.projectiles.filter((x) => x.id !== p.id);
      removed += 1;
      continue;
    }

    if (p.homing) {
      const target = p.targetId != null ? creatures.find((c) => c.id === p.targetId && c.hp > 0) : null;
      if (target?.pos) { p.tx = target.pos.x; p.ty = target.pos.y; }
      const dx = p.tx - p.x;
      const dy = p.ty - p.y;
      const d = Math.hypot(dx, dy);
      p.angle = Math.atan2(dy, dx);
      const stepLen = p.speed * dt;
      p.traveled = (p.traveled || 0) + Math.min(stepLen, d);
      p.arc = Math.min(1, p.traveled / Math.max(0.5, p.startDist || 1));
      if (d <= (p.radius || 0.22) + 0.08) {
        if (target && target.hp > 0) hitCabbage(gs, p, target, deaths);
        gs.projectiles = gs.projectiles.filter((x) => x.id !== p.id);
        removed += 1;
        continue;
      }
      p.x += (dx / d) * stepLen;
      p.y += (dy / d) * stepLen;
      continue;
    }

    // 直线投射物
    p.x += (p.vx || 0) * dt;
    p.y += (p.vy || 0) * dt;
    bounceFence(gs, p);
    p.angle = Math.atan2(p.vy || 0, p.vx || 0);

    let consumed = false;
    for (const c of creatures) {
      if (!c || c.hp <= 0 || c.dead || c.housed || !c.pos) continue;
      // 豌豆只命中敌人：不能误伤友方生物
      if (!isEnemy(c)) continue;
      if (p.hitIds?.includes(c.id)) continue;
      const rr = (p.radius || 0.16) + (c.radius || 0.25);
      if (Math.hypot(c.pos.x - p.x, c.pos.y - p.y) > rr) continue;
      p.hitIds = p.hitIds || [];
      p.hitIds.push(c.id);
      hitPea(gs, p, c, deaths);
      if (!p.pierce) { consumed = true; break; }
    }
    if (consumed) {
      gs.projectiles = gs.projectiles.filter((x) => x.id !== p.id);
      removed += 1;
    }
  }
  deaths.flush();
  return removed;
}

/** 范围爆炸（玉米加农炮等）：只伤害敌人 */
export function explodeAt(gs, opts = {}) {
  const { x = 0, y = 0, radius = 0.75, damage = 60, element = 'fire', source = 'explosion', sourceRef = null } = opts;
  const enemies = (gs.creatures || []).filter((c) => c && c.hp > 0 && !c.dead && !c.housed && c.pos && isEnemy(c));
  const affected = enemies.filter((c) => Math.hypot(c.pos.x - x, c.pos.y - y) <= radius + (c.radius || 0.25));
  const deaths = new PendingDeathQueue(gs);
  let maxApplied = 0;
  for (const c of affected) {
    const res = CombatSystem.applyElementalDamageToCreature(gs, c, damage, element, { source, sourceRef });
    if (!res?.immune && res?.hpDamage > maxApplied) maxApplied = res.hpDamage;
    if (c.hp <= 0) deaths.markDead(c);
  }
  deaths.flush();
  EventBus.emit(GE.TOAST_SHOW, {
    text: affected.length ? `💥 轰炸命中 ${affected.length} 个敌人（最高 ${maxApplied} 点伤害）` : '💥 轰炸落空了',
    duration: 1800,
  });
  return { hit: affected.map((c) => c.id), maxApplied };
}

export const ProjectileSystem = {
  MAX_PROJECTILES,
  PROJECTILE_DEFS,
  ensureProjectiles,
  spawnPea,
  spawnCabbage,
  nearestEnemy,
  stepProjectiles,
  explodeAt,
};
export default ProjectileSystem;
