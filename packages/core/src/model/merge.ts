/**
 * 合并导入 —— 只加不改
 *
 * 整库覆盖解决「把这台设备的库搬到那台」，合并解决「两边都有内容，别丢」：
 * 备份里多出来的学科 / 章加到现有内容后面，同 ID 的一律保持现状；
 * 随身记更进一步——卡按内容去重后并进同一本，不分家。
 *
 * 为什么不做「新的赢」：学科、章、导图节点都没有改动时间，唯一有时间戳的
 * 只有随身记的 updatedAt，规则一深就要猜，猜错是静默丢内容。加法是唯一
 * 不需要猜的规则——最坏结果是「该并的没并进来」，看得见、可撤销（Ctrl+Z），
 * 而不会把两边都改过的内容悄悄顶掉一半。
 */

import type { Card, DB, Node, Subject } from "./db.ts";
import { makeBlockId, makeNoteId } from "./ids.ts";
import { CardIndex, sameCard } from "./cardIdentity.ts";
import { walkSubjectNodes } from "./traverse.ts";
import { notebookOf } from "../notes/notes.ts";
import { sweepOverviewRefs, type RefIndexCache } from "../graph/overview.ts";

/**
 * 深拷贝
 *
 * 优先 structuredClone（Node 17+ / 现代浏览器），没有就退回 JSON 往返（我们的数据
 * 全是 JSON 安全的）。裸调 structuredClone 会在 Chrome < 98 的老 WebView 上抛
 * ReferenceError / TypeError —— 合并导入整个失败（A5）。
 */
function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // 含不可克隆内容时退回 JSON
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export interface MergeResult {
  /** 新增学科 */
  subjects: number;
  /** 新增章 */
  chapters: number;
  /** 并进随身记的卡（新增学科整本带来的 + 同科去重后并进来的） */
  cards: number;
  /** 两边重复、保持现状没动的章 + 卡数（章按同 ID，卡按内容一字不差） */
  same: number;
  /** 两边 id 相同但名字不同的随身记章节数（保留本地名字，备份里改过的名字没并进来） */
  renamedChapters: number;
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
  // ★ 入口克隆一份 incoming：下面会把它的学科/章/卡按引用挂进 current，再就地改写
  //   （删撞车的章、改卡 id、并卡、改节点引用）。不克隆的话，调用方手里那份备份
  //   会被我们改花 —— 它还要留着（并错了要能撤回）。
  const src = deepClone(incoming);
  const result: MergeResult = {
    subjects: 0,
    chapters: 0,
    cards: 0,
    same: 0,
    renamedChapters: 0,
  };

  const chapterIds = new Set<string>();
  const noteIds = new Set<string>();
  for (const subject of Object.values(current.subjects)) {
    for (const cid of Object.keys(subject.chapters)) chapterIds.add(cid);
    for (const nid of Object.keys(subject.notes)) noteIds.add(nid);
  }

  for (const sid of src.subjectOrder) {
    const sub = src.subjects[sid];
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
        // 章节先并：同 id 保持现状，新 id 追加。不并的话，下面并进来的卡
        // 会带着 target 里找不到的 chapterId，只剩「全部」能筛出来。
        const knownChapters = new Set((targetBook.chapters ?? []).map((ch) => ch.id));
        let chaptersAdded = 0;
        for (const chapter of book.chapters ?? []) {
          if (knownChapters.has(chapter.id)) {
            // 同 ID = 同一章，保留本地那份（模块头的规矩：同 ID 的一律保持现状）。
            // 备份里这一章改过名字的话不能悄悄吞掉 —— 记一笔，合并完告诉用户。
            const local = (targetBook.chapters ?? []).find((ch) => ch.id === chapter.id);
            if (local && local.name !== chapter.name) result.renamedChapters++;
            result.same++;
            continue;
          }
          knownChapters.add(chapter.id);
          if (!targetBook.chapters) targetBook.chapters = [];
          targetBook.chapters.push(chapter);
          chaptersAdded++;
        }

        const known = new CardIndex(targetBook.cards);
        /** incoming 卡 id → 并进来后实际用的 id；节点上的引用要跟着改 */
        const remap = new Map<string, string>();
        let added = 0;
        for (const card of book.cards) {
          // ★ 合并导入口径（跟读档口径 normalize.ts 不同，这里多去一层内容孪生）：
          //   同一 id + 同一内容 → 同一张；内容一字不差只是 id 不同
          //   （同两张卡从两台设备各存了一份）→ 也并成一张，并重指引用。
          const sameId = known.getById(card.id);
          if (sameId && sameCard(sameId, card)) {
            result.same++;
            continue;
          }
          const twin = known.findContentTwin(card);
          if (twin) {
            // 内容一字不差、只是 id 不同（同两张卡从两台设备各存了一份）：并成一张
            remap.set(card.id, twin.id);
            result.same++;
            continue;
          }
          if (sameId) {
            // id 撞车但内容不同：normalize 的规则是重发 id 都留下，别静默丢一张
            const oldId = card.id;
            card.id = makeBlockId();
            remap.set(oldId, card.id);
          }
          known.add(card);
          targetBook.cards.push(card);
          added++;
        }

        // 备份章节里挂在这张卡 / 这本随身记上的节点，引用跟着换到并进来的目标上
        const noteRemap = book.id !== targetBook.id;
        if (remap.size > 0 || noteRemap) {
          walkSubjectNodes(sub, (n) => {
            if (noteRemap && n.note === book.id) n.note = targetBook.id;
            if (!n.cards) return;
            const mapped = [...new Set(n.cards.map((id) => remap.get(id) ?? id))];
            n.cards = mapped as Node["cards"];
          });
        }

        result.cards += added;
        if (added > 0 || chaptersAdded > 0) {
          targetBook.updatedAt = Math.max(targetBook.updatedAt, book.updatedAt);
        }
      }
    }

    // 旧存档可能带阅读器页：一并只加不改，别让合并把数据并丢
    for (const [rid, page] of Object.entries(sub.readerPages)) {
      if (!target.readerPages[rid]) target.readerPages[rid] = page;
    }

    // 关联总图：目标还没画过就整份接过来；已经画过就不动 ——
    // 两份轴搅在一起只会互相压位置，宁可保留本地这份。
    // 接过来的引用可能指向没并进来的章；清理放到整个合并跑完之后做 ——
    // 引用还能指到别的学科，此刻那些学科可能还没并进来，现在清会把好引用错杀。
    if (!target.overview && sub.overview) {
      // 深抄一份：别让当前库和传入的备份共享同一份总图（后续编辑 / 清理会互相串）
      target.overview = deepClone(sub.overview);
    }
  }

  // 全库拼齐了再清死引用：文字快照留着，摘掉的只是指向不存在源卡的 ref
  // 节点索引缓存整趟共用（D5）：每个源学科只建一次，别每张引用各扫一遍全科
  const indexCache: RefIndexCache = new Map();
  for (const subject of Object.values(current.subjects)) {
    if (subject.overview) sweepOverviewRefs(subject, current, indexCache);
  }

  return result;
}
