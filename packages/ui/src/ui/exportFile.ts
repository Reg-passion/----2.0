/**
 * 把文本落成文件 / 送进剪贴板
 *
 * 浏览器里 blob + `<a download>` 就够了。安卓 WebView（Capacitor）没有下载通道：
 * 不给 DownloadListener 时点下载是**静默失败**，用户只会以为功能坏了。
 * 所以先看原生插件 MmExport 能不能直接写进「下载」，写不了再由调用方退回复制。
 */

export type SaveOutcome =
  | { ok: true; where: string; name?: string }
  | { ok: false; reason: string };

interface SaveJsonRequest {
  name: string;
  text: string;
}

/** dir = 目录名（手机上的「下载」），name = 实际落盘文件名（重名时系统会改名） */
interface SavedFile {
  dir?: string;
  name?: string;
}

interface NativeExporter {
  saveJson(req: SaveJsonRequest): Promise<SavedFile>;
}

/**
 * 注入脚本只提供到 isNativePlatform / toNative 这一层
 *
 * 本项目没把 @capacitor/core 打进 web 资源，所以 window.Capacitor 上**没有** Plugins
 * 注册表也没有 getPlugin 代理；能用的就是 toNative(pluginId, method, options, callbacks)。
 */
interface CapacitorGlobal {
  isNativePlatform?(): boolean;
  getPlugin?(name: string): NativeExporter | null;
  toNative?(
    pluginId: string,
    method: string,
    options: Record<string, unknown>,
    callbacks: { resolve: (value: unknown) => void; reject: (err: unknown) => void },
  ): string | null;
}

function nativeExporter(): NativeExporter | null {
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;

  if (cap.getPlugin) {
    try {
      const proxy = cap.getPlugin("MmExport");
      if (proxy) return proxy;
    } catch {
      // 没有 JS 代理，走 toNative
    }
  }

  const toNative = cap.toNative;
  if (!toNative) return null;
  return {
    saveJson: (req) =>
      new Promise((resolve, reject) => {
        const callbackId = toNative(
          "MmExport",
          "saveJson",
          { name: req.name, text: req.text },
          {
            resolve: (value) => resolve((value ?? {}) as SavedFile),
            reject: (err) => reject(err instanceof Error ? err : new Error(reasonOf(err))),
          },
        );
        // 原生侧没这个插件时 toNative 只 warn 并返回 null，不挂住调用
        if (callbackId === null) reject(new Error("APK 内没有落盘通道"));
      }),
  };
}

function reasonOf(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === "string" && e) return e;
  const msg = (e as { message?: unknown } | null)?.message;
  return typeof msg === "string" && msg ? msg : "未知原因";
}

/** 存一个文本文件；失败时给出能直接展示给用户的原因 */
export async function saveTextFile(
  name: string,
  text: string,
  mime = "application/json",
): Promise<SaveOutcome> {
  const native = nativeExporter();
  if (native) {
    try {
      const res = await native.saveJson({ name, text });
      return { ok: true, where: `手机「${res.dir ?? "下载"}」文件夹`, name: res.name };
    } catch (e) {
      return { ok: false, reason: `手机保存没成：${reasonOf(e)}` };
    }
  }

  try {
    const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.rel = "noopener";
    document.body.append(a);
    a.click();
    a.remove();
    // 立刻 revoke 会让部分浏览器拿到空文件
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return { ok: true, where: "浏览器「下载」文件夹", name };
  } catch (e) {
    return { ok: false, reason: `浏览器没让下载：${reasonOf(e)}` };
  }
}

/**
 * 复制到剪贴板
 *
 * 异步 Clipboard API 要求安全上下文，WebView 里常常直接 reject；
 * 退回 execCommand + 离屏 textarea，老宿主也能复制走。
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 继续退
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("autocapitalize", "off");
    ta.setAttribute("autocomplete", "off");
    ta.setAttribute("spellcheck", "false");
    ta.style.position = "fixed";
    ta.style.top = "-2000px";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.focus();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
