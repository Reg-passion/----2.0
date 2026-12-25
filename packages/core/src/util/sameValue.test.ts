import { sameValue } from "./sameValue.ts";

describe("sameValue 深比较（mutateDB 空操作判定）", () => {
  it("原始值与引用相等的对象直接判同", () => {
    expect(sameValue(1, 1)).toBe(true);
    expect(sameValue("a", "b")).toBe(false);
    expect(sameValue(null, null)).toBe(true);
    expect(sameValue(null, {})).toBe(false);
    const o = { a: 1 };
    expect(sameValue(o, o)).toBe(true);
  });

  it("数组长度或顺序不同判不同，内容逐项相同判同", () => {
    expect(sameValue([1, 2, 3], [1, 2, 3])).toBe(true);
    expect(sameValue([1, 2, 3], [1, 3, 2])).toBe(false);
    expect(sameValue([1], [1, 2])).toBe(false);
  });

  it("嵌套对象：键数不同或子字段不同判不同，缺自有属性不拿原型链凑数", () => {
    expect(sameValue({ a: { b: [1, { c: "x" }] } }, { a: { b: [1, { c: "x" }] } })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameValue({ a: 1, b: 2 }, { a: 1 })).toBe(false);
    expect(sameValue({ a: { b: 2 } }, { a: { b: 3 } })).toBe(false);
    // __proto__ 不会作为 Object.keys 的自有键漏进来；constructor 作为显式自有键比较
    const a = Object.create(null);
    a.x = 1;
    expect(sameValue(a, { x: 1 })).toBe(true);
  });

  it("闭包/函数引用不同时判不同（不误判内容库以外对象）", () => {
    expect(sameValue(() => 1, () => 1)).toBe(false);
    expect(sameValue(undefined, null)).toBe(false);
  });
});
