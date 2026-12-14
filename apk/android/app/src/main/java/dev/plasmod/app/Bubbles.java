package dev.plasmod.app;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONObject;

/**
 * エージェントの返事の通知を「会話」にして、Android のバブル（ほかのアプリの上に浮かぶ丸）で出せるようにする。
 * Android 11 以降。丸にはエージェントの顔（無ければ色の丸に頭文字）を描き、押すと BubbleActivity の小さな窓で
 * そのセッションを開く。バブルにするかどうかは端末の設定（アプリの「バブル」）で本人が決める。
 */
final class Bubbles {
    private Bubbles() {}

    /** 顔の画像の取り直しを減らす（住所ごと。アプリが動いている間だけ） */
    private static final Map<String, Bitmap> FACES = Collections.synchronizedMap(new HashMap<>());
    /** アイコンの一辺（px）。Android の可変アイコンは 108dp の真ん中 72dp だけが丸く見えるので、その範囲に顔を描く */
    private static final int SIZE = 216;
    private static final int SAFE = 144;

    /** アプリ本体が前に出ていて、いま開いている画面（hash）。そのセッションへの返事は、見ているので知らせない */
    static volatile boolean appVisible;
    static volatile String viewing = "";

    /** バブルの窓が開いていて（たたまれていない）、その中で見ているセッション（#/bubble/… か #/session/…） */
    static volatile boolean bubbleVisible;
    static volatile String bubbleViewing = "";

    /**
     * 返事の通知を出さなくてよいか: そのセッションを見ている。アプリ本体（全画面・トップ画面の小窓。画面が viewing で知らせる）か、
     * 開いているバブルの窓の中で
     */
    static boolean watching(JSONObject n) {
        String target = sessionKey(sessionPath(n));
        if (target.isEmpty()) return false;
        return (appVisible && target.equals(sessionKey(viewing))) || (bubbleVisible && target.equals(sessionKey(bubbleViewing)));
    }

    /**
     * 比べるための形（<agent>/<id>、id は URL の形を戻したもの）。#/session/… と #/bubble/… を同じに扱い、
     * 前に付いた住所・後ろの ?… は落とす。セッションでなければ空
     */
    static String sessionKey(String path) {
        if (path == null) return "";
        int h = path.indexOf('#');
        if (h > 0) path = path.substring(h);
        String rest = path.startsWith("#/session/") ? path.substring("#/session/".length())
            : path.startsWith("#/bubble/") ? path.substring("#/bubble/".length()) : null;
        if (rest == null) return "";
        int q = rest.indexOf('?');
        if (q >= 0) rest = rest.substring(0, q);
        int slash = rest.indexOf('/');
        if (slash <= 0) return "";
        String session = Uri.decode(rest.substring(slash + 1));
        if (session.isEmpty() || session.equals("new")) return "";
        return rest.substring(0, slash) + "/" + session;
    }

    /** 通知が指すセッション（#/session/<agent>/<id>）。返事は path、承認依頼は agent と session から。無ければ空 */
    static String sessionPath(JSONObject n) {
        String path = n.optString("path", "");
        if (path.startsWith("#/session/")) return path;
        String agent = n.optString("agent", "");
        String session = n.optString("session", "");
        if (agent.isEmpty() || session.isEmpty()) return "";
        // 画面の encodeURIComponent と同じ形（Uri.encode も英数字と -_.!~*'() はそのまま）
        return "#/session/" + agent + "/" + Uri.encode(session);
    }

    /**
     * この端末で、Plasmod の返事・承認依頼がバブルになるか。通知を受け取っていて（Prefs.enabled）、通知が許されていて、
     * このアプリの「バブル」が「すべての会話」（Android 12 以降は端末全体のバブルも有効）。一部の会話だけ・Android 10 以前は「ならない」とする
     */
    static boolean enabled(Context c) {
        if (Build.VERSION.SDK_INT < 30 || !Prefs.enabled(c) || Prefs.server(c) == null) return false;
        if (!androidx.core.app.NotificationManagerCompat.from(c).areNotificationsEnabled()) return false;
        android.app.NotificationManager nm = c.getSystemService(android.app.NotificationManager.class);
        if (nm == null) return false;
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                return nm.areBubblesEnabled() && nm.getBubblePreference() == android.app.NotificationManager.BUBBLE_PREFERENCE_ALL;
            }
            return areBubblesAllowedOld(nm);
        } catch (Exception e) {
            return false;
        }
    }

    @SuppressWarnings("deprecation")
    private static boolean areBubblesAllowedOld(android.app.NotificationManager nm) {
        return nm.areBubblesAllowed();
    }

    /** 返事・承認依頼の通知に、会話の形・ショートカット・バブルを足す。足せなければ通知はそのまま */
    static void apply(Context c, NotificationCompat.Builder b, JSONObject n, int requestCode) {
        String agent = n.optString("agent", "");
        String path = sessionPath(n);
        if (agent.isEmpty() || !path.startsWith("#/session/")) return;
        try {
            String name = n.optString("agentName", agent);
            IconCompat icon = IconCompat.createWithAdaptiveBitmap(face(c, n, name));
            Person who = new Person.Builder().setName(name).setKey(agent).setIcon(icon).setImportant(true).build();
            Person me = new Person.Builder().setName("自分").build();
            // バブル・会話の欄で、同じセッションは1つにまとまる
            String sid = "s:" + path.substring("#/session/".length());
            if (sid.length() > 200) sid = sid.substring(0, 200);

            Intent open = new Intent(c, MainActivity.class)
                .setAction(Intent.ACTION_VIEW)
                .putExtra(NotifyService.EXTRA_PATH, path);
            ShortcutInfoCompat sc = new ShortcutInfoCompat.Builder(c, sid)
                .setLongLived(true)
                .setShortLabel(name)
                .setIcon(icon)
                .setPerson(who)
                .setIntent(open)
                .build();
            ShortcutManagerCompat.pushDynamicShortcut(c, sc);

            NotificationCompat.MessagingStyle style = new NotificationCompat.MessagingStyle(me)
                .addMessage(n.optString("message"), n.optLong("at", System.currentTimeMillis()), who);
            b.setStyle(style)
                .setShortcutId(sid)
                .addPerson(who)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE);

            if (Build.VERSION.SDK_INT >= 30) {
                String bubblePath = "#/bubble/" + path.substring("#/session/".length());
                Intent win = new Intent(c, BubbleActivity.class)
                    .setAction(Intent.ACTION_VIEW)
                    // セッションごとに別の窓にするため、行き先を data にも入れる（extra だけだと同じ Intent とみなされる）
                    .setData(Uri.parse("plasmod-bubble://open/" + Uri.encode(bubblePath)))
                    .putExtra(NotifyService.EXTRA_PATH, bubblePath);
                // バブルの窓は、Android が大きさなどを書き足すので MUTABLE でないと開かない
                android.app.PendingIntent pi = android.app.PendingIntent.getActivity(c, requestCode, win,
                    android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_MUTABLE);
                b.setBubbleMetadata(new NotificationCompat.BubbleMetadata.Builder(pi, icon)
                    .setDesiredHeight(640)
                    .build());
            }
        } catch (Exception e) {
            Log.w(NotifyService.TAG, "バブルにできない: " + e);
        }
    }

    /**
     * 見たセッションの返事の通知を消す（バブルの丸も一緒に消える。次の返事でまた浮かぶ）。
     * path は #/session/<agent>/<id> か #/bubble/<agent>/<id>（id は URL の形のまま）。新しいセッションなどは何もしない
     */
    static void seen(Context c, String path) {
        if (path == null) return;
        int h = path.indexOf('#');
        if (h > 0) path = path.substring(h);
        String rest = path.startsWith("#/session/") ? path.substring("#/session/".length())
            : path.startsWith("#/bubble/") ? path.substring("#/bubble/".length()) : null;
        if (rest == null) return;
        int slash = rest.indexOf('/');
        if (slash <= 0) return;
        String agent = rest.substring(0, slash);
        String session = Uri.decode(rest.substring(slash + 1));
        if (session.isEmpty() || session.equals("new")) return;
        // サーバーの通知の key（notify.ts の reply:<agent>:<session>）と同じ番号
        androidx.core.app.NotificationManagerCompat.from(c).cancel(NotifyService.idFor("reply:" + agent + ":" + session));
    }

    /** 顔の画像（取れなければ色の丸に頭文字）を、可変アイコンの形に描く */
    private static Bitmap face(Context c, JSONObject n, String name) {
        int color = parseColor(n.optString("color", ""));
        Bitmap out = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(out);
        cv.drawColor(color);
        Bitmap img = avatar(c, n.optString("avatar", ""));
        int o = (SIZE - SAFE) / 2;
        if (img != null) {
            // 真ん中の正方形を切り出して、丸く見える範囲いっぱいに
            int s = Math.min(img.getWidth(), img.getHeight());
            Rect src = new Rect((img.getWidth() - s) / 2, (img.getHeight() - s) / 2, (img.getWidth() + s) / 2, (img.getHeight() + s) / 2);
            cv.drawBitmap(img, src, new Rect(o, o, o + SAFE, o + SAFE), new Paint(Paint.FILTER_BITMAP_FLAG));
        } else {
            String ini = n.optString("initial", "");
            if (ini.isEmpty() && !name.isEmpty()) ini = name.substring(0, name.offsetByCodePoints(0, 1));
            Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
            p.setColor(isLight(color) ? Color.BLACK : Color.WHITE);
            p.setTextSize(SAFE * 0.5f);
            p.setFakeBoldText(true);
            p.setTextAlign(Paint.Align.CENTER);
            Paint.FontMetrics fm = p.getFontMetrics();
            cv.drawText(ini, SIZE / 2f, SIZE / 2f - (fm.ascent + fm.descent) / 2, p);
        }
        return out;
    }

    /** 顔の画像を VPS から取る（/api/avatars/… のようなアプリ内の住所だけ。通知を受け取る裏の線で呼ぶ） */
    private static Bitmap avatar(Context c, String url) {
        if (url.isEmpty() || !url.startsWith("/") || url.startsWith("//")) return null;
        Bitmap hit = FACES.get(url);
        if (hit != null) return hit;
        String server = Prefs.server(c);
        if (server == null) return null;
        try {
            HttpURLConnection h = (HttpURLConnection) new URL(server + url).openConnection();
            h.setConnectTimeout(5_000);
            h.setReadTimeout(10_000);
            try {
                if (h.getResponseCode() != 200) return null;
                try (InputStream in = h.getInputStream(); ByteArrayOutputStream buf = new ByteArrayOutputStream()) {
                    byte[] b = new byte[8192];
                    int k;
                    while ((k = in.read(b)) > 0 && buf.size() < 4_000_000) buf.write(b, 0, k);
                    Bitmap bm = BitmapFactory.decodeByteArray(buf.toByteArray(), 0, buf.size());
                    if (bm != null) FACES.put(url, bm);
                    return bm;
                }
            } finally {
                h.disconnect();
            }
        } catch (Exception e) {
            return null;
        }
    }

    private static int parseColor(String s) {
        try {
            if (s.matches("#[0-9a-fA-F]{6}")) return Color.parseColor(s);
        } catch (Exception ignored) {
            // 下の既定の色
        }
        return Color.parseColor("#3a3a3a");
    }

    private static boolean isLight(int c) {
        return (Color.red(c) * 299 + Color.green(c) * 587 + Color.blue(c) * 114) / 1000 > 150;
    }
}
