# ProGuard / R8 规则（release 构建用）
#
# ★ 现状：app/build.gradle 里 release 仍是 minifyEnabled false，这份规则暂时不生效。
#   开之前必须先能跑通 `./gradlew assembleRelease` 并真机验证，见文件末尾的清单。
#
# 为什么现在就要写全：Capacitor 的插件是靠反射注册的（@CapacitorPlugin / @PluginMethod），
# R8 看不见这些反射调用，会把它们当死代码裁掉。裁剪之后的表现不是崩溃，是
# 「JS 调 MmExport.saveJson 永远没回调」——本地导出备份会静默失效，最难查的一类故障。

# ── Capacitor 本体 ───────────────────────────────────────────
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep class * extends com.getcapacitor.Plugin { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}
-keep class com.getcapacitor.annotation.** { *; }

# ── 本地插件：导出备份落盘（MmExportPlugin）───────────────
# registerPlugin(MmExportPlugin.class) 是直接引用，类本身不会被裁；
# 但方法靠反射找，必须显式留住。
-keep class com.zszz.mindmap2.MmExportPlugin { *; }

# ── WebView 桥 ──────────────────────────────────────────────
# 页面里没有 @JavascriptInterface 直接暴露的方法（返回键走 evaluateJavascript），
# 但 BridgeActivity / WebView 的 JS 桥是 Capacitor 内部用的，上面的包级 keep 已覆盖。
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# ── 崩溃栈可读 ──────────────────────────────────────────────
# 开 minify 后默认会丢行号；这个应用没有上传 mapping 的链路，留着行号方便用户贴日志。
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# ── 打开 minify 前必须逐项过一遍 ─────────────────────────────
#   1. ./gradlew assembleRelease --offline 能出包（依赖要先进 .gradle-home 缓存）
#   2. 装到真机，冷启动、进出复习模式、双指缩放、单指平移
#   3. 设置里点「导出备份」→ 下载目录里真的出现 .json（这条专门验 MmExportPlugin 没被裁）
#   4. 按物理返回键：先关抽屉/弹层，再退出应用
#   5. apkanalyzer 或 unzip 看 classes.dex 体积，确认确实变小了（否则白担风险）
