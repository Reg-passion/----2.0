/**
 * 卡片同一性判定与去重索引
 *
 * normalize 的 id 撞车处理、coalesceNotebooks 的多笔记合并、mergeIntoDB 的
 * 合并导入都要回答同一个问题：「这张卡是不是已有的那一张」。
 * 判定与索引放在这里一处，规则才不会各写一份慢慢分叉。
 */

import type { Card } from "./db.ts";

/**
 * 两张卡的内容是不是一字不差（**不含章节归属**）
 *
 * ★ 含星标原位（starHome / starAfter）：内容相同、加星原位不同的两张卡不是同一张 ——
 *   判成同一张时合并会丢掉其中一张，原位信息跟着消失（cancelStar 送不回去）。
 */
export function sameCardContent(a: Card, b: Card): boolean {
  return (
    a.question === b.question &&
    a.answer === b.answer &&
    a.type === b.type &&
    a.star === b.star &&
    a.starHome === b.starHome &&
    a.starAfter === b.starAfter
  );
}

/**
 * 两张卡是不是同一张 —— 内容一致（同 sameCardContent）且章节归属兼容。
 *
 * id 不参与；章节归属两边都有且不同 = 不是同一张卡（否则合并会丢一方归属）；
 * 一侧还没分章时允许并成一张。
 */
export function sameCard(a: Card, b: Card): boolean {
  return (
    sameCardContent(a, b) &&
    (!a.chapterId || !b.chapterId || a.chapterId === b.chapterId)
  );
}

/** 卡内容指纹（不含章节归属）：同指纹下再用 sameCard 判章节归属兼容，才算同一张卡 */
export function cardFingerprint(card: Card): string {
  return JSON.stringify([
    card.question,
    card.answer,
    card.type ?? "",
    card.star ?? 0,
    card.starHome ?? "",
    card.starAfter ?? "",
  ]);
}

/** 按 id 与内容维护已收录卡片的索引 */
export class CardIndex {
  #byId = new Map<string, Card>();
  #byContent = new Map<string, Card[]>();

  constructor(cards?: Iterable<Card>) {
    if (cards) for (const card of cards) this.add(card);
  }

  getById(id: string): Card | undefined {
    return this.#byId.get(id);
  }

  /** 内容与卡面归属都兼容的已有卡（含本次已收录的 incoming 卡） */
  findContentTwin(card: Card): Card | undefined {
    return this.#byContent.get(cardFingerprint(card))?.find((c) => sameCard(c, card));
  }

  add(card: Card): void {
    this.#byId.set(card.id, card);
    const key = cardFingerprint(card);
    const list = this.#byContent.get(key);
    if (list) list.push(card);
    else this.#byContent.set(key, [card]);
  }
}
