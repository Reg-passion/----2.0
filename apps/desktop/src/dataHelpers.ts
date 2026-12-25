import { type Card, type DB, type MapDoc, type NodeRef, type Subject } from "../../../packages/core/src/model/db.ts";
import { cardFromText, chaptersOf, notebookOf } from "../../../packages/core/src/notes/notes.ts";
import { lineBlockToCard, type ParsedBlock, type PasteMode } from "../../../packages/core/src/import/paste.ts";
import { type RefPickSource } from "../../../packages/ui/src/canvas/RefPicker.ts";
import { refKey, sweepOverviewRefs, type RefIndexCache } from "../../../packages/core/src/graph/overview.ts";
import { type PreImportSnapshot } from "../../../packages/core/src/model/export.ts";

export function subjectsOf(db: DB): Subject[] {
  const out: Subject[] = [];
  for (const id of db.subjectOrder) {
    const s = db.subjects[id];
    if (s) out.push(s);
  }
  return out;
}

export function defaultDeckChapter(subject: Subject): string | null {
  const book = notebookOf(subject);
  // 随身记章 id 与导图章 id 是两套：笔记本没建章时必须给 null，不能拿导图章 id 冒充（冒充会导致导入整批被撤回）
  return book ? chaptersOf(book)[0]?.id ?? null : null;
}

export function blocksToCards(blocks: ParsedBlock[], mode: PasteMode = "blocks"): Card[] {
  if (mode === "lines") return blocks.map((block) => lineBlockToCard(block));
  return blocks.map((block) => cardFromText(block.text, block.isHeading));
}

export function overviewSources(db: DB, subject: Subject): RefPickSource[] {
  const map = subject.overview;
  const out: RefPickSource[] = [];
  // 总图里已经挂着哪些源卡：先摊成一张表
  // ★ 以前是对每张源卡都 findRefNode 线性扫一遍总图节点（源卡 N 张 × 总图节点 M 个），
  //   挑一次卡就是 N×M 次比较，几千张卡时肉眼可见地卡。
  const inMapKeys = new Set<string>();
  for (const n of map?.nodes ?? []) {
    if (n.ref) inMapKeys.add(refKey(n.ref, subject.id));
  }
  const owners: Subject[] = [subject];
  for (const sid of db.subjectOrder) {
    const s = db.subjects[sid];
    if (s && s.id !== subject.id) owners.push(s);
  }
  for (const owner of owners) {
    const foreign = owner.id !== subject.id;
    owner.order.forEach((cid, tone) => {
      const ch = owner.chapters[cid];
      if (!ch) return;
      const docs: Array<{ fid: string | null; name: string; doc: MapDoc }> = [
        { fid: null, name: "章主图", doc: ch.map },
      ];
      for (const fid of ch.subMapOrder) {
        const sub = ch.subMaps[fid];
        if (sub) docs.push({ fid, name: sub.name, doc: sub });
      }
      for (const d of docs) {
        for (const n of d.doc.nodes) {
          // 本学科的卡也不写 subjectId：挑选器的 sameRef/refKey 不带 selfId，
          // 写了就会和库里存的 ref（不带）对不上 —— 见 C13
          const ref: NodeRef = d.fid
            ? { chapterId: cid, nodeId: n.id, subMapId: d.fid, ...(foreign ? { subjectId: owner.id } : null) }
            : { chapterId: cid, nodeId: n.id, ...(foreign ? { subjectId: owner.id } : null) };
          const pick: RefPickSource = {
            ref,
            text: n.text,
            chapterName: ch.name,
            fileName: d.name,
            tone,
            // selfId 传本学科 id：库里存的引用可能带本学科的 subjectId（规范化会留着），
            // 挑卡器的 ref 不带 —— 不归一就认不出「已经在图上」
            inMap: inMapKeys.has(refKey(ref, subject.id)),
            hasSide: Boolean(n.sides?.length),
          };
          if (foreign) pick.subjectName = owner.name;
          out.push(pick);
        }
      }
    });
  }
  return out;
}

export function segmentOfChapter(map: MapDoc, chapterId?: string): string | null {
  if (!chapterId) return null;
  const parentOf = new Map(map.links.map((l) => [l.to, l.from]));
  for (const n of map.nodes) {
    if (n.ref?.chapterId !== chapterId) continue;
    const pid = parentOf.get(n.id);
    if (pid && map.nodes.some((p) => p.id === pid && p.axis === 1)) return pid;
  }
  return null;
}

export function sweepAllOverviews(db: DB): void {
  const indexCache: RefIndexCache = new Map();
  for (const sid of db.subjectOrder) {
    const s = db.subjects[sid];
    if (s?.overview) sweepOverviewRefs(s, db, indexCache);
  }
}

export function snapshotChars(snap: PreImportSnapshot): number {
  try {
    return JSON.stringify(snap).length;
  } catch {
    return 0;
  }
}

export function storageBudgetChars(): number {
  const q = (globalThis as unknown as { __MM_STORAGE_QUOTA?: number }).__MM_STORAGE_QUOTA;
  return typeof q === "number" && q > 0 ? q : 5 * 1024 * 1024;
}
