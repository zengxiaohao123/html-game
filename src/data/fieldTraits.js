// src/data/fieldTraits.js
// 地块内容「特性行」的展示口径（用户 2026-11-22 裁定）：
//   · 地块原生特性 —— 原色（稀有度 1）
//   · 魔导书新增 / 修改的特性 —— 该书稀有度色；多本作用于同一特性时描述合并、底色取最高
//   · 其他地块给予的临时特性 —— 给予者稀有度色（向日葵 R3 → 蓝）
//   · 被封禁（【压制】）的特性 —— 整条红底 + 红色删除线（图鉴永不显示红）
//   · 地块描述全部按特性行渲染（含啤酒花浇水、蘑菇水面失效等条件型说明），不再另设白名单
//
// 物品库只存人类可读描述；「哪一行来自哪本魔导书 / 哪个地块」全部集中在本注册表，
// 不往物品库新增结构化列。

import { ITEMS } from './items.js';
import { countItem } from '../systems/InventorySystem.js';
import { FieldEffects } from '../systems/FieldEffects.js';
import { hasAdjacentWater } from '../systems/ProduceSystem.js';
import { getTile, refXY } from '../core/TileAccess.js';
import { normalizeTerrain } from './terrains.js';
import { FieldLinks } from '../systems/FieldLinks.js';
import { cornTraitsFailed } from '../systems/CornGrimoires.js';

/** 蘑菇水面规则行：该行说明「其余特性失效」，自身不参与封禁划除 */
const WATER_RULE_RE = /所在地块地形为水面时/;

/**
 * 条件型激活特性：特性本身始终发放，只是「条件满足才生效」。
 * 展示口径：在特性文本末尾追加（已激活）/（未激活）后缀，不另起一行播报。
 * 明确排除：
 *   · 先判断条件再决定是否发放的特性（如【黄金浪】——条件不成立就是没有这条特性）
 *   · 条件满足后反而被禁用的情况（如蘑菇田块处于水面——走封禁红底删除线）
 */
const TRAIT_ACTIVATION = {
  facility_hops: [{
    match: '激活特性',
    isActive: (gs, ref) => hasAdjacentWater(gs, ref),
  }],
  facility_blue_star_fruit: [{
    match: '散发小范围【蓝息】',
    isActive: (gs, ref) => (Number(getTile(gs, ref)?.contentState?.blueStored) || 0) > 0,
  }],
};

/** 稀有度底色（1 原色 / 2 绿 / 3 蓝 / 4 紫 / 5 金；0 与 99 用原色） */
export const TRAIT_FILL = {
  1: '#f5ecd8',
  2: '#d9efd6',
  3: '#d6e6f7',
  4: '#e8d9f5',
  5: '#f7e6b0',
};
export const SUPPRESSED_FILL = '#f7d6d6';
export const SUPPRESSED_TEXT = '#c0392b';

/** 稀有度 → 底色；无效 / 特殊值（0、99）一律原色 */
export function rarityFill(rarity) {
  const n = Number(rarity);
  if (!Number.isFinite(n) || n < 1 || n > 5) return TRAIT_FILL[1];
  return TRAIT_FILL[n] || TRAIT_FILL[1];
}

/** 不上色、不参与封禁的原生说明行（非特性）：当前没有，保留空集以备后续明确豁免 */
const NOTE_LINES = new Set();

const stripBullet = (line) => String(line || '').replace(/^\s*•\s*/, '').trim();

/** 该行是否属于「特性」：除显式豁免外，一律按特性渲染（统一米色底） */
export function isTraitLine(line) {
  const text = stripBullet(line);
  if (!text) return false;
  return !NOTE_LINES.has(text);
}
/**
 * 地块特性来源注册表
 *   mods:   魔导书对该田块特性的操作
 *           op='add'     → 追加一条新特性（底色 = 该书稀有度）
 *           op='replace' → 修改已有特性（match 命中原文行；多本同时命中则描述合并、底色取最高）
 *   shared: 仓廪实共享（稻 / 麦互为视同）—— 满足 via 与原书都持有时追加，底色 = via 的稀有度
 */
const ownsBook = (gs, id) => !!gs && countItem(gs, id) >= 1;

/** 杨桃：该格所在行或列是否已有 >=3 个杨桃田块 */
function starRowEligible(gs, ref) {
  if (!gs || ref === null || ref === undefined) return false;
  const p = refXY(gs, ref);
  if (!p) return false;
  let row = 0;
  let col = 0;
  for (const t of [...(gs.map?.outerTiles || []), ...(gs.map?.fence || [])]) {
    if (t?.contentId !== 'facility_starfruit') continue;
    const q = refXY(gs, gs.map.fence?.includes(t) ? { kind: 'fence', fenceIndex: gs.map.fence.indexOf(t) } : t.idx);
    if (!q) continue;
    if (Math.floor(q.y) === Math.floor(p.y)) row += 1;
    if (Math.floor(q.x) === Math.floor(p.x)) col += 1;
  }
  return row >= 3 || col >= 3;
}

export const FIELD_TRAIT_PROVENANCE = {
  facility_wheat: {
    mods: [
      { grimoire: 'grimoire_grain_full', op: 'add', line: '【每一日结束时】获得小麦 ×1' },
      {
        grimoire: 'grimoire_golden_wave',
        op: 'add',
        line: '【经过时】获得小麦 ×1',
        // 条件属于「发放判定」，不属于特性描述：只有该格真正处于
        // 「≥3 个小麦田块相连」的簇内（仓廪实时水稻同样计入）才显示这条特性
        condition: (gs, ref) => ref != null && FieldEffects.hasGoldenWaveTrait(gs, ref),
      },
    ],
  },

  facility_rice: {
    shared: [
      {
        via: 'grimoire_granary_full',
        grimoire: 'grimoire_grain_full',
        line: '【每一日结束时】获得小麦 ×1',
      },
      {
        via: 'grimoire_granary_full',
        grimoire: 'grimoire_golden_wave',
        line: '【经过时】获得小麦 ×1',
        condition: (gs, ref) => ref != null && FieldEffects.hasGoldenWaveTrait(gs, ref),
      },
    ],
  },

  facility_potato: {
    mods: [
      {
        grimoire: 'grimoire_potato_hardship',
        op: 'replace',
        match: '【进入时】',
        line: '【进入时】可以取走所有土豆田块储存的土豆',
      },
      {
        grimoire: 'grimoire_potato_mine',
        op: 'add',
        line: '【每一日开始时】在栅栏内埋下 1 个【土豆地雷】（场上至多 5 个）：5 回合后探出，敌人碰撞时爆炸造成小范围火元素伤害，伤害量为本田块当前储存的土豆数量，并使敌人【晕眩】1 回合',
      },
    ],
  },

  facility_tulip: {
    mods: [
      // 泡沫与「简单！」修改同一条波动特性：数值 vs 节点。
      // 两书同持时合并为一条（节点=每回合、区间=-9~+18），由下面「简单！」那条统一产出。
      {
        grimoire: 'grimoire_bubble',
        op: 'replace',
        match: '【每一日开始时】',
        line: (gs) => (ownsBook(gs, 'grimoire_tulip_simple') ? null : '【每一日开始时】价值随机 -9~+18'),
      },
      // 简单！把日初节点换成回合节点；祝福文案以物品库原文为准，不在代码里另拼
      {
        grimoire: 'grimoire_tulip_simple',
        op: 'replace',
        match: '【每一日开始时】',
        line: (gs) => (ownsBook(gs, 'grimoire_bubble')
          ? '【每回合开始时】价值随机 -9~+18'
          : '【每回合开始时】价值随机 -4~+9'),
      },
      // 泡沫后三段合为一条常态特性；被【压制】时随该特性一起失效
      {
        grimoire: 'grimoire_bubble',
        op: 'add',
        line: '价值可以为负：为负时采摘或拆除扣除对应价值的金币；|价值| > 50 时采摘或拆除价值 ×1.5；价值 < -100 时强制拆除',
      },
      {
        grimoire: 'grimoire_tulip_simple',
        op: 'add',
        line: '可在郁金香田块上叠放新的郁金香：当前价值 += 初始价值（3；有经济上行时为 9，每次叠放都加），此后波动结果 ×(1 + 叠放层数)',
      },
    ],
  },

  // ── 2026-12-05 新批次 ────────────────────────────────────────────────
  // 这里只登记「特性」（含特性修改/新增/移除）。
  // 魔导书直接效果（价值、上限、产出概率、功能选项、结界等）只写在魔导书上，
  // 不进信息区、也不随【压制】失效。
  facility_strawberry: {
    mods: [
      {
        grimoire: 'grimoire_twinstar', op: 'add',
        line: '【每一日开始时】储存草莓 ×2（恰好 2 块草莓田块相连时）',
        condition: (gs, ref) => !!gs && ref != null && FieldLinks.componentsOfSize(gs, 'facility_strawberry', 2)
          .some((c) => c.some((e) => String(e.ref) === String(ref))),
      },
    ],
  },

  facility_pea: {
    mods: [
      {
        grimoire: 'grimoire_pea_shooter', op: 'replace', match: '【使用技能时】',
        line: '【使用技能时】储存豌豆 ×1，并沿直线发射一个豌豆，对碰撞到首名敌人造成 10 点草元素伤害（至多储存 10，每 2 回合限 1 次）',
      },
    ],
  },

  facility_corn: {
    mods: [
      { grimoire: 'grimoire_uninvited_guest', op: 'replace', match: '【受祝福时】获得随机 1 个生物', line: '【受祝福时】获得随机 1 个生物，它可能很危险！' },
    ],
  },

  facility_cabbage: {
    mods: [
      { grimoire: 'grimoire_swift_strike', op: 'add', line: '【每回合开始时】向最近的敌人投掷卷心菜（不消耗背包中的卷心菜）' },
    ],
  },

  facility_ghost_grass: {
    mods: [
      {
        grimoire: 'grimoire_blessed_birth', op: 'replace', match: '【受祝福时】', eternal: true,
        line: '【受祝福时】储存的幽怜草价值 +16（同一日内多次受祝福有衰减），解除本地块以及角色的所有普通 debuff。本特性永远不会失效',
      },
      { grimoire: 'grimoire_rainbow_future', op: 'add', line: '2 格距离内的我方单位获得相当于 0.5% × 幽怜草当前价值的水、草、冰、风元素伤害加成（至多 60%）' },
    ],
  },

  facility_dandelion: {
    mods: [
      { grimoire: 'grimoire_drifting_wind', op: 'add', line: '【祈福时】自动采摘蒲公英' },
    ],
  },

  facility_mugwort: {
    mods: [
      { grimoire: 'grimoire_gentle_care', op: 'replace', match: '【角色回复生命值时】获得艾草*1', line: '【角色回复生命值时】获得艾草 ×1（每回合限 3 次）' },
      { grimoire: 'grimoire_endless_healing', op: 'add', line: '【角色回复生命值时】使随机 1 个技能的冷却时间 -1 回合（每回合限 1 次）' },
      { grimoire: 'grimoire_endless_healing', op: 'add', line: '【角色治疗时】使该角色的随机 1 个技能的冷却时间 -1 回合（每回合限 1 次）' },
    ],
  },

  facility_hops: {
    mods: [
      { grimoire: 'grimoire_watering', op: 'replace', match: '啤酒花需要浇水', line: '啤酒花需要浇水：当周围 8 格的地形有水面时，激活特性：【产出时】产量 +2' },
    ],
  },

  facility_pumpkin: {
    mods: [
      { grimoire: 'grimoire_steady_pumpkin', op: 'add', line: '【进入时】角色获得 6 点护盾（每块每回合限 1 次；护盾可叠加）' },
      { grimoire: 'grimoire_happy_pumpkin', op: 'add', line: '南瓜田块及其相邻的田块免疫 debuff' },
      { grimoire: 'grimoire_fool', op: 'add', line: '【放置时】有 5% 概率变为呆瓜田块。呆瓜的所需成长值为 300，价值是南瓜价值的 1000%' },
    ],
  },

  facility_fool: {
    mods: [
      { grimoire: 'grimoire_steady_pumpkin', op: 'add', line: '【进入时】角色获得 6 点护盾（每块每回合限 1 次；护盾可叠加）' },
      { grimoire: 'grimoire_happy_pumpkin', op: 'add', line: '南瓜田块及其相邻的田块免疫 debuff' },
    ],
  },

  facility_starfruit: {
    mods: [
      { grimoire: 'grimoire_star_heart', op: 'add', line: '【产出时】使随机 5 个地块触发随机一条【每一日开始时】【每一日结束时】【进入时】【受祝福时】类特性，每回合限 1 次' },
      {
        grimoire: 'grimoire_star_row', op: 'add',
        line: '【进入时】【受祝福时】消耗 8 金币，使本行和本列的所有田块成长值 +16',
        condition: (gs, ref) => starRowEligible(gs, ref),
      },
    ],
  },

  facility_mushroom: {
    mods: [
      { grimoire: 'grimoire_quick_adapt', op: 'add', line: '【放置时】储存蘑菇 ×2' },
      { grimoire: 'grimoire_tenacity', op: 'remove', match: '所在地块地形为水面时' },
    ],
  },

  facility_blackberry: {
    mods: [
      { grimoire: 'grimoire_dictator', op: 'add', line: '【产出时】产量 +3' },
      {
        grimoire: 'grimoire_judgment', op: 'replace', match: '【每一日开始时】',
        line: '【每一日开始时】获得黑胡桃 ×2。【压制】2 格距离内的地块（黑胡桃田块除外）',
      },
    ],
  },

  facility_sorrel: {
    mods: [
      {
        grimoire: 'grimoire_rebloom', op: 'replace', match: '【经过时】',
        line: '【经过时】本田块受到【压制】，持续 5 回合',
      },
    ],
  },
};

/**
 * 计算某田块「地块内容」应显示的行
 * @param {object|null} gs 游戏状态（图鉴模式 / 未提供时忽略玩家进度）
 * @param {string} fieldId 田块 id
 * @param {object} [opts]
 * @param {boolean} [opts.codex] 图鉴：只显示地块原始特性，与玩家进度无关，永不封禁变红
 * @param {boolean} [opts.suppressed] 该地块当前是否被【压制】
 * @param {Array<{text:string, rarity:number}>} [opts.extraTraits] 运行期临时特性（向日葵给予等）
 * @param {number|object|null} [opts.ref] 该田块在地图上的位置（外圈 idx / 栅栏 ref）；
 *        魔导书的条件型特性（如黄金浪）只有拿到真实位置时才可能显示
 * @returns {Array<{text:string, kind:'trait'|'note', rarity:number, suppressed:boolean, activation?:boolean}>}
 */
export function fieldContentRows(gs, fieldId, opts = {}) {
  const { codex = false, suppressed = false, extraTraits = [], ref = null } = opts;
  const def = ITEMS[fieldId];
  if (!def) return [];

  const owned = (id) => !!gs && countItem(gs, id) >= 1;
  // 条件属于「发放判定」：满足才发放这条特性；背包 / 图鉴等没有真实位置时不发放
  const granted = (entry) => !entry.condition || (!!gs && entry.condition(gs, ref));
  // 蘑菇田块所在地块地形为水面时，其余所有特性失效（规则本身保持原样，其余特性按封禁样式）
  const waterInvalid = !codex && !!gs && ref !== null && ref !== undefined
    && fieldId === 'facility_mushroom'
    && normalizeTerrain(getTile(gs, ref)?.terrain) === 'terrain_water'
    && !ownsBook(gs, 'grimoire_tenacity');
  const nativeLines = String(def.description || '').split('\n').map((l) => l.trim()).filter(Boolean);

  let rows = nativeLines.map((line) => ({
    text: line,
    kind: isTraitLine(line) ? 'trait' : 'note',
    rarity: 1,
    suppressed: false,
  }));

  if (!codex && gs) {
    const provenance = FIELD_TRAIT_PROVENANCE[fieldId] || {};

    // 0) 删除：魔导书移除某条原生特性
    for (const mod of provenance.mods || []) {
      if (mod.op !== 'remove' || !owned(mod.grimoire)) continue;
      rows = rows.filter((r) => !(r.kind === 'trait' && r.text.includes(mod.match)));
    }

    // 1) 魔导书修改：同一原文行可被多本命中 → 描述合并、底色取最高
    const replaced = new Map();
    for (const mod of provenance.mods || []) {
      if (mod.op !== 'replace' || !owned(mod.grimoire)) continue;
      const idx = rows.findIndex((r) => r.kind === 'trait' && r.text.includes(mod.match));
      if (idx < 0) continue;
      // line 可为函数：返回 null 表示「与另一本书合并后由对方统一产出」，避免重复成行
      const line = typeof mod.line === 'function' ? mod.line(gs) : mod.line;
      if (!line) continue;
      const rec = replaced.get(idx) || { lines: [], rarity: 1, eternal: false };
      rec.lines.push(line);
      rec.rarity = Math.max(rec.rarity, ITEMS[mod.grimoire]?.rarity || 1);
      rec.eternal = rec.eternal || !!mod.eternal;
      replaced.set(idx, rec);
    }
    if (replaced.size > 0) {
      const next = [];
      rows.forEach((row, idx) => {
        const rec = replaced.get(idx);
        if (!rec) { next.push(row); return; }
        for (const line of rec.lines) {
          next.push({ text: line, kind: 'trait', rarity: rec.rarity, suppressed: false, eternal: !!rec.eternal });
        }
      });
      rows = next;
    }

    // 2) 魔导书新增特性
    for (const mod of provenance.mods || []) {
      if (mod.op !== 'add' || !owned(mod.grimoire) || !granted(mod)) continue;
      const line = typeof mod.line === 'function' ? mod.line(gs) : mod.line;
      if (!line) continue;
      rows.push({
        text: line,
        kind: 'trait',
        rarity: ITEMS[mod.grimoire]?.rarity || 1,
        suppressed: false,
        eternal: !!mod.eternal,
      });
    }

    // 3) 仓廪实共享：需要同时持有 via 与原书，底色取 via 的稀有度
    for (const shared of provenance.shared || []) {
      if (!owned(shared.via) || !owned(shared.grimoire) || !granted(shared)) continue;
      rows.push({
        text: shared.line,
        kind: 'trait',
        rarity: ITEMS[shared.via]?.rarity || 1,
        suppressed: false,
      });
    }
  }

  // 4) 运行期临时特性（向日葵给予）：给予者稀有度色
  for (const t of extraTraits || []) {
    if (!t || !t.text) continue;
    rows.push({
      text: t.text,
      kind: 'trait',
      rarity: t.rarity || 1,
      suppressed: false,
    });
  }

  // 5) 条件型激活：给「需要满足条件才生效」的特性行打状态标记（渲染时追加彩色后缀）
  if (!codex && gs && ref !== null && ref !== undefined) {
    for (const row of rows) {
      if (row.kind !== 'trait') continue;
      const rule = (TRAIT_ACTIVATION[fieldId] || []).find((r) => row.text.includes(r.match));
      if (!rule) continue;
      row.activation = !!rule.isActive(gs, ref);
    }
  }

  // 6) 封禁：蘑菇处于水面 → 除水面规则外的特性变红 + 删除线；被【压制】→ 全部特性变红；图鉴永不红
  if (!codex) {
    if (waterInvalid) {
      for (const row of rows) {
        if (row.kind !== 'trait' || row.eternal) continue;
        if (WATER_RULE_RE.test(row.text)) continue; // 「所在地块地形为水面时…」这条规则本身不划掉
        row.suppressed = true;
      }
    }
    if (suppressed) {
      for (const row of rows) if (row.kind === 'trait' && !row.eternal) row.suppressed = true;
    }
    // 微妙的平衡：任意生物数量超出容量上限 → 玉米田块所有特性失效（表现同特性失效）
    if (fieldId === 'facility_corn' && gs && cornTraitsFailed(gs)) {
      for (const row of rows) if (row.kind === 'trait' && !row.eternal) row.suppressed = true;
    }
  }
  return rows;
}

export default fieldContentRows;
