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
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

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

    private final ExecutorService io = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void saveJson(final PluginCall call) {
        final String name = safeName(call.getString("name", "复习数据.json"));
        final String text = call.getString("text");
        if (text == null || text.isEmpty()) {
            call.reject("没有内容可保存");
            return;
        }

        if (needsLegacyStoragePermission() && getPermissionState(WRITE_ALIAS) != PermissionState.GRANTED) {
            requestPermissionForAlias(WRITE_ALIAS, call, "afterWritePermission");
            return;
        }

        writeText(call, name, text);
    }

    @PermissionCallback
    private void afterWritePermission(final PluginCall call) {
        if (call == null) return;
        if (getPermissionState(WRITE_ALIAS) != PermissionState.GRANTED) {
            call.reject("没给存储权限，写不进「下载」目录");
            return;
        }
        final String name = safeName(call.getString("name", "复习数据.json"));
        final String text = call.getString("text");
        if (text == null || text.isEmpty()) {
            call.reject("没有内容可保存");
            return;
        }
        writeText(call, name, text);
    }

    private void writeText(final PluginCall call, final String name, final String text) {
        io.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    String written = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? writeToMediaStore(name, text)
                        : writeToPublicDir(name, text);
                    JSObject ret = new JSObject();
                    // 同名文件 MediaStore 会自动改名，所以回真实名字，别回请求的名字
                    ret.put("dir", "下载");
                    ret.put("name", written);
                    call.resolve(ret);
                } catch (Exception e) {
                    String why = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                    call.reject(why);
                }
            }
        });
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

        OutputStream out = resolver.openOutputStream(uri);
        if (out == null) throw new Exception("「下载」目录打不开");
        try {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.flush();
        } finally {
            out.close();
        }

        values.clear();
        values.put(MediaStore.Downloads.IS_PENDING, 0);
        resolver.update(uri, values, null, null);

        String shown = queryDisplayName(uri);
        return shown == null ? name : shown;
    }

    private String writeToPublicDir(String name, String text) throws Exception {
        File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("「下载」目录不存在且建不出来");
        File file = new File(dir, name);
        FileOutputStream out = new FileOutputStream(file);
        try {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.flush();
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
