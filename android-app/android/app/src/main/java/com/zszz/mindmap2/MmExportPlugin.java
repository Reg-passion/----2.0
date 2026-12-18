package com.zszz.mindmap2;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/**
 * 导出备份的落盘通道。
 *
 * WebView 里没有「下载」这回事：不挂 DownloadListener 时点下载是静默失败，
 * 而 blob: URL 原生侧也读不到内容。所以由 JS 把整段文本交进来，这里写进公共「下载」目录。
 * Android 10 起走 MediaStore（无需权限）；更老的系统才退回直接写文件 + 存储权限。
 */
@CapacitorPlugin(
    name = "MmExport",
    permissions = {
        // 注解里不能引用本类稍后声明的常量，这里直接写别名，下面常量与它保持一致
        @Permission(alias = "downloads", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE })
    }
)
public class MmExportPlugin extends Plugin {

    private static final String WRITE_ALIAS = "downloads";
    /**
     * 超过这个「UTF-16 单元数」直接拒收。
     *
     * ★ 这里拦不住「过桥分配」——字符串已经穿过桥才到这行，分配早就发生了。
     *   真正拦得住的是 JS 侧过桥前的检查（exportFile.ts 的 MAX_EXPORT_UNITS，
     *   两边同一个数）；这行只是兜底，防止有人绕过 JS 直接调插件。
     *   按 UTF-8 算，中文/emoji 一个单元最多 3 字节 → 400 万单元 ≈ 12MB。
     */
    private static final int MAX_EXPORT_CHARS = 4 * 1024 * 1024;

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    /** 还没回结果的 call：插件销毁时统一 reject，别让页面的 Promise 永远悬着 */
    private final Set<PluginCall> pending = ConcurrentHashMap.newKeySet();
    /**
     * 等存储权限时先存下已校验的参数，回调里不再从桥对象重读一遍大字符串。
     *
     * ★ 按 call 分槽，不能用插件级的两个字段：两次导出并发时
     *   后一个会把前一个的参数冲掉，第一份文件写出的是第二次的内容。
     */
    private final Map<String, String[]> pendingExports = new ConcurrentHashMap<>();

    @PluginMethod
    public void saveJson(final PluginCall call) {
        final String name = safeName(call.getString("name", "复习数据.json"));
        final String text = call.getString("text");
        if (text == null || text.isEmpty()) {
            call.reject("没有内容可保存");
            return;
        }
        if (text.length() > MAX_EXPORT_CHARS) {
            call.reject("导出内容过大，已拒绝保存");
            return;
        }

        if (needsLegacyStoragePermission() && getPermissionState(WRITE_ALIAS) != PermissionState.GRANTED) {
            pendingExports.put(call.getCallbackId(), new String[] { name, text });
            requestPermissionForAlias(WRITE_ALIAS, call, "afterWritePermission");
            return;
        }

        writeText(call, name, text);
    }

    @PermissionCallback
    private void afterWritePermission(final PluginCall call) {
        if (call == null) return;
        final String[] slot = pendingExports.remove(call.getCallbackId());
        final String name = (slot == null || slot[0] == null) ? "复习数据.json" : slot[0];
        final String text = slot == null ? null : slot[1];
        if (getPermissionState(WRITE_ALIAS) != PermissionState.GRANTED) {
            call.reject("没给存储权限，写不进「下载」目录");
            return;
        }
        if (text == null || text.isEmpty()) {
            call.reject("没有内容可保存");
            return;
        }
        writeText(call, name, text);
    }

    private void writeText(final PluginCall call, final String name, final String text) {
        pending.add(call);
        try {
            io.execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        String written = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                            ? writeToMediaStore(name, text)
                            : writeToPublicDir(name, text);
                        if (!pending.remove(call)) return;
                        JSObject ret = new JSObject();
                        // 同名文件 MediaStore 会自动改名，所以回真实名字，别回请求的名字
                        ret.put("dir", "下载");
                        ret.put("name", written);
                        call.resolve(ret);
                    } catch (Throwable e) {
                        if (!pending.remove(call)) return;
                        // OutOfMemoryError 不属于 Exception，这里也要兜住并 reject，别让 Promise 永远悬着
                        String why = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                        call.reject(why);
                    }
                }
            });
        } catch (RejectedExecutionException e) {
            // 插件已销毁，线程池不再收任务：立刻 reject，别让 JS 侧一直等
            if (pending.remove(call)) call.reject("页面已关闭，导出已取消");
        }
    }

    /** 逐块把字符串编码成 UTF-8 写出，不先分配一份整串大小的 byte[] */
    private static void writeUtf8(OutputStream out, String text) throws Exception {
        Writer w = new OutputStreamWriter(out, StandardCharsets.UTF_8);
        w.write(text);
        w.flush();
    }

    private static boolean needsLegacyStoragePermission() {
        // 23 以下安装时授权，Capacitor 会直接报 GRANTED；29 起用 MediaStore，不碰权限
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && Build.VERSION.SDK_INT < Build.VERSION_CODES.Q;
    }

    private String writeToMediaStore(String name, String text) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, name);
        values.put(MediaStore.Downloads.MIME_TYPE, "application/json");
        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        values.put(MediaStore.Downloads.IS_PENDING, 1);

        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new Exception("系统拒绝在「下载」目录建文件");

        boolean committed = false;
        try {
            OutputStream out = resolver.openOutputStream(uri);
            if (out == null) throw new Exception("「下载」目录打不开");
            try {
                writeUtf8(out, text);
            } finally {
                out.close();
            }

            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            int updated = resolver.update(uri, done, null, null);
            if (updated == 0) throw new Exception("文件写入状态更新失败");
            committed = true;

            String shown = queryDisplayName(uri);
            return shown == null ? name : shown;
        } finally {
            if (!committed) {
                // 失败时清掉 pending 行，否则会留下一条文件管理器里看不见、删不掉的僵尸记录
                try {
                    resolver.delete(uri, null, null);
                } catch (Exception ignored) {
                    // 清理失败不盖住原始异常
                }
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
        pendingExports.clear();
        // 已排队 / 正在跑的导出逐个 settle，别让页面的 Promise 永远悬着
        for (PluginCall call : new ArrayList<>(pending)) {
            if (pending.remove(call)) {
                try {
                    call.reject("页面已关闭，导出已取消");
                } catch (Exception ignored) {
                    // 回调桥已经拆了就不管了
                }
            }
        }
        super.handleOnDestroy();
    }

    private String writeToPublicDir(String name, String text) throws Exception {
        File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("「下载」目录不存在且建不出来");
        File file = new File(dir, name);
        FileOutputStream out = new FileOutputStream(file);
        try {
            writeUtf8(out, text);
        } finally {
            out.close();
        }
        // 让文件管理器 / 系统下载列表立刻看得见
        MediaScannerConnection.scanFile(getContext(), new String[] { file.getAbsolutePath() }, new String[] { "application/json" }, null);
        return name;
    }

    private String queryDisplayName(Uri uri) {
        Cursor cursor = null;
        try {
            cursor = getContext().getContentResolver().query(uri, new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null);
            if (cursor != null && cursor.moveToFirst()) return cursor.getString(0);
        } catch (Exception ignored) {
            // 叫不出真实名字就用请求的名字，不值得为这点事报错
        } finally {
            if (cursor != null) cursor.close();
        }
        return null;
    }

    /** 名字是 JS 传进来的，去掉一切能越目录的字符 */
    private static String safeName(String raw) {
        String name = raw == null ? "" : raw.trim();
        name = name.replaceAll("[/\\\\\\p{Cntrl}:*?\"<>|]", "_");
        if (name.isEmpty()) name = "复习数据.json";
        if (!name.toLowerCase().endsWith(".json")) name = name + ".json";
        return name;
    }
}
