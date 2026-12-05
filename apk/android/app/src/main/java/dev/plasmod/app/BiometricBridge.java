package dev.plasmod.app;

import android.app.Activity;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.cert.Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.Enumeration;
import java.util.UUID;
import java.util.concurrent.Executor;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 指紋での本人確認（root 作業の承認など）。WebView では WebAuthn（パスキー）が tailnet の住所で使えないので、
 * Android Keystore に「指紋を通したときだけ使える」鍵を作り、plasmod-rootd が出した問題に署名する。
 * 秘密の鍵は端末の外に出ない（Keystore から取り出せない）。サーバーに渡るのは公開鍵と署名だけ。
 * 署名するのは画面が渡したバイト列で、画面（owner-auth.tsx）は「plasmod-owner-auth\0 + 問題」だけを渡す。
 * 結果は window.__plasmodBio({id, ok, signature?, error?}) で知らせる。呼べるのは、設定したサーバーのページだけ。
 */
public class BiometricBridge {
    private static final String STORE = "AndroidKeyStore";
    private static final String PREFIX = "plasmod-owner-";

    private final Activity activity;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());

    BiometricBridge(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
    }

    /** Android 11 以上で、強い生体認証（指紋など）が登録済みのとき */
    @JavascriptInterface
    public boolean available() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || !allowedPage()) return false;
        BiometricManager m = activity.getSystemService(BiometricManager.class);
        return m != null && m.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS;
    }

    /** この端末にある鍵: [{alias, publicKey(SPKI DER の base64)}] */
    @JavascriptInterface
    public String keys() {
        JSONArray out = new JSONArray();
        if (!allowedPage()) return out.toString();
        try {
            KeyStore ks = store();
            Enumeration<String> e = ks.aliases();
            while (e.hasMoreElements()) {
                String a = e.nextElement();
                if (!a.startsWith(PREFIX)) continue;
                Certificate c = ks.getCertificate(a);
                if (c == null) continue;
                out.put(new JSONObject().put("alias", a).put("publicKey", Base64.encodeToString(c.getPublicKey().getEncoded(), Base64.NO_WRAP)));
            }
        } catch (Exception ignored) {
            // 読めなければ空（登録し直せばよい）
        }
        return out.toString();
    }

    /** 新しい鍵を作る。使うたびに指紋が要り、指紋を登録し直すと使えなくなる */
    @JavascriptInterface
    public String enroll() {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || !allowedPage()) return err("この端末では使えない");
            String alias = PREFIX + UUID.randomUUID();
            KeyPairGenerator g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE);
            g.initialize(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setUserAuthenticationRequired(true)
                .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
                .setInvalidatedByBiometricEnrollment(true)
                .build());
            g.generateKeyPair();
            Certificate c = store().getCertificate(alias);
            return new JSONObject().put("alias", alias).put("publicKey", Base64.encodeToString(c.getPublicKey().getEncoded(), Base64.NO_WRAP)).toString();
        } catch (Exception e) {
            return err("鍵を作れなかった（" + e.getClass().getSimpleName() + "）");
        }
    }

    @JavascriptInterface
    public void remove(String alias) {
        if (alias == null || !alias.startsWith(PREFIX) || !allowedPage()) return;
        try {
            store().deleteEntry(alias);
        } catch (Exception ignored) {
            // 無ければそれでよい
        }
    }

    /** 指紋を求めて、data（base64）に署名する */
    @JavascriptInterface
    public void sign(String reqId, String alias, String dataB64, String title) {
        main.post(() -> {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || !allowedPage() || alias == null || !alias.startsWith(PREFIX)) {
                emit(reqId, null, "この端末では使えない");
                return;
            }
            final byte[] data;
            final Signature s;
            try {
                data = Base64.decode(dataB64, Base64.DEFAULT);
                PrivateKey key = (PrivateKey) store().getKey(alias, null);
                if (key == null) {
                    emit(reqId, null, "この端末の鍵が無い。設定のセキュリティで登録し直すこと");
                    return;
                }
                s = Signature.getInstance("SHA256withECDSA");
                s.initSign(key);
            } catch (KeyPermanentlyInvalidatedException e) {
                emit(reqId, null, "端末の指紋が変わったので、この鍵はもう使えない。設定のセキュリティで登録し直すこと");
                return;
            } catch (Exception e) {
                emit(reqId, null, "鍵を使えなかった（" + e.getClass().getSimpleName() + "）");
                return;
            }
            Executor run = main::post;
            BiometricPrompt p = new BiometricPrompt.Builder(activity)
                .setTitle(title == null || title.isEmpty() ? "Plasmod の本人確認" : title)
                .setSubtitle("Plasmod")
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .setNegativeButton("やめる", run, (d, w) -> emit(reqId, null, "キャンセルした"))
                .build();
            p.authenticate(new BiometricPrompt.CryptoObject(s), new CancellationSignal(), run, new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) {
                    try {
                        Signature ok = r.getCryptoObject().getSignature();
                        ok.update(data);
                        emit(reqId, Base64.encodeToString(ok.sign(), Base64.NO_WRAP), null);
                    } catch (Exception e) {
                        emit(reqId, null, "署名できなかった（" + e.getClass().getSimpleName() + "）");
                    }
                }

                @Override
                public void onAuthenticationError(int code, CharSequence msg) {
                    emit(reqId, null, msg == null ? "指紋を確かめられなかった" : msg.toString());
                }
                // onAuthenticationFailed（指が合わない）はプロンプトが続けるので、ここでは何もしない
            });
        });
    }

    private static KeyStore store() throws Exception {
        KeyStore ks = KeyStore.getInstance(STORE);
        ks.load(null);
        return ks;
    }

    private static String err(String m) {
        try {
            return new JSONObject().put("error", m).toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    /** JavascriptInterface はどのスレッドからも呼ばれる。URL は UI スレッドでしか読めないので、そこで確かめる */
    private boolean allowedPage() {
        String server = Prefs.server(activity);
        if (server == null) return false;
        final String[] url = new String[1];
        if (Looper.myLooper() == Looper.getMainLooper()) {
            url[0] = web.getUrl();
        } else {
            java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);
            main.post(() -> {
                url[0] = web.getUrl();
                done.countDown();
            });
            try {
                if (!done.await(2, java.util.concurrent.TimeUnit.SECONDS)) return false;
            } catch (InterruptedException e) {
                return false;
            }
        }
        return url[0] != null && (url[0].equals(server) || url[0].startsWith(server + "/"));
    }

    private void emit(String id, String signature, String error) {
        try {
            JSONObject o = new JSONObject().put("id", id == null ? "" : id).put("ok", signature != null);
            if (signature != null) o.put("signature", signature);
            if (error != null) o.put("error", error);
            web.post(() -> web.evaluateJavascript("window.__plasmodBio&&window.__plasmodBio(" + o + ")", null));
        } catch (JSONException ignored) {
            // 固定のキーと文字列だけなので起きない
        }
    }
}
