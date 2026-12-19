/**
 * 数据规范化 normalizeDB
 *
 * 统一入口：具体拆分在 ./normalize/ 下，各层只回答一个问题。
 * 调用方继续从这里 import，路径和导出的名字保持不变。
 *
 * 核心原则（原版踩坑换来的）：
 *   ★ 「只补字段、不删字段」—— 新增字段可以自由穿过。
 *   ★ 坐标必须规整成有限数字：外部数据里 x 写成 "abc" 会让后面的几何计算
 *     变成字符串拼接、toFixed 抛 TypeError，而连线渲染是渲染的倒数第二步，
 *     一抛就整图连线不画、缩放/遮字也不生效（不是丢一张卡，是整张图残废）。
 *   ★ x 缺字段会得到 "undefinedpx"（无效 CSS），那些卡全叠在原点。
 *   ★ 悬空引用（child / note 指向已删文件）要清洗，否则点进去就崩。
 *   ★ 父子连线一张卡只留一个爹，多出来的降级成关系线 —— 否则层级/折叠/排版
 *     各认各的第一个父节点，界面上却画着一片实线，看着都能折其实只有一个是真的。
 */

import { sameCard } from "./cardIdentity.ts";
import {
  isUnsafeKey,
  MAX_TAGS_PER_NODE,
  MAX_TAG_LEN,
  splitTags,
} from "./normalize/common.ts";
import { normalizeCards } from "./normalize/notes.ts";
import {
  isDBLike,
  isFutureVersion,
  normalizeDB,
  normalizeSettings,
  normalizeViewState,
  pruneViewCollapsed,
} from "./normalize/db.ts";

export {
  sameCard,
  MAX_TAGS_PER_NODE,
  MAX_TAG_LEN,
  splitTags,
  normalizeCards,
  isDBLike,
  isFutureVersion,
  normalizeDB,
  normalizeSettings,
  normalizeViewState,
  pruneViewCollapsed,
};

/**
 * 收集旧数据里的折叠点
 *
 * 折叠态在 2.0 属于视图态，不能进内容库；旧备份却把它写在节点上。
 * 导入时先捞出来，交给 ViewState.collapsed，否则整棵树会全部展开。
 */
export function collectLegacyCollapsed(input: unknown): Record<string, true> {
  const out: Record<string, true> = {};
  if (input == null || typeof input !== "object") return out;

  const subjects = (input as Record<string, unknown>).subjects;
  if (subjects == null || typeof subjects !== "object") return out;

  const scanMap = (map: unknown): void => {
    if (map == null || typeof map !== "object") return;
    const nodes = (map as Record<string, unknown>).nodes;
    if (!Array.isArray(nodes)) return;
    for (const item of nodes) {
      if (item == null || typeof item !== "object") continue;
      const n = item as Record<string, unknown>;
      // 只看 isCollapsed，不要求 foldable：
      // 折叠判定早就统一看「有没有孩子」（collapse.ts 的 isFoldedIn），foldable 只是个
      // 老版本的兼容标记。有些旧档把折叠写上了却没带 foldable，要求它就等于把折叠态丢了。
      if (n.isCollapsed && typeof n.id === "string" && !isUnsafeKey(n.id)) {
        out[n.id] = true;
      }
    }
  };

  const scanChapter = (chapter: unknown, legacy: boolean): void => {
    if (chapter == null || typeof chapter !== "object") return;
    const c = chapter as Record<string, unknown>;

    if (legacy) {
      scanMap(c.canvas);
      if (c.files != null && typeof c.files === "object") {
        for (const file of Object.values(c.files)) {
          if (file != null && typeof file === "object") {
            scanMap((file as Record<string, unknown>).canvas);
          }
        }
      }
      return;
    }

    scanMap(c.map);
    if (c.subMaps != null && typeof c.subMaps === "object") {
      for (const sub of Object.values(c.subMaps)) scanMap(sub);
    }
  };

  for (const subject of Object.values(subjects)) {
    if (subject == null || typeof subject !== "object") continue;
    const s = subject as Record<string, unknown>;
    if (s.chapters != null && typeof s.chapters === "object") {
      for (const chapter of Object.values(s.chapters)) scanChapter(chapter, false);
    } else {
      for (const [key, chapter] of Object.entries(s)) {
        if (!key.startsWith("_")) scanChapter(chapter, true);
      }
    }
  }

  return out;
}

/**
 * 读本机备份里的折叠快照
 *
 * 2.0 导出的 json 在顶层多带一个 collapsed（内容库里没有它）。
 * 导入时同样要捞出来交给视图态，否则导过去的图会满屏展开。
 */
export function collectExportCollapsed(input: unknown): Record<string, true> {
  const out: Record<string, true> = {};
  if (input == null || typeof input !== "object") return out;

  const raw = (input as Record<string, unknown>).collapsed;
  if (raw == null || typeof raw !== "object") return out;

  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value && !isUnsafeKey(id)) out[id] = true;
  }
  return out;
}
