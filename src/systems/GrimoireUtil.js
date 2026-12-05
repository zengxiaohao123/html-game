// src/systems/GrimoireUtil.js
// 本批魔导书的通用小工具：持有判定、隐藏词条检索、数值显示口径。
import { ITEMS } from '../data/items.js';
import { countItem, addItem } from './InventorySystem.js';
import { addGold } from './GoldSystem.js';

/** 是否持有某本魔导书（自带【唯一】，持有即 1 本） */
export function hasBook(gs, bookId) {
  return countItem(gs, bookId) > 0;
}

export function hasAnyBook(gs, bookIds) {
  return (bookIds || []).some((id) => hasBook(gs, id));
}

/** 物品的隐藏词条列表（物品库 F 列） */
export function hiddenTagsOf(itemId) {
  return Array.isArray(ITEMS[itemId]?.hiddenTags) ? ITEMS[itemId].hiddenTags : [];
}

export function hasHiddenTag(itemId, tag) {
  return hiddenTagsOf(itemId).includes(tag);
}

/** 物品是否属于「X 及其相关合成物」：本体或同时含“合成物”与 X 隐藏词条 */
export function isCropOrComposite(itemId, cropTag) {
  if (!itemId) return false;
  if (hasHiddenTag(itemId, cropTag)) return true;
  return hasHiddenTag(itemId, '合成物') && hasHiddenTag(itemId, cropTag);
}

export function round2(v) {
  return Math.round((Number(v) || 0) * 100) / 100;
}

/** UI 显示口径：四舍五入取整，不显示小数 */
export function displayValue(v) {
  return Math.round(Number(v) || 0);
}

export function grantGold(gs, n) {
  if (!gs || n <= 0) return 0;
  addGold(gs, n);
  return n;
}

export function grantItem(gs, itemId, qty = 1, extra = {}) {
  return addItem(gs, itemId, qty, extra);
}

export const GrimoireUtil = {
  hasBook,
  hasAnyBook,
  hiddenTagsOf,
  hasHiddenTag,
  isCropOrComposite,
  round2,
  displayValue,
  grantGold,
  grantItem,
};
export default GrimoireUtil;
