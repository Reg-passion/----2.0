package com.zszz.mindmap2;

import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

/**
 * 物理返回键：先从页面里最上面那层浮层往下退一格，都没得退才退出应用。
 *
 * 用 OnBackPressedCallback 而不是覆写 onBackPressed()：
 * androidx.activity 1.8 的 dispatcher 在没有 callback 时会跳过子类覆写，
 * 覆写并不可靠；callback 同时兼容 Android 13+ 的预测式返回手势。
 */
public class MainActivity extends BridgeActivity {

    private OnBackPressedCallback backCallback;
    private boolean backInFlight = false;
    /** 页面没回话时的兜底：evaluateJavascript 的回调可能永远不来（页面卡死、WebView 被回收） */
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static final long BACK_TIMEOUT_MS = 3000L;
    private final Runnable backTimeout = new Runnable() {
        @Override
        public void run() {
            // 3 秒还没回话就解锁：否则 backInFlight 永远 true，
            // 返回键从此彻底不动（安卓侧兜底是「直接退出应用」）。
            backInFlight = false;
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Android 12+ 的启动图由这套 API 接管退出时机：不装的话系统会一直显示静态图，
        // 直到 WebView 真正画出第一帧（要等 bundle.js 下载解析完，冷启动体感最差的一段）。
        // 必须在 super.onCreate() 之前装，且主题已在 values-v31/styles.xml 里配好 postSplashScreenTheme。
        SplashScreen.installSplashScreen(this);
        // 本地插件不在 npm 依赖里，得赶在 bridge 建起来之前登记
        registerPlugin(MmExportPlugin.class);
        super.onCreate(savedInstanceState);

        backCallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (backInFlight) return;
                WebView wv = (bridge != null) ? bridge.getWebView() : null;
                if (wv == null) {
                    passThrough();
                    return;
                }
                // 抽屉/工作表/对话框都是 JS 里的临时态，原生看不见，只能问页面。
                // 页面没加载时 __mmBack 还不存在，表达式给 false，行为退回「直接退出」。
                backInFlight = true;
                mainHandler.removeCallbacks(backTimeout);
                mainHandler.postDelayed(backTimeout, BACK_TIMEOUT_MS);
                wv.evaluateJavascript("window.__mmBack?window.__mmBack():false", handled -> {
                    mainHandler.removeCallbacks(backTimeout);
                    backInFlight = false;
                    if ("true".equals(handled)) return;
                    // ★ 回调可能晚于 Activity / WebView 的销毁才到：这时候再碰 UI 会炸，
                    //   canGoBack() 也会在已销毁的 WebView 上抛异常。
                    //   WebView#isDestroyed() 是 API 30 才有的，compileSdk 34 下编译不过
                    //   （老设备上也没有）；Activity 的 isDestroyed() 已经覆盖销毁场景。
                    if (isFinishing() || isDestroyed()) return;
                    WebView cur = (bridge != null) ? bridge.getWebView() : null;
                    if (cur != null && cur.canGoBack()) {
                        cur.goBack();
                        return;
                    }
                    passThrough();
                });
            }
        };
        getOnBackPressedDispatcher().addCallback(this, backCallback);
    }

    /** 页面没消费这一下：先把自己摘掉再重放一次，让系统按默认行为处理（退出应用） */
    private void passThrough() {
        if (isFinishing() || isDestroyed()) return;
        backCallback.setEnabled(false);
        getOnBackPressedDispatcher().onBackPressed();
        backCallback.setEnabled(true);
    }

    @Override
    public void onDestroy() {
        // 别让超时回调活着：Activity 都没了，再去改 backInFlight 毫无意义
        mainHandler.removeCallbacks(backTimeout);
        super.onDestroy();
    }
}
