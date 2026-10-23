package com.zszz.mindmap2;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

/**
 * 物理返回键：WebView 还有历史就先回退，没有才退出应用。
 *
 * 用 OnBackPressedCallback 而不是覆写 onBackPressed()：
 * androidx.activity 1.8 的 dispatcher 在没有 callback 时会跳过子类覆写，
 * 覆写并不可靠；callback 同时兼容 Android 13+ 的预测式返回手势。
 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 本地插件不在 npm 依赖里，得赶在 bridge 建起来之前登记
        registerPlugin(MmExportPlugin.class);
        super.onCreate(savedInstanceState);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView wv = (bridge != null) ? bridge.getWebView() : null;
                if (wv != null && wv.canGoBack()) {
                    wv.goBack();
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }
}
