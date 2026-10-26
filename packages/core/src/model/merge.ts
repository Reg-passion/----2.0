/**
 * 合并导入 —— 只加不改
 *
 * 整库覆盖解决「把这台设备的库搬到那台」，合并解决「两边都有内容，别丢」：
 * 备份里多出来的学科 / 章加到现有内容后面，同 ID 的一律保持现状；
 * 随身记更进一步——卡按 ID 去重后并进同一本，不分家。
 *
 * 为什么不做「新的赢」：学科、章、导图节点都没有改动时间，唯一有时间戳的
 * 只有随身记的 updatedAt，规则一深就要猜，猜错是静默丢内容。加法是唯一
 * 不需要猜的规则——最坏结果是「该并的没并进来」，看得见、可撤销（Ctrl+Z），
 * 而不会把两边都改过的内容悄悄顶掉一半。
 */

import type { DB, Node, Subject } from "./db.ts";
import { makeNoteId } from "./ids.ts";

export interface MergeResult {
  /** 新增学科 */
  subjects: number;
  /** 新增章 */
  chapters: number;
  /** 并进随身记的卡（新增学科整本带来的 + 同科去重后并进来的） */
  cards: number;
  /** 两边同 ID、保持现状没动的章 + 卡数 */
  same: number;
}

/** 学科的随身记（normalize 保证最多一本） */
function notebookOf(subject: Subject) {
  for (const note of Object.values(subject.notes)) return note;
  return null;
}

/** 一章所有图的节点（主图 + 子图） */
function walkSubjectNodes(subject: Subject, fn: (node: Node) => void): void {
  for (const chapter of Object.values(subject.chapters)) {
    const walk = (map: { nodes: Node[] }): void => {
      for (const n of map.nodes) fn(n);
    };
    walk(chapter.map);
    for (const sub of Object.values(chapter.subMaps)) walk(sub);
  }
}

/**
 * 随身记 id 撞了全库：换新 id 并把本科节点的引用跟过去。
 * 不换的话 normalize 的悬空清洗会把节点引用当成死链清掉。
 */
function reidNotebook(subject: Subject): void {
  const book = notebookOf(subject);
  if (!book) return;
  const oldId = book.id;
  book.id = makeNoteId();
  walkSubjectNodes(subject, (n) => {
    if (n.note === oldId) n.note = book.id;
  });
}

/**
 * 把 incoming 并进 current（原地改 current，调用方在 store 的 draft 里跑）
 *
 * ID 冲突按「全库」算：同一份章 ID 不管出现在哪个学科下，都不添第二份，
 * 否则两个学科会共享同一张图，折叠 / 选中会互相串。
 */
export function mergeIntoDB(current: DB, incoming: DB): MergeResult {
  const result: MergeResult = { subjects: 0, chapters: 0, cards: 0, same: 0 };

  const chapterIds = new Set<string>();
  const noteIds = new Set<string>();
  for (const subject of Object.values(current.subjects)) {
    for (const cid of Object.keys(subject.chapters)) chapterIds.add(cid);
    for (const nid of Object.keys(subject.notes)) noteIds.add(nid);
  }

  for (const sid of incoming.subjectOrder) {
    const sub = incoming.subjects[sid];
    if (!sub) continue;

    const target = current.subjects[sid];
    if (!target) {
      // 新学科整科进来，但撞了全库 ID 的章先剔掉：同一份数据不能挂两处
      for (const cid of [...sub.order]) {
        const chapter = sub.chapters[cid];
        if (!chapter) continue;
        if (chapterIds.has(cid)) {
          delete sub.chapters[cid];
          result.same++;
          continue;
        }
        chapterIds.add(cid);
        result.chapters++;
      }
      sub.order = sub.order.filter((cid) => Boolean(sub.chapters[cid]));

      const book = notebookOf(sub);
      if (book) {
        if (noteIds.has(book.id)) reidNotebook(sub);
        else noteIds.add(book.id);
        result.cards += book.cards.length;
      }

      current.subjects[sid] = sub;
      current.subjectOrder.push(sid);
      result.subjects++;
      continue;
    }

    // 同 ID 学科：只补它没有的章；随身记的卡按 ID 去重后并进同一本
    for (const cid of sub.order) {
      const chapter = sub.chapters[cid];
      if (!chapter) continue;
      if (target.chapters[cid] || chapterIds.has(cid)) {
        result.same++;
        continue;
      }
      target.chapters[cid] = chapter;
      target.order.push(cid);
      chapterIds.add(cid);
      result.chapters++;
    }

    const targetBook = notebookOf(target);
    const book = notebookOf(sub);
    if (book) {
      if (!targetBook) {
        if (noteIds.has(book.id)) reidNotebook(sub);
        else noteIds.add(book.id);
        target.notes[book.id] = book;
        result.cards += book.cards.length;
      } else {
        const known = new Set(targetBook.cards.map((c) => c.id));
        let added = 0;
        for (const card of book.cards) {
          if (known.has(card.id)) {
            result.same++;
            continue;
          }
          known.add(card.id);
          targetBook.cards.push(card);
          added++;
        }
        result.cards += added;
        if (added > 0) {
          targetBook.updatedAt = Math.max(targetBook.updatedAt, book.updatedAt);
        }
      }
    }

    // 旧存档可能带阅读器页：一并只加不改，别让合并把数据并丢
    for (const [rid, page] of Object.entries(sub.readerPages)) {
      if (!target.readerPages[rid]) target.readerPages[rid] = page;
    }
  }

  return result;
}
