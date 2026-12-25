import { emptyChapter, emptyDB, emptySubject, type DB } from "../../../packages/core/src/model/db.ts";
import { makeChapterId, makeNodeId, makeSubjectId } from "../../../packages/core/src/model/ids.ts";
import { createCard, createNote } from "../../../packages/core/src/notes/notes.ts";

export function demoDB(): DB {
const db = emptyDB();
const sid = makeSubjectId();
const cid = makeChapterId();

const subject = emptySubject(sid, "政治");
const chapter = emptyChapter(cid, "导论 马克思主义中国化时代化");

const rootId = makeNodeId();
const aId = makeNodeId();
const a2Id = makeNodeId();
const bId = makeNodeId();
const b2Id = makeNodeId();
const cId = makeNodeId();

chapter.map = {
  nodes: [
    {
      id: rootId,
      text: "为什么要马克思主义中国化时代化",
      x: 60,
      y: 300,
      raw: 1,
      sides: ["中心卡 · 题干"],
    },
    { id: aId, text: "是马克思主义理论本身发展的内在要求", x: 420, y: 165 },
    {
      id: a2Id,
      text: "马克思主义只有实现中国化时代化，才能不断发展自身，始终保持蓬勃生机和旺盛活力",
      x: 780,
      y: 140,
    },
    { id: bId, text: "是解决中国实际问题的客观需要", x: 420, y: 340 },
    {
      id: b2Id,
      text: "只有与中国国情相结合，与时代发展同进步，马克思主义才能真正解决中国实际问题",
      x: 780,
      y: 320,
    },
    {
      id: cId,
      text: "时代不同，国情不同：马克思主义诞生于 19 世纪发达资本主义国家，传到中国时是 20 世纪落后的农业大国",
      x: 420,
      y: 500,
    },
  ],
  links: [
    { from: rootId, to: aId },
    { from: aId, to: a2Id },
    { from: rootId, to: bId },
    { from: bId, to: b2Id },
    { from: rootId, to: cId },
  ],
};

// 随身记：一科一本，问答 + 挖空混排
const book = createNote("随身记");
const c1 = createCard(
  "为什么要马克思主义中国化时代化？",
  "第一，是马克思主义理论本身发展的内在要求。\n第二，是解决中国实际问题的客观需要。",
  "basic",
);
c1.star = 1;
const c2 = createCard(
  "资本主义工商业的社会主义改造采取了什么方法？",
  "用（和平赎买）的方法，采取从低级到高级的（国家资本主义）过渡形式。",
  "basic",
);
c2.star = 1;
book.cards.push(
  c1,
  createCard(
    "内在要求",
    "马克思主义只有实现（中国化时代化），才能不断发展（自身），始终保持蓬勃生机和旺盛活力。",
    "cloze",
  ),
  createCard(
    "客观需要",
    "只有与（中国国情）相结合，与（时代发展）同进步，马克思主义才能真正解决中国实际问题。",
    "cloze",
  ),
  createCard(
    "资本主义工商业的改造",
    "第一，用（　　）的方法改造资本主义工商业。\n第二，采取从低级到高级的（国家资本主义）的过渡形式。\n第三，把资本主义工商业者改造成为自食其力的社会主义劳动者。",
    "cloze",
  ),
  c2,
);
book.updatedAt = Date.now();

subject.notes[book.id] = book;
subject.chapters[cid] = chapter;
subject.order = [cid];

db.subjects[sid] = subject;
db.subjectOrder = [sid];
return db;
}
