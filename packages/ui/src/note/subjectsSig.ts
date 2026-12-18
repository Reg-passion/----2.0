/**
 * 科目弹层那一串 DOM 的「看得见的内容」指纹
 *
 * 弹层里每一行只显示三样：科目名、那段统计（几张卡 / 挖空 / 星标）、当前科目的高亮。
 * 这三样都没变，重画出来的 DOM 跟上一趟一模一样 —— 白重建。
 *
 * ★ 为什么用 JSON 而不是拼接字符串：
 *   科目名是用户自己写的，里面能有 U+0000 / U+001F 这种控制字符。
 *   直接拼起来当指纹，用户文本就能伪造出同一个指纹 —— 两份不一样的内容
 *   算出同一个指纹，界面就会以为「没变」而不重画。JSON.stringify 把控制字符
 *   转义掉，撞不了（和总图那条 sig 同一个道理）。
 *
 * 指纹只算「弹层开着」的时候：没开时开弹层那一下会重画，
 * 这会儿给每门科目数一遍卡片是白数（几百张卡一趟）。
 */

/** 弹层里的一行：三样看得见的东西 */
export interface SubjectRow {
  /** 科目 id */
  id: string;
  /** 科目名（用户自己写的） */
  name: string;
  /** 行上那段统计文字 */
  meta: string;
}

/** 当前科目 + 每一行的三样 → 一串指纹 */
export function subjectsSig(currentSid: string | null, rows: SubjectRow[]): string {
  return JSON.stringify([currentSid ?? "", rows.map((r) => [r.id, r.name, r.meta])]);
}
