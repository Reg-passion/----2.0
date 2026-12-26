/**
 * 卡库安全查重与合并 —— 纯函数，零 DOM
 *
 * 为什么「查重」不能只删卡：
 *   节点上的挂卡关系记在 Node.cards（章主图、子图、关联总图）里。普通删卡会 dropCardRefs
 *   把引用一起摘掉；如果两张重复卡里节点挂的恰好是被删那张，节点上的卡片徽标就凭空没了。
 *   所以合并顺序必须是：先把被删卡在所有节点上的引用原位改写为保留卡（去重）→ 再删卡。
 *
 * 查重口径（宁缺勿滥，绝不靠模糊相似度猜）：
 *   - 问题与答案分别归一化后「完全相同」才算一组重复：
 *     去 〖〗/（）/【】 标记外壳（保留文字本身）→ 忽略大小写、全部空白与中英文标点。
 *   - 只有答案相同但问法不同（或挖空位置不同但原文相同——注意（）壳去掉后文字相同）：
 *     前者问法不同不合并；后者文字本体相同，是同一知识点换了挖空方式，允许合并，
 *     但保留卡的 question/answer/type 原文一字不改（弹窗里展示原文供用户挑挖空更好的那份）。
 *   - 规范化后答案为空（只有标点/空白）或问题答案都空白的草稿卡，不参与查重。
 *
 * 合并时字段去向（弹窗里同步向用户说明）：
 *   - question / answer / type / chapterId / 排列位置：一律取用户选中的保留卡原值；
 *   - star 星标：取整组最大值（双星 > 单星 > 无），避免合并悄悄丢星；
 *   - Node.cards：节点上原挂的被删卡 id 原位替换为保留卡 id 并去重，别的卡顺序不动；
 *     总图上 ref 引用源节点自动同步 cards 由上层 mutateDB 的 syncOverviewSnapshots 负责；
 *   - mindmap2-review-v1 回炉排期：由 reviewSchedule.mergeReviewEntriesOnDedupe 负责迁移。
 */

import type { Card, Note, Subject } from "../model/db.ts";
import { toPlainText } from "../cloze/parse.ts";
import { stripHiddenMarks } from "../cloze/keywords.ts";
import { setNodeCards, walkCardLinkSites } from "./links.ts";
import { isEmptyCloze } from "./repair.ts";

/** 空白与标点字符类（只用 Chrome 80 稳支持的字符区间与显式十六进制，不用 property escapes） */
const PUNCT_AND_WS_RX =
  /[\s\u00a0\u2000-\u200f\u3000-\u303f\uff00-\uff65,.;:!?'\"()[\]{}<>\\/|@#$%^&*+=~`_\u2014\u2026\u00b7\u300c\u300d\u300e\u300f\u300a\u300b\u3010\u3011\u3016\u3017\uff08\uff09\uff0d-]/g;

/** 按原文缓存归一化结果：整库克隆后 Card 对象换了引用，字符串内容没变就不必重跑一串正则 */
const DEDUPE_TEXT_CACHE_MAX = 6000;
const dedupeTextCache = new Map<string, string>();

/** 单字段查重归一化：剥标记壳 → 去【】符号 → 小写 → 去空白标点 */
export function normalizeForDedupe(text: string): string {
  const hit = dedupeTextCache.get(text);
  if (hit !== undefined) return hit;
  const out = stripHiddenMarks(toPlainText(text))
    .replace(/[【】]/g, "")
    .toLowerCase()
    .replace(PUNCT_AND_WS_RX, "");
  if (dedupeTextCache.size >= DEDUPE_TEXT_CACHE_MAX) dedupeTextCache.clear();
  dedupeTextCache.set(text, out);
  return out;
}

/** 一张卡的查重键；返回空串表示不参与查重（无有效答案或整卡空白） */
export function duplicateKeyOf(card: Pick<Card, "question" | "answer">): string {
  const q = normalizeForDedupe(card.question || "");
  const a = normalizeForDedupe(card.answer || "");
  if (!a || (!q && !a)) return "";
  return `${q}\n${a}`;
}

export interface DuplicateMemberInfo {
  card: Card;
  /** 在 note.cards 中的原始下标（给界面标「第几张」） */
  index: number;
  /** 被本科多少个不同导图节点挂着（同一节点重复挂同 id 只算一次） */
  refCount: number;
  /** 前几个挂接位置的可读短标签（节点文字摘要），供弹窗帮用户判断哪张是主用卡 */
  siteHints: string[];
}

export interface DuplicateGroup {
  key: string;
  /** 默认推荐保留的卡 id（用户可在弹窗里改选） */
  keepCardId: string;
  members: DuplicateMemberInfo[];
}

function recommendKeepId(members: DuplicateMemberInfo[]): string {
  // 优先级：已分章 > 非「0 洞空挖空」卡 > 星标高 > 原数组靠前
  const score = (m: DuplicateMemberInfo): number => {
    let s = 0;
    if (m.card.chapterId) s += 4;
    if (!isEmptyCloze(m.card)) s += 2;
    if (m.card.star) s += m.card.star; // 1 或 2
    return s;
  };
  let best = members[0]!;
  let bestScore = score(best);
  for (let i = 1; i < members.length; i++) {
    const m = members[i]!;
    const s = score(m);
    if (s > bestScore || (s === bestScore && m.index < best.index)) {
      best = m;
      bestScore = s;
    }
  }
  return best.card.id;
}

/**
 * 只数「有几组重复」（≥2 张算一组）：不遍历导图节点、不算引用次数和位置提示。
 * 卡库每次重绘同步「查重 (N)」按钮用这个，避免为一枚按钮标签反复扫描全部图。
 */
export function countDuplicateGroups(note: Pick<Note, "cards">): number {
  const counts = new Map<string, number>();
  for (const card of note.cards) {
    const key = duplicateKeyOf(card);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let groups = 0;
  for (const n of counts.values()) if (n >= 2) groups++;
  return groups;
}

/** 扫一本卡库找出所有重复组（每组 ≥2 张）；按各组首张卡在卡库出现顺序排列 */
export function findDuplicateGroups(note: Note, subject: Subject): DuplicateGroup[] {
  const byKey = new Map<string, DuplicateMemberInfo[]>();

  // 先建节点引用统计：一次遍历全部图，不用每组都重扫图
  const refCount = new Map<string, number>();
  const hints = new Map<string, string[]>();
  walkCardLinkSites(subject, (node, site) => {
    if (!node.cards || node.cards.length === 0) return;
    const uniq = Array.from(new Set(node.cards));
    for (const cid of uniq) {
      refCount.set(cid, (refCount.get(cid) || 0) + 1);
      const arr = hints.get(cid);
      const cleanText = node.text.replace(/\s+/g, " ").trim();
      const short = cleanText.length > 12 ? `${cleanText.slice(0, 12)}…` : cleanText;
      const label = `${site.fileName}「${short}」`;
      if (arr) {
        if (arr.length < 3) arr.push(label);
      } else {
        hints.set(cid, [label]);
      }
    }
  });

  note.cards.forEach((card, index) => {
    const key = duplicateKeyOf(card);
    if (!key) return;
    const info: DuplicateMemberInfo = {
      card,
      index,
      refCount: refCount.get(card.id) || 0,
      siteHints: hints.get(card.id) || [],
    };
    const list = byKey.get(key);
    if (list) list.push(info);
    else byKey.set(key, [info]);
  });

  const groups: DuplicateGroup[] = [];
  for (const [key, members] of byKey) {
    if (members.length < 2) continue;
    groups.push({ key, keepCardId: recommendKeepId(members), members });
  }
  groups.sort((a, b) => a.members[0]!.index - b.members[0]!.index);
  return groups;
}

export interface DedupeMergeChoice {
  keepId: string;
  removeIds: string[];
}

export interface DedupeApplyResult {
  removedCards: number;
  /** 改写了多少处「节点 → 被删卡」挂接（同节点挂了两张待删卡记 2 处，替换后只剩 1 张保留卡） */
  migratedRefs: number;
  /** 实际被删掉的卡 id 列表（按卡库原顺序，供上层迁移回炉排期） */
  removedIds: string[];
}

/**
 * 安全执行合并（直接原地修改传入的 note / subject —— 供 main.ts 在 mutateDB draft 内调用）。
 *
 * 多重防线：
 *   1. 同一 removeId 只处理一次；任何被任一组选为 keepId 的卡绝不被删；
 *   2. 强制复核 removeId 与 keepId 的 duplicateKeyOf 完全一致，不一致直接跳过该对；
 *   3. 若最终结果一张卡都不用删，不碰 note.cards、不改 updatedAt（让上层不记空撤销）。
 */
export function applyDuplicateMerge(
  note: Note,
  subject: Subject,
  choices: readonly DedupeMergeChoice[],
): DedupeApplyResult {
  const cardById = new Map<string, Card>();
  for (const c of note.cards) cardById.set(c.id, c);

  const allKeepIds = new Set<string>();
  for (const ch of choices) {
    if (ch && cardById.has(ch.keepId)) allKeepIds.add(ch.keepId);
  }

  // removeId -> keepId
  const replaceMap = new Map<string, string>();
  // keepId -> Set<removeId>（用于星标合并）
  const removedByKeep = new Map<string, Set<string>>();

  for (const ch of choices) {
    if (!ch) continue;
    const keepCard = cardById.get(ch.keepId);
    if (!keepCard) continue;
    const keepKey = duplicateKeyOf(keepCard);
    if (!keepKey) continue;
    for (const rid of ch.removeIds || []) {
      if (!rid || rid === ch.keepId) continue;
      if (allKeepIds.has(rid)) continue;
      if (replaceMap.has(rid)) continue;
      const rCard = cardById.get(rid);
      if (!rCard) continue;
      // 防线 2：内容不一致绝不合并
      if (duplicateKeyOf(rCard) !== keepKey) continue;
      replaceMap.set(rid, ch.keepId);
      let bucket = removedByKeep.get(ch.keepId);
      if (!bucket) {
        bucket = new Set<string>();
        removedByKeep.set(ch.keepId, bucket);
      }
      bucket.add(rid);
    }
  }

  if (replaceMap.size === 0) {
    return { removedCards: 0, migratedRefs: 0, removedIds: [] };
  }

  // 1) 迁移所有图（章主图、子图、关联总图）上的节点挂卡引用
  let migratedRefs = 0;
  walkCardLinkSites(subject, (node) => {
    if (!node.cards || node.cards.length === 0) return;
    const next: string[] = [];
    const countedRemoved = new Set<string>();
    for (const id of node.cards) {
      const mapped = replaceMap.get(id);
      const target = mapped || id;
      if (mapped && !countedRemoved.has(id)) {
        countedRemoved.add(id);
        migratedRefs++;
      }
      if (!next.includes(target)) next.push(target);
    }
    setNodeCards(node, next);
  });

  // 2) 星标取整组最大值并落到保留卡上
  for (const [keepId, rids] of removedByKeep) {
    const keepCard = cardById.get(keepId);
    if (!keepCard) continue;
    let maxStar = keepCard.star === 2 ? 2 : keepCard.star === 1 ? 1 : 0;
    for (const rid of rids) {
      const rc = cardById.get(rid);
      const s = rc?.star === 2 ? 2 : rc?.star === 1 ? 1 : 0;
      if (s > maxStar) maxStar = s;
    }
    if (maxStar === 2) keepCard.star = 2;
    else if (maxStar === 1) keepCard.star = 1;
    else delete keepCard.star;
  }

  // 3) 删除被合并卡（按原数组顺序收集 removedIds）
  const removedIds: string[] = [];
  note.cards = note.cards.filter((c) => {
    if (replaceMap.has(c.id)) {
      removedIds.push(c.id);
      return false;
    }
    return true;
  });
  if (note.cardMaps) {
    for (const [keepId, rids] of removedByKeep) {
      if (!note.cardMaps[keepId]) {
        for (const rid of rids) {
          const m = note.cardMaps[rid];
          if (m) {
            note.cardMaps[keepId] = m;
            break;
          }
        }
      }
    }
    for (const rid of removedIds) delete note.cardMaps[rid];
    if (Object.keys(note.cardMaps).length === 0) delete note.cardMaps;
  }
  note.updatedAt = Date.now();

  return { removedCards: removedIds.length, migratedRefs, removedIds };
}
