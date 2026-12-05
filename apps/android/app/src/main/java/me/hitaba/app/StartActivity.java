package me.hitaba.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Açılış kapısı: siteye ulaşılabildiğini doğrulamadan Trusted Web Activity açılmaz.
 * Ağ kopuksa ya da sunucu yanıt vermiyorsa Chrome'un çıplak "This site can't be reached" sayfası yerine
 * uygulamanın kendi "Bağlantı yok — Tekrar dene" ekranı gösterilir (Play incelemesi bu sayfayı "yanıt vermeyen
 * arayüz" sayarak reddetmişti). Kısa kesintiler için kendiliğinden birkaç kez yeniden denenir.
 */
public class StartActivity extends Activity {
    private static final String PROBE_URL = "https://www.hitaba.me/.well-known/assetlinks.json";
    private static final int ATTEMPTS = 4;

    private final Handler main = new Handler(Looper.getMainLooper());
    private ProgressBar progress;
    private TextView title;
    private TextView body;
    private Button retry;
    private volatile boolean destroyed;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(buildLayout());
        // Durum ve gezinme çubukları sayfanın krem rengini alsın, simgeler koyu olsun.
        int cream = Color.parseColor("#FBFAF6");
        getWindow().setStatusBarColor(cream);
        getWindow().setNavigationBarColor(cream);
        int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (android.os.Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        getWindow().getDecorView().setSystemUiVisibility(flags);
        check();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        super.onDestroy();
    }

    private void check() {
        showChecking();
        new Thread(() -> {
            boolean ok = false;
            for (int i = 0; i < ATTEMPTS && !ok && !destroyed; i++) {
                if (i > 0) sleep(1200L * i);
                ok = reachable();
            }
            final boolean reached = ok;
            main.post(() -> {
                if (destroyed) return;
                if (reached) openApp();
                else showOffline();
            });
        }).start();
    }

    private static boolean reachable() {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(PROBE_URL).openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setUseCaches(false);
            int code = c.getResponseCode();
            return code >= 200 && code < 500;
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    private void openApp() {
        // NEW_TASK şart: yoksa LauncherActivity kendini yeni görevde yeniden başlatıyor ve bu ekran kapanınca
        // görev boşalıp kullanıcı ana ekrana düşüyor.
        Intent i = new Intent(this, LauncherActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(i);
        overridePendingTransition(0, 0);
        finish();
    }

    private void showChecking() {
        progress.setVisibility(View.VISIBLE);
        title.setVisibility(View.GONE);
        body.setText(R.string.connecting);
        retry.setVisibility(View.GONE);
    }

    private void showOffline() {
        progress.setVisibility(View.GONE);
        title.setVisibility(View.VISIBLE);
        body.setText(R.string.offline_body);
        retry.setVisibility(View.VISIBLE);
    }

    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private View buildLayout() {
        int ink = Color.parseColor("#0E2A1C");
        int green = Color.parseColor("#2F8F5B");

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#FBFAF6"));
        root.setPadding(dp(32), dp(32), dp(32), dp(32));

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.splash);
        logo.setAdjustViewBounds(true);
        root.addView(logo, new LinearLayout.LayoutParams(dp(132), dp(132)));

        progress = new ProgressBar(this);
        LinearLayout.LayoutParams pp = new LinearLayout.LayoutParams(dp(36), dp(36));
        pp.topMargin = dp(28);
        root.addView(progress, pp);

        title = new TextView(this);
        title.setText(R.string.offline_title);
        title.setTextColor(ink);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        title.setGravity(Gravity.CENTER);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        tp.topMargin = dp(24);
        root.addView(title, tp);

        body = new TextView(this);
        body.setTextColor(Color.parseColor("#4A5A50"));
        body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        body.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        bp.topMargin = dp(10);
        root.addView(body, bp);

        retry = new Button(this);
        retry.setText(R.string.retry);
        retry.setAllCaps(false);
        retry.setTextColor(Color.WHITE);
        retry.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(green);
        bg.setCornerRadius(dp(14));
        retry.setBackground(bg);
        retry.setPadding(dp(28), 0, dp(28), 0);
        retry.setOnClickListener(v -> check());
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(50));
        rp.topMargin = dp(24);
        root.addView(retry, rp);
        return root;
    }
}
