import { KEYS, createDebouncedSaver, loadJSON, saveJSON, type StorageLike } from "./persist.ts";

/** 内存版 storage，模拟 localStorage */
function memStorage(initial: Record<string, string> = {}): StorageLike & { dump(): Record<string, string> } {
  const data = { ...initial };
  return {
    getItem: (k) => (k in data ? data[k]! : null),
    setItem: (k, v) => {
      data[k] = v;
    },
    removeItem: (k) => {
      delete data[k];
    },
    keys: () => Object.keys(data),
    dump: () => ({ ...data }),
  };
}

describe("loadJSON", () => {
  it("没有数据时返回 ok + null", () => {
    const r = loadJSON(memStorage(), KEYS.db);
    expect(r.ok).toBe(true);
    expect(r.value).toBe(null);
    expect(r.absent).toBe(true);
    expect(r.parsedNull).toBeUndefined();
  });

  it("存档是 JSON 字面量 null：标 parsedNull，不与没有存档混为一谈", () => {
    const s = memStorage({ [KEYS.db]: "null" });
    const r = loadJSON(s, KEYS.db);
    expect(r.ok).toBe(true);
    expect(r.value).toBe(null);
    expect(r.parsedNull).toBe(true);
    expect(r.absent).toBeUndefined();
  });

  it("正常解析", () => {
    const s = memStorage({ [KEYS.db]: JSON.stringify({ a: 1 }) });
    const r = loadJSON<{ a: number }>(s, KEYS.db);
    expect(r.ok).toBe(true);
    expect(r.value!.a).toBe(1);
  });

  it("坏存档：留底到 broken 键", () => {
    const s = memStorage({ [KEYS.db]: "{不是合法 JSON" });
    const r = loadJSON(s, KEYS.db);
    expect(r.ok).toBe(false);
    expect(r.backupKey).toBeDefined();
    // 原始字节被保存下来了
    const dump = s.dump();
    expect(dump[r.backupKey!]).toBe("{不是合法 JSON");
  });

  it("坏存档时新数据键不被破坏（留底后原键还在）", () => {
    const s = memStorage({ [KEYS.db]: "坏数据" });
    loadJSON(s, KEYS.db);
    expect(s.dump()[KEYS.db]).toBe("坏数据");
  });

  it("留底只留最近三份（同一份坏档反复启动不把配额吃光）", () => {
    const s = memStorage({
      [KEYS.db]: "坏数据",
      [`${KEYS.db}.broken-111`]: "上一次启动的留底",
      [`${KEYS.db}.broken-222`]: "再上一次的留底",
    });
    const r = loadJSON(s, KEYS.db);
    const backups = Object.keys(s.dump()).filter((k) => k.startsWith(`${KEYS.db}.broken-`));
    // 三份（含新写的）都在：只留一份的话，连续两次坏档就把第一次的原始字节删掉了
    expect(backups).toHaveLength(3);
    expect(backups).toContain(r.backupKey!);
    expect(s.dump()[r.backupKey!]).toBe("坏数据");
    // 别的键不受牵连
    expect(s.dump()[KEYS.view]).toBeUndefined();
  });

  it("留底超过三份时删最旧的（最先坏的那份原始字节不能被清掉）", () => {
    const s = memStorage({
      [KEYS.db]: "坏数据",
      [`${KEYS.db}.broken-111`]: "最老的一份",
      [`${KEYS.db}.broken-222`]: "第二老",
      [`${KEYS.db}.broken-333`]: "第三老",
      [`${KEYS.db}.broken-444`]: "第四老",
    });
    const r = loadJSON(s, KEYS.db);
    const backups = Object.keys(s.dump()).filter((k) => k.startsWith(`${KEYS.db}.broken-`));
    expect(backups).toHaveLength(3);
    expect(s.dump()[`${KEYS.db}.broken-111`]).toBeUndefined();
    expect(s.dump()[`${KEYS.db}.broken-222`]).toBeUndefined();
    expect(s.dump()[`${KEYS.db}.broken-333`]).toBe("第三老");
    expect(s.dump()[r.backupKey!]).toBe("坏数据");
  });

  it("留底先写新底再清旧底：旧底删除发生在新底写入之后", () => {
    const ops: string[] = [];
    const data: Record<string, string> = {
      [KEYS.db]: "坏数据",
      [`${KEYS.db}.broken-111`]: "旧底一",
      [`${KEYS.db}.broken-222`]: "旧底二",
      [`${KEYS.db}.broken-333`]: "旧底三",
    };
    const s: StorageLike = {
      getItem: (k) => data[k] ?? null,
      setItem: (k, v) => {
        ops.push(`set:${k}`);
        data[k] = v;
      },
      removeItem: (k) => {
        ops.push(`remove:${k}`);
        delete data[k];
      },
      keys: () => Object.keys(data),
    };

    const r = loadJSON(s, KEYS.db);

    expect(ops[0]).toContain("set:");
    expect(ops[0]).toContain(".broken-");
    // 新底落盘之后才轮到清旧底
    expect(ops.findIndex((op) => op.includes(".broken-") && op.startsWith("set:"))).toBe(0);
    expect(ops.findIndex((op) => op.startsWith("remove:"))).toBeGreaterThan(0);
    // 删的是最旧的那一份
    expect(data[`${KEYS.db}.broken-111`]).toBeUndefined();
    expect(data[`${KEYS.db}.broken-222`]).toBe("旧底二");
    expect(data[r.backupKey!]).toBe("坏数据");
  });

  it("新底写不进去时旧底还在（配额满也不能两头落空）", () => {
    const data: Record<string, string> = {
      [KEYS.db]: "坏数据",
      [`${KEYS.db}.broken-111`]: "上一次的底",
    };
    const s: StorageLike = {
      getItem: (k) => data[k] ?? null,
      setItem: (k, v) => {
        if (k.startsWith(`${KEYS.db}.broken-`)) throw new Error("QuotaExceededError");
        data[k] = v;
      },
      removeItem: (k) => {
        delete data[k];
      },
      keys: () => Object.keys(data),
    };

    const r = loadJSON(s, KEYS.db);

    expect(r.ok).toBe(false);
    expect(r.error).toContain("留底也写不进去");
    // ★ 关键：不能先把唯一一份旧底删了再发现写不进去
    expect(data[`${KEYS.db}.broken-111`]).toBe("上一次的底");
  });

  it("留底不清别的键（只扫这一个键的 broken 前缀）", () => {
    const s = memStorage({
      [KEYS.db]: "坏数据",
      [`${KEYS.view}.broken-111`]: "视图键的留底",
    });
    loadJSON(s, KEYS.db);
    expect(s.dump()[`${KEYS.view}.broken-111`]).toBe("视图键的留底");
  });

  it("读取抛错时返回失败", () => {
    const s: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {},
      removeItem: () => {},
    };
    const r = loadJSON(s, KEYS.db);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("SecurityError");
  });
});

describe("saveJSON", () => {
  it("写入并能读回", () => {
    const s = memStorage();
    saveJSON(s, KEYS.db, { x: 1 });
    expect(loadJSON<{ x: number }>(s, KEYS.db).value!.x).toBe(1);
  });

  it("写入失败会抛错（由调用方处理）", () => {
    const s: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
    };
    let threw = false;
    try {
      saveJSON(s, KEYS.db, {});
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });
});

describe("createDebouncedSaver", () => {
  it("schedule 后 isDirty 为 true", () => {
    const saver = createDebouncedSaver(() => {}, 1000);
    saver.schedule("db");
    expect(saver.isDirty()).toBe(true);
    saver.dispose();
  });

  it("flush 立刻保存并清除 dirty", () => {
    let saved = 0;
    const saver = createDebouncedSaver(() => saved++, 1000);
    saver.schedule("db");
    saver.flush();
    expect(saved).toBe(1);
    expect(saver.isDirty()).toBe(false);
    saver.dispose();
  });

  it("保存失败时保持 dirty（下次能重试）", () => {
    let attempts = 0;
    const saver = createDebouncedSaver(
      () => {
        attempts++;
        throw new Error("失败");
      },
      1000,
      60_000, // 重试间隔拉长，测试期间不会真的触发
    );
    saver.schedule("db");
    saver.flush();
    expect(attempts).toBe(1);
    // ★ 关键：失败后依然是 dirty，不能假装成功
    expect(saver.isDirty()).toBe(true);
    saver.dispose(); // 清掉重试定时器，否则进程不退出
  });

  it("成功后 dirty 清除", () => {
    const saver = createDebouncedSaver(() => {}, 1000);
    saver.schedule("db");
    saver.flush();
    expect(saver.isDirty()).toBe(false);
    saver.dispose();
  });

  it("dispose 之后不再保存", () => {
    let saved = 0;
    const saver = createDebouncedSaver(() => saved++, 1000);
    saver.schedule("db");
    saver.dispose();
    saver.flush();
    expect(saved).toBe(0);
  });
});
