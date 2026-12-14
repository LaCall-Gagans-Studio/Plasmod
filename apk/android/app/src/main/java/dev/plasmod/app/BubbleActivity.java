package dev.plasmod.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;

/**
 * バブル（ほかのアプリの上に浮かぶ丸）を押したときの小さな窓。VPS の #/bubble/<agent>/<session> を開き、
 * そのセッションの話を読んで返せる。右上の矢印（PlasmodBubble.openApp）でアプリ本体に同じセッションを開く。
 * 本人の確認はアプリ本体と同じ Tailscale。
 */
public class BubbleActivity extends AppCompatActivity {
    private static final int REQUEST_FILE = 4201;
    private WebView web;
    private SpeechBridge speech;
    private ValueCallback<Uri[]> picking;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String server = Prefs.server(this);
        if (server == null) {
            TextView t = new TextView(this);
            t.setPadding(48, 48, 48, 48);
            t.setText("アプリを一度開いて、VPS につないでください");
            setContentView(t);
            return;
        }
        web = new WebView(this);
        web.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String url = r.getUrl().toString();
                if (url.startsWith(server)) return false;
                // VPS の外のリンクは、ふつうのブラウザで開く
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (Exception ignored) {
                    // 開けるアプリが無い
                }
                return true;
            }
        });
        // 入力欄の「写真・ファイルを添える」
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picking != null) picking.onReceiveValue(null);
                picking = cb;
                try {
                    startActivityForResult(p.createIntent(), REQUEST_FILE);
                    return true;
                } catch (Exception e) {
                    picking = null;
                    return false;
                }
            }
        });
        speech = new SpeechBridge(this, web);
        web.addJavascriptInterface(speech, "HermesSpeechNative");
        web.addJavascriptInterface(new Object() {
            /** アプリ本体で開く（#/session/… など、アプリの中の行き先だけ） */
            @JavascriptInterface
            public void openApp(String path) {
                if (path == null || !path.startsWith("#/")) return;
                Intent i = new Intent(BubbleActivity.this, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(NotifyService.EXTRA_PATH, path);
                runOnUiThread(() -> startActivity(i));
            }

            /** 窓の中で開いているセッション（#/bubble/…）。窓が開いている間、そのセッションへの返事は通知し直さない */
            @JavascriptInterface
            public void viewing(String hash) {
                Bubbles.bubbleViewing = hash == null ? "" : hash;
            }
        }, "PlasmodBubble");
        setContentView(web);
        load(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        load(intent);
    }

    private void load(Intent intent) {
        if (web == null) return;
        String path = intent == null ? null : intent.getStringExtra(NotifyService.EXTRA_PATH);
        if (path == null || !path.startsWith("#/bubble/")) return;
        // 画面が読み込まれて知らせてくる前から、開く先を「見ている」にしておく
        Bubbles.bubbleViewing = path;
        web.loadUrl(Prefs.server(this) + "/" + path);
    }

    /** 窓を開いて見たか（開いたまま丸を消すと窓ごと消えるので、たたんだときに消す） */
    private boolean viewed;

    @Override
    protected void onResume() {
        super.onResume();
        viewed = true;
        Bubbles.bubbleVisible = true;
        // 別のセッションの窓から戻ったときも、この窓の行き先にそろえる
        String url = web == null ? null : web.getUrl();
        if (url != null && url.contains("#/bubble/")) Bubbles.bubbleViewing = url.substring(url.indexOf('#'));
    }

    /** 窓をたたんだ・隠れた: もう見ていない */
    @Override
    protected void onPause() {
        super.onPause();
        Bubbles.bubbleVisible = false;
    }

    /** 窓をたたんだ（丸に戻した）とき: 見たセッションの丸を消す。窓の中で別のセッションに移っていたらそちらも */
    @Override
    protected void onStop() {
        super.onStop();
        if (!viewed || isChangingConfigurations()) return;
        viewed = false;
        Intent i = getIntent();
        Bubbles.seen(this, i == null ? null : i.getStringExtra(NotifyService.EXTRA_PATH));
        if (web != null) Bubbles.seen(this, web.getUrl());
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_FILE && picking != null) {
            picking.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            picking = null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == SpeechBridge.REQUEST_MIC && speech != null) {
            speech.onPermission(results.length > 0 && results[0] == android.content.pm.PackageManager.PERMISSION_GRANTED);
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (speech != null) speech.destroy();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
