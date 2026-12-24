/**
 * 清洗备份里的「空挖空卡」与失控星标，输出新备份文件（绝不改原文件）。
 *
 * 用法：
 *   node --experimental-strip-types --no-warnings scripts/clean-empty-cloze-backup.mjs \
 *     <输入.json> <输出.json> [清空星标的学科名 | AUTO]
 *
 * 规则（保守、答案原文不改字）：
 *   - 0 个全角洞的挖空卡：先尝试把里面明显的英文半角括号答案（非纯数字、≤20字）转成中文（），
 *     转出有真洞就保留为挖空卡；仍无洞才转为 basic 问答卡（question 原样保留，answer 一字不动）；
 *   - 星标清理：第 3 参给具体学科名 = 只清该学科；省略或写 AUTO = 只清「带星卡占比 ≥70%」的失控学科
 *     （正常分层打星的学科不动）；
 *   - 保留备份自带的 collapsed 折叠快照（自动剔除已不存在节点）；
 *   - 用项目自己的 normalizeDB / serializeExport 规范化与序列化，保证软件可直接导入。
 */
import fs from "node:fs";
import crypto from "node:crypto";
import { normalizeDB } from "../packages/core/src/model/normalize.ts";
import { countContent, serializeExport } from "../packages/core/src/model/export.ts";
import { applyCardRepairs, suggestFullWidthFromHalf, toBasicPatch } from "../packages/core/src/notes/repair.ts";
import { countHoles } from "../packages/core/src/cloze/parse.ts";

const [inputPath, outputPath, starModeArg] = process.argv.slice(2);
const starMode = starModeArg ?? "AUTO";
if (!inputPath || !outputPath) {
  console.error("用法: clean-empty-cloze-backup.mjs <输入.json> <输出.json> [清空星标的学科名|AUTO]");
  process.exit(2);
}
if (inputPath === outputPath) {
  console.error("拒绝原地覆盖：输入与输出路径必须不同。");
  process.exit(2);
}

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const beforeBytes = fs.readFileSync(inputPath);
const beforeHash = sha256(beforeBytes);

const raw = JSON.parse(beforeBytes.toString("utf8"));
const beforeDb = normalizeDB(raw);
const db = normalizeDB(JSON.parse(beforeBytes.toString("utf8")));

const report = [];
let totalHalfToCloze = 0;
let totalToBasic = 0;
let totalStarsCleared = 0;

for (const sid of db.subjectOrder) {
  const subject = db.subjects[sid];
  let cardsTotal = 0;
  let starsTotal = 0;
  for (const note of Object.values(subject.notes)) {
    for (const c of note.cards) {
      cardsTotal++;
      if (c.star) starsTotal++;
    }
  }
  const starRatio = cardsTotal > 0 ? starsTotal / cardsTotal : 0;
  const shouldResetStars =
    starMode === "AUTO" ? starRatio >= 0.7 : starMode !== "" && subject.name === starMode;

  let subjHalf = 0;
  let subjBasic = 0;
  let subjStars = 0;

  for (const note of Object.values(subject.notes)) {
    const ops = [];
    for (const c of note.cards) {
      if (c.type === "cloze" && countHoles(c.answer) === 0) {
        const fixedAnswer = suggestFullWidthFromHalf(c.answer);
        if (fixedAnswer !== null) {
          ops.push({ cardId: c.id, answer: fixedAnswer });
          subjHalf++;
        } else {
          const p = toBasicPatch(c);
          ops.push({ cardId: c.id, type: "basic", question: p.question, answer: p.answer });
          subjBasic++;
        }
      }
    }
    if (ops.length > 0) applyCardRepairs(note, ops);

    if (shouldResetStars) {
      const starOps = note.cards.filter((c) => c.star).map((c) => ({ cardId: c.id, clearStar: true }));
      subjStars += applyCardRepairs(note, starOps);
    }
  }

  totalHalfToCloze += subjHalf;
  totalToBasic += subjBasic;
  totalStarsCleared += subjStars;
  report.push(
    `${subject.name}: 半角括号救回挖空 ${subjHalf} 张，空挖空转问答 ${subjBasic} 张，` +
      `清星标 ${subjStars} 张（原带星占比 ${(starRatio * 100).toFixed(1)}%）`,
  );
}

const afterBytes = fs.readFileSync(inputPath);
if (sha256(afterBytes) !== beforeHash) {
  throw new Error("原文件被改动了，已中止写出！");
}

const collapsedSnapshot =
  raw && typeof raw.collapsed === "object" && raw.collapsed !== null ? raw.collapsed : {};
const text = serializeExport(db, collapsedSnapshot);
fs.writeFileSync(outputPath, text, "utf8");

const parsedBack = normalizeDB(JSON.parse(text));
console.log("原文件 SHA256 未变:", beforeHash.slice(0, 16));
console.log("内容计数 前 → 后:", countContent(beforeDb), "→", countContent(parsedBack));
console.log("折叠快照保留条数:", Object.keys(JSON.parse(text).collapsed || {}).length);
console.log(report.join("\n"));
console.log(
  `合计：半角救回挖空 ${totalHalfToCloze} 张，转问答 ${totalToBasic} 张，清星标 ${totalStarsCleared} 张`,
);
console.log("已写出新备份:", outputPath);
