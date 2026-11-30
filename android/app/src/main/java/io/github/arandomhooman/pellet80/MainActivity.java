package io.github.arandomhooman.pellet80;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Color;
import android.graphics.Rect;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.DisplayCutout;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Minimal zero-dependency Android shell for Pellet80.
 * Serves bundled web assets locally from assets/public/ over https://localhost/ (no INTERNET permission needed),
 * handles multi-file ROM selection, immersive fullscreen, gesture exclusion over the maze, and predictive Back.
 */
public class MainActivity extends Activity {

    private static final String ORIGIN = "https://localhost";
    private static final int REQ_PICK_ROM = 1001;
    private static final float CANVAS_HEIGHT_PER_WIDTH = 288f / 224f;

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private Object backInvokedCallback; // OnBackInvokedCallback on API 33+
    private boolean noisyRegistered = false;
    private float gestureTopCss = Float.NaN;
    private float gestureBottomCss = Float.NaN;

    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction()) && webView != null) {
                webView.evaluateJavascript("window.__pellet80Blur && window.__pellet80Blur()", null);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
        }

        try {
            webView = new WebView(this);
        } catch (Throwable t) {
            TextView msg = new TextView(this);
            msg.setBackgroundColor(Color.BLACK);
            msg.setTextColor(Color.WHITE);
            msg.setGravity(Gravity.CENTER);
            msg.setText("Android System WebView is unavailable.");
            setContentView(msg);
            hideSystemBars();
            return;
        }

        webView.setBackgroundColor(Color.BLACK);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowContentAccess(false);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);

        webView.setWebViewClient(new LocalAssetClient());
        webView.setWebChromeClient(new RomPickerChromeClient());
        webView.addJavascriptInterface(new AndroidApp(this), "AndroidApp");
        webView.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> updateGestureExclusion(v));

        setContentView(
            webView,
            new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        );
        hideSystemBars();
        registerBackHandler();
        webView.loadUrl(ORIGIN + "/");
    }

    private void registerBackHandler() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            OnBackInvokedCallback cb = this::handleBack;
            backInvokedCallback = cb;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb);
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        handleBack();
    }

    private void handleBack() {
        if (webView == null) {
            finish();
            return;
        }
        webView.evaluateJavascript(
            "(function(){try{return !!(window.__pellet80Back&&window.__pellet80Back());}catch(e){return false;}})()",
            result -> {
                if (!"true".equals(result)) leave();
            }
        );
    }

    /**
     * Back with nothing left to close: send the app to the background, as Home does and as Android 12+ does itself
     * for an app's root screen, instead of finishing the activity. Finishing destroys the WebView, and the WebView
     * (seen with version 150) then crashes the process when the system trims memory a moment later.
     */
    private void leave() {
        if (!moveTaskToBack(true)) finish();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PICK_ROM || fileCallback == null) return;
        ValueCallback<Uri[]> cb = fileCallback;
        fileCallback = null;
        Uri[] results = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                int count = clip.getItemCount();
                results = new Uri[count];
                for (int i = 0; i < count; i++) results[i] = clip.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                results = new Uri[] { data.getData() };
            }
        }
        cb.onReceiveValue(results);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemBars();
        } else if (webView != null) {
            webView.evaluateJavascript("window.__pellet80Blur && window.__pellet80Blur()", null);
        }
    }

    @Override
    protected void onPause() {
        if (noisyRegistered) {
            try {
                unregisterReceiver(noisyReceiver);
            } catch (IllegalArgumentException ignored) { /* already unregistered */ }
            noisyRegistered = false;
        }
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!noisyRegistered) {
            IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(noisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(noisyReceiver, filter);
            }
            noisyRegistered = true;
        }
        if (webView != null) webView.onResume();
        hideSystemBars();
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backInvokedCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback((OnBackInvokedCallback) backInvokedCallback);
            backInvokedCallback = null;
        }
        if (fileCallback != null) {
            fileCallback.onReceiveValue(null);
            fileCallback = null;
        }
        if (webView != null) {
            ViewGroup parent = (ViewGroup) webView.getParent();
            if (parent != null) parent.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        View decor = getWindow().getDecorView();
        if (decor == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController c = decor.getWindowInsetsController();
            if (c != null) {
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(WindowInsets.Type.systemBars());
            }
        } else {
            decor.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            );
        }
    }

    private void updateGestureExclusion(View v) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return;
        int w = v.getWidth();
        int h = v.getHeight();
        if (w <= 0 || h <= 0) return;
        float density = v.getResources().getDisplayMetrics().density;
        if (!Float.isNaN(gestureTopCss) && !Float.isNaN(gestureBottomCss)) {
            int top = Math.max(0, Math.min(h, Math.round(gestureTopCss * density)));
            int bottom = Math.max(0, Math.min(h, Math.round(gestureBottomCss * density)));
            v.setSystemGestureExclusionRects(
                bottom <= top ? Collections.emptyList() : Collections.singletonList(new Rect(0, top, w, bottom))
            );
            return;
        }
        int top = 0;
        WindowInsets insets = v.getRootWindowInsets();
        if (insets != null) {
            DisplayCutout cutout = insets.getDisplayCutout();
            if (cutout != null) top = cutout.getSafeInsetTop();
        }
        int minBarPx = Math.round(64f * density);
        int bottom = Math.min(Math.max(top, h - minBarPx), top + Math.round(w * CANVAS_HEIGHT_PER_WIDTH));
        v.setSystemGestureExclusionRects(
            bottom <= top ? Collections.emptyList() : Collections.singletonList(new Rect(0, top, w, bottom))
        );
    }

    private final class LocalAssetClient extends WebViewClient {

        private boolean isLocalOrigin(Uri url) {
            return url != null
                && "https".equals(url.getScheme())
                && "localhost".equals(url.getHost())
                && url.getPort() == -1;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !isLocalOrigin(request.getUrl());
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (!isLocalOrigin(url)) {
                return emptyResponse(403, "Forbidden");
            }
            String path = url.getPath();
            if (path == null || path.isEmpty() || "/".equals(path)) path = "index.html";
            else if (path.startsWith("/")) path = path.substring(1);

            if (path.contains("..") || path.contains("\\") || path.indexOf('\0') >= 0) {
                return emptyResponse(403, "Forbidden");
            }
            try {
                InputStream stream = getAssets().open("public/" + path);
                String mime = mimeOf(path);
                String charset = isTextMime(mime) ? "UTF-8" : null;
                Map<String, String> headers = new HashMap<>(2);
                headers.put("Access-Control-Allow-Origin", ORIGIN);
                headers.put("Cache-Control", "no-cache");
                return new WebResourceResponse(mime, charset, 200, "OK", headers, stream);
            } catch (IOException e) {
                return emptyResponse(404, "Not Found");
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view == webView) {
                ViewGroup parent = (ViewGroup) view.getParent();
                if (parent != null) parent.removeView(view);
                view.destroy();
                webView = null;
            }
            if (!isFinishing() && !isDestroyed()) recreate();
            return true;
        }

        private WebResourceResponse emptyResponse(int status, String reason) {
            return new WebResourceResponse(
                "text/plain", "UTF-8", status, reason,
                Collections.singletonMap("Cache-Control", "no-store"),
                new ByteArrayInputStream(new byte[0])
            );
        }

        private String mimeOf(String path) {
            int dot = path.lastIndexOf('.');
            String ext = dot >= 0 ? path.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
            switch (ext) {
                case "html": return "text/html";
                case "js":
                case "mjs": return "text/javascript";
                case "css": return "text/css";
                case "woff2": return "font/woff2";
                case "svg": return "image/svg+xml";
                case "png": return "image/png";
                case "json": return "application/json";
                default: return "application/octet-stream";
            }
        }

        private boolean isTextMime(String mime) {
            return mime.startsWith("text/") || "image/svg+xml".equals(mime) || "application/json".equals(mime);
        }
    }

    private final class RomPickerChromeClient extends WebChromeClient {

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = cb;
            boolean multi = params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            if (multi) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startActivityForResult(intent, REQ_PICK_ROM);
                return true;
            } catch (ActivityNotFoundException e) {
                Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                fallback.addCategory(Intent.CATEGORY_OPENABLE);
                fallback.setType("*/*");
                if (multi) fallback.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(fallback, REQ_PICK_ROM);
                    return true;
                } catch (ActivityNotFoundException e2) {
                    fileCallback = null;
                    cb.onReceiveValue(null);
                    return true;
                }
            }
        }
    }

    public static final class AndroidApp {

        private final MainActivity activity;

        AndroidApp(MainActivity activity) {
            this.activity = activity;
        }

        @JavascriptInterface
        public void setKeepScreenOn(final boolean on) {
            activity.runOnUiThread(() -> {
                if (on) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void setGestureExclusion(final float topCss, final float bottomCss) {
            activity.runOnUiThread(() -> {
                activity.gestureTopCss = topCss;
                activity.gestureBottomCss = bottomCss;
                if (activity.webView != null) {
                    activity.updateGestureExclusion(activity.webView);
                }
            });
        }
    }
}
