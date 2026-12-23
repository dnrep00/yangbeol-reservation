package io.github.dnrep00.yangbeol;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/**
 * 예약 사이트를 띄우고 도우미(mobile/yangbeol-helper.user.js)를 함께 실행하는 화면 하나짜리 앱.
 * 아이디·비밀번호·캡차는 사람이 사이트에 직접 입력한다. 앱은 읽거나 저장하지 않는다.
 */
public class MainActivity extends Activity {
    private static final String HOST = "gjcenter.gjcs.or.kr";
    private static final String ORIGIN = "https://" + HOST;
    private static final String HOME = ORIGIN + "/fmcs/3?facilities_type=T";

    private FrameLayout root;
    private WebView web;
    private String helper;
    private boolean atStart; // 도우미를 문서 시작 때 넣을 수 있는 WebView인지

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        // 09:00까지 기다리는 동안 화면이 꺼지지 않게 한다 (앱이 앞에 있을 때만)
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);
        fitSystemBars();
        setContentView(root);
        try {
            helper = readHelper();
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
        // 이전 화면을 되살리지 않고 늘 처음 화면에서 시작한다.
        // 되살리면 신청 결과 화면이 다시 전송되어 예약이 한 번 더 들어갈 수 있다.
        openSite();
    }

    private void openSite() {
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebChromeClient(new WebChromeClient()); // 사이트 알림창(alert, confirm)을 띄운다
        web.setWebViewClient(new Client());
        atStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
        if (atStart) {
            WebViewCompat.addDocumentStartJavaScript(web,
                    "document.addEventListener('DOMContentLoaded',()=>{" + helper + "\n})", Collections.singleton(ORIGIN));
        }
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        web.loadUrl(HOME);
    }

    private String readHelper() throws IOException {
        try (InputStream in = getAssets().open("yangbeol-helper.user.js"); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            // 화면 켜짐은 앱이 유지하므로, 도우미가 "화면 꺼짐을 막지 못합니다"라고 안내하지 않게 한다
            return "try{Object.defineProperty(navigator,'wakeLock',{configurable:true,value:{request:async()=>({release:async()=>{}})}})}catch(e){}\n"
                    + out.toString(StandardCharsets.UTF_8.name());
        }
    }

    /** 상태 표시줄, 아래 버튼, 키보드가 화면을 가리지 않게 한다 */
    private void fitSystemBars() {
        root.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            return v.onApplyWindowInsets(in);
        });
        if (Build.VERSION.SDK_INT < 30) root.setFitsSystemWindows(true);
    }

    private void openOutside(Uri uri) {
        String scheme = String.valueOf(uri.getScheme());
        if (!scheme.equals("https") && !scheme.equals("http") && !scheme.equals("tel") && !scheme.equals("mailto")) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "이 주소를 열 앱이 없습니다.", Toast.LENGTH_SHORT).show();
        }
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!r.isForMainFrame()) return false;
            if (HOST.equals(u.getHost()) && "https".equals(u.getScheme())) return false;
            if (HOST.equals(u.getHost()) && "http".equals(u.getScheme())) v.loadUrl(u.buildUpon().scheme("https").build().toString());
            else openOutside(u); // 예약 사이트가 아니면 폰의 기본 브라우저로 연다
            return true;
        }

        @Override
        public void onPageFinished(WebView v, String url) {
            // 오래된 WebView용. 도우미는 두 번 들어가도 한 번만 실행된다
            if (!atStart && url != null && url.startsWith(ORIGIN + "/")) v.evaluateJavascript(helper, null);
            CookieManager.getInstance().flush();
        }

        @Override
        public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
            if (!r.isForMainFrame() || isFinishing()) return;
            // 같은 화면을 다시 보내면 신청이 겹칠 수 있어 처음 화면으로만 돌아간다
            new AlertDialog.Builder(MainActivity.this)
                    .setTitle("예약 사이트에 연결하지 못했습니다")
                    .setMessage("인터넷 연결을 확인하세요. 신청 버튼을 누른 뒤였다면 예약 목록부터 확인하세요.")
                    .setPositiveButton("처음 화면 열기", (d, w) -> web.loadUrl(HOME))
                    .setNegativeButton("닫기", null)
                    .show();
        }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            root.removeView(v);
            v.destroy();
            if (v == web) openSite();
            return true;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        root.removeAllViews();
        web.destroy();
        super.onDestroy();
    }
}
