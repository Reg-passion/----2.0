import { countSkeletonHides, evaluateSwipeGesture, findSkeletonHides, isCircleGesture, isCurvingStrokePrefix, normalizeSkeletonAnswer, parseSkeletonAnswer, stripSkeletonHides, type Pt } from "./skeletonAnswer.ts";
import { normalizeNote } from "../model/normalize/notes.ts";
import { removeCard } from "./notes.ts";

function circlePts(r: number, steps: number, clockwise: boolean): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2 * (clockwise ? 1 : -1);
    out.push({ x: 100 + Math.cos(a) * r, y: 100 + Math.sin(a) * r });
  }
  return out;
}

describe("骨架纯原文解析", () => {
  it("少于 2 个①编号行不启用骨架模式", () => {
    expect(parseSkeletonAnswer("只有一行①开头")).toBe(null);
    expect(parseSkeletonAnswer("普通答案第一行\n普通第二行")).toBe(null);
  });

  it("拆出总起与得分句；旧写法里紧跟要点的补充行规整成句尾隐藏段", () => {
    const ans = "总起一句。\n① 第一句得分【词一】。\n补充一第一行\n补充一第二行\n②第二句得分【词二】。\n③第三句得分。\n它的补充。";
    const p = parseSkeletonAnswer(ans)!;
    expect(p.preamble).toEqual(["总起一句。"]);
    expect(p.points.length).toBe(3);
    expect(p.points[0]!.num).toBe("①");
    expect(p.points[0]!.text).toBe("第一句得分【词一】。 〖补充一第一行 补充一第二行〗");
    expect(p.points[1]!.text).toBe("第二句得分【词二】。");
    expect(p.points[2]!.text).toBe("第三句得分。 〖它的补充。〗");
    expect(countSkeletonHides(p)).toBe(2);
  });

  it("新写法：句内 〖…〗 是不限长度的隐藏段，strip 去整段，normalize 幂等", () => {
    const long = "长".repeat(80);
    const ans = "总起。\n① 第一句〖" + long + "〗收尾。\n② 第二句。";
    const p = parseSkeletonAnswer(ans)!;
    expect(p.points[0]!.text).toBe("第一句〖" + long + "〗收尾。");
    expect(findSkeletonHides(p.points[0]!.text).length).toBe(1);
    expect(findSkeletonHides(p.points[0]!.text)[0]!.text).toBe(long);
    expect(stripSkeletonHides(p.points[0]!.text)).toBe("第一句收尾。");
    expect(countSkeletonHides(p)).toBe(1);
    // 新写法里没有「不带编号的行」，normalize 后原样（幂等）
    expect(normalizeSkeletonAnswer(ans)).toBe(ans);
    // 内容全是空白的 〖〗 不算隐藏段
    expect(findSkeletonHides("甲〖   〗乙").length).toBe(0);
  });
});

describe("背诵手势判定", () => {
  it("顺时针/逆时针画圈都识别为圆圈", () => {
    expect(isCircleGesture(circlePts(40, 40, true))).toBe(true);
    expect(isCircleGesture(circlePts(45, 32, false))).toBe(true);
  });

  it("直线滚动长文、横向左滑、来回划线都不算圆圈", () => {
    const vScroll: Pt[] = Array.from({ length: 20 }, (_, i) => ({ x: 100, y: 50 + i * 15 }));
    expect(isCircleGesture(vScroll)).toBe(false);
    const hSwipe: Pt[] = Array.from({ length: 20 }, (_, i) => ({ x: 200 - i * 10, y: 100 + (i % 2) }));
    expect(isCircleGesture(hSwipe)).toBe(false);
    const backAndForth: Pt[] = [];
    for (let i = 0; i < 30; i++) {
      backAndForth.push({ x: 80 + (i % 2 === 0 ? 0 : 50), y: 100 + i * 0.5 });
    }
    expect(isCircleGesture(backAndForth)).toBe(false);
    // 未闭合的大半圈（张开太大）也不误判
    const arc: Pt[] = Array.from({ length: 30 }, (_, i) => ({ x: 50 + Math.cos(i * 0.05) * 40, y: 50 + Math.sin(i * 0.05) * 40 }));
    expect(isCircleGesture(arc)).toBe(false);
  });

  it("左滑/右滑阈值与方向锁", () => {
    expect(evaluateSwipeGesture(250, 200, 60, 205, 180, 360)).toBe("left");
    expect(evaluateSwipeGesture(60, 200, 230, 210, 400, 360)).toBe("right");
    expect(evaluateSwipeGesture(200, 200, 150, 350, 150, 360)).toBe(null); // 竖向为主
    expect(evaluateSwipeGesture(200, 200, 175, 205, 100, 360)).toBe(null); // 位移太短太慢
  });
});

describe("Note.cardMaps 规范化与随卡清理", () => {
  it("只保留存活卡的小导图并剔除悬空连线；removeCard 连带清理", () => {
    const note = normalizeNote("n1", {
      title: "测试",
      cards: [
        { id: "c1", question: "q1", answer: "a1" },
        { id: "c2", question: "q2", answer: "a2" },
      ],
      cardMaps: {
        c1: {
          nodes: [{ id: "n0", text: "中心", x: 0, y: 0 }, { id: "n1", text: "枝一", x: 100, y: 0 }],
          links: [{ from: "n0", to: "n1" }, { from: "n0", to: "ghost" }],
        },
        goneCard: { nodes: [{ id: "x", text: "孤儿", x: 0, y: 0 }], links: [] },
      },
    })!;
    expect(note.cardMaps).toBeDefined();
    expect(Object.keys(note.cardMaps!)).toEqual(["c1"]);
    expect(note.cardMaps!["c1"]!.links).toHaveLength(1);
    removeCard(note, "c1");
    expect(note.cardMaps).toBeUndefined();
  });
});


describe("isCurvingStrokePrefix 画圈前段弧线识别", () => {
  it("圆弧起步约 60° 即识别为弧线，直线竖滑不误判", () => {
    const arc: Pt[] = [];
    for (let i = 0; i <= 10; i++) {
      const a = (i / 10) * (Math.PI / 3);
      arc.push({ x: 100 + Math.cos(a) * 40, y: 100 + Math.sin(a) * 40 });
    }
    expect(isCurvingStrokePrefix(arc)).toBe(true);
    const straight: Pt[] = Array.from({ length: 10 }, (_, i) => ({ x: 100, y: 100 + i * 12 }));
    expect(isCurvingStrokePrefix(straight)).toBe(false);
  });
});
