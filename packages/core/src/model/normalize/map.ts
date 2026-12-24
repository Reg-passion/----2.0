/**
 * 节点 / 图规范化
 *
 * 负责清洗一张导图里的节点与连线；不涉及章、学科和总图的组装。
 */

import type { MapDoc, Node, NodeRef } from "../db.ts";
import { splitTags, toFiniteNumber, toStringValue } from "./common.ts";

export function normalizeMap(input: unknown): MapDoc {
  const raw = (input ?? {}) as Partial<MapDoc>;
  const nodesRaw = Array.isArray(raw.nodes) ? raw.nodes : [];
  const linksRaw = Array.isArray(raw.links) ? raw.links : [];

  const nodes: Node[] = [];
  const seenIds = new Set<string>();

  for (const item of nodesRaw) {
    if (item == null || typeof item !== "object") continue;
    const n = item as Partial<Node>;
    if (typeof n.id !== "string" || n.id === "") continue;
    // 重复 id 只保留第一个（后面的会让连线指向不明）
    if (seenIds.has(n.id)) continue;
    seenIds.add(n.id);

    // 以输入节点为底重建：不认识的字段原样穿过（文件头约定「只补字段、不删字段」），
    // 认识的字段一律用规范化后的值覆盖 / 剔除非法值
    const out = { ...(n as Record<string, unknown>) } as unknown as Node;
    out.id = n.id as Node["id"];
    out.text = toStringValue(n.text);
    out.x = toFiniteNumber(n.x);
    out.y = toFiniteNumber(n.y);
    // 可选字段：有就带上，没有就不加（保持数据干净）
    if (n.raw) out.raw = 1;
    else delete out.raw;
    if (n.foldable) out.foldable = 1;
    else delete out.foldable;
    // 折叠态属于视图态，不进内容库（旧数据上的 isCollapsed 交给 collectLegacyCollapsed 收）
    delete (out as unknown as Record<string, unknown>).isCollapsed;
    if (n.wide) out.wide = 1;
    else delete out.wide;
    if (n.bold) out.bold = 1;
    else delete out.bold;
    // 答案 / 补充：可多块；旧数据只有一块 side → 迁成 sides[0]。
    // 空串 / 非字符串丢掉，全空就不留字段；旧的 side 一律删掉，免得同一份内容存两遍
    const legacySide = (n as unknown as Record<string, unknown>).side;
    const rawSides: unknown[] = Array.isArray(n.sides)
      ? n.sides
      : typeof n.sides === "string"
        ? [n.sides]
        : legacySide != null
          ? [legacySide]
          : [];
    const sides = rawSides.filter((s): s is string => typeof s === "string" && s.trim() !== "");
    if (sides.length > 0) out.sides = sides;
    else delete out.sides;
    delete (out as unknown as Record<string, unknown>).side;
    // note 是笔记 id：非字符串的（数字、对象…）当没有，别让它混进库里
    if (typeof n.note === "string" && n.note !== "") out.note = n.note;
    else delete out.note;
    if (Array.isArray(n.cards)) {
      const ids = n.cards.filter((id): id is string => typeof id === "string" && id !== "");
      const uniq = [...new Set(ids)];
      if (uniq.length > 0) out.cards = uniq as Node["cards"];
      else delete out.cards;
    } else delete out.cards;
    if (n.child != null) out.child = n.child;
    else delete out.child;
    if (n.kind === "mem" || n.kind === "rec") out.kind = n.kind;
    else delete out.kind;
    if (n.axis) out.axis = 1;
    else delete out.axis;
    // 栏目标签：去掉空串与首尾空白，同一条栏目只留一次（画布按标签分组连横带）
    if (Array.isArray(n.tags)) {
      const uniq = splitTags(
        n.tags.filter((t): t is string => typeof t === "string").join(","),
      );
      if (uniq.length > 0) out.tags = uniq;
      else delete out.tags;
    } else delete out.tags;
    // 跨章引用：两端 id 都得是非空字符串，缺一个就当没写（这张卡退回普通卡）
    if (n.ref != null && typeof n.ref === "object") {
      const r = n.ref as Partial<NodeRef>;
      if (typeof r.chapterId === "string" && r.chapterId !== "" && typeof r.nodeId === "string" && r.nodeId !== "") {
        out.ref = { chapterId: r.chapterId, nodeId: r.nodeId };
        if (typeof r.subMapId === "string" && r.subMapId !== "") out.ref.subMapId = r.subMapId;
        if (typeof r.subjectId === "string" && r.subjectId !== "") out.ref.subjectId = r.subjectId;
      }
      else delete out.ref;
    } else delete out.ref;
    // 跳转目标同一套规矩：指不全就当没指
    if (n.goto != null && typeof n.goto === "object") {
      const g = n.goto as Partial<NodeRef>;
      if (typeof g.chapterId === "string" && g.chapterId !== "" && typeof g.nodeId === "string" && g.nodeId !== "") {
        out.goto = { chapterId: g.chapterId, nodeId: g.nodeId };
        if (typeof g.subMapId === "string" && g.subMapId !== "") out.goto.subMapId = g.subMapId;
        if (typeof g.subjectId === "string" && g.subjectId !== "") out.goto.subjectId = g.subjectId;
      }
      else delete out.goto;
    } else delete out.goto;

    nodes.push(out);
  }

  const links: MapDoc["links"] = [];
  // ★ 一张卡只认一个爹：旧数据（旧版拖圆点能重复挂）里几张父卡同时连向一张卡，
  //   线全画成实线，但排版 / 折叠 / 层级只认第一个访问到它的父节点，
  //   剩下的那些实线看着能折、点了却没反应，整理排版也排不出样子。
  //   后来的降级成关系线（改成虚线，线还在，只是不再撑起层级）。
  const treeParent = new Set<string>();
  for (const item of linksRaw) {
    if (item == null || typeof item !== "object") continue;
    const L = item as Partial<MapDoc["links"][number]>;
    if (typeof L.from !== "string" || typeof L.to !== "string") continue;
    // 自环：自由连线可能连成圈，自环没有意义（原版 buildAdjacency 也忽略）
    if (L.from === L.to) continue;
    // 悬空引用：指向不存在的节点 → 丢弃
    if (!seenIds.has(L.from) || !seenIds.has(L.to)) continue;
    // 只补字段、不删字段：先把输入原样带过来，再把认识的字段规范化覆盖
    // （不认识的新字段 —— 比如以后给连线加的扩展字段 —— 别静默抹掉）
    const link = {
      ...(L as Record<string, unknown>),
      from: L.from as Node["id"],
      to: L.to as Node["id"],
    } as unknown as MapDoc["links"][number];
    if (typeof L.label === "string") link.label = L.label;
    else delete link.label;
    if (L.kind === "relation") link.kind = "relation";
    else if (treeParent.has(link.to)) link.kind = "relation";
    else {
      // 写了个别的 kind：按「没写」处理（原来就是不写 kind 这个字段）
      delete link.kind;
      treeParent.add(link.to);
    }
    // 只认布尔：缺省才是「按 kind 走默认」，别的值一律当没写
    if (typeof L.dashed === "boolean") link.dashed = L.dashed;
    else delete link.dashed;
    links.push(link);
  }

  return { nodes, links };
}
