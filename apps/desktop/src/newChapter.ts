/**
 * 新建章：一次把「建出来了没有」和「该不该切作用域」说清
 *
 * 弹框期间那一科可能已经被删掉（另一路改动先落地）。那种情况下：
 *   - 章挂不上去（那一科已经不在库里了，章没有归属）
 *   - 作用域一个字都不能动（切过去就是指向一个不存在的学科：目录里点不到，画布上是空的）
 *
 * 以前这两件事是分开的：写库的 recipe 里早退了，外面的 setScope 照样执行 ——
 * 视图指向一个不存在的学科，用户只会当程序坏了。
 * 所以把「建章」和「切不切作用域」收在一个函数里：建出来了才给作用域，
 * 没建出来返回 null，调用方据此整体不动（不切作用域、不对焦、不记历史）。
 */

import {
  type ChapterId,
  type DB,
  type SubjectId,
  emptyChapter,
} from "../../../packages/core/src/model/db.ts";
import type { ScopeTarget } from "./scope.ts";

/**
 * 在学科下面建一章
 *
 * @param db 内容库（由 store 的 recipe 交进来，改的是克隆出来的草稿）
 * @returns 新章的作用域；那一科已经不在库里（早退）时返回 null —— 调用方据此整体不动
 */
export function addChapterToSubject(
  db: DB,
  subjectId: SubjectId,
  chapterId: ChapterId,
  name: string,
): ScopeTarget | null {
  const s = db.subjects[subjectId];
  // 早退：那一科已经不在库里了 —— 一个字都不加，作用域也不给
  if (!s) return null;
  s.chapters[chapterId] = emptyChapter(chapterId, name);
  s.order.push(chapterId);
  return { subjectId, chapterId, subMapId: null };
}
