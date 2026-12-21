package io.github.arandomhooman.pellet80;

import android.app.Activity;
import android.app.UiModeManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Rect;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.view.Display;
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
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Minimal zero-dependency Android shell for Pellet80.
 * Serves bundled web assets locally from assets/public/ over https://localhost/ (no INTERNET permission needed),
 * handles multi-file ROM selection, saving a backup file, immersive fullscreen, gesture exclusion over the maze,
 * predictive Back, and the game's haptics.
 */
public class MainActivity extends Activity {

    private static final String ORIGIN = "https://localhost";
    private static final int REQ_PICK_ROM = 1001;
    private static final int REQ_SAVE_BACKUP = 1002;
    /** The largest backup the page may hand over (src/backup.ts: MAX_BACKUP_BYTES); one is a few KB. */
    private static final int MAX_BACKUP_CHARS = 64 * 1024;
    private static final String STATE_BACKUP = "pendingBackup";
    private static final String DEFAULT_BACKUP_NAME = "pellet80-backup.json";
    private static final float CANVAS_HEIGHT_PER_WIDTH = 288f / 224f;

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    /** The backup text waiting while Android's save picker is out (AndroidApp.saveBackup); null when none is. Kept
     *  in the saved instance state, so that it is still written if Android recreates the activity meanwhile. */
    private String pendingBackup;
    private Object backInvokedCallback; // OnBackInvokedCallback on API 33+
    private boolean noisyRegistered = false;
    private float gestureTopCss = Float.NaN;
    private float gestureBottomCss = Float.NaN;
    /** The insets Android last gave the WebView with the status and navigation bars hidden, as hideSystemBars() asks,
     *  and the window's bounds and rotation then. Null before that, and in a split screen or a window. */
    private WindowInsets barsHiddenInsets;
    private Rect barsHiddenBounds;
    private int barsHiddenRotation;

    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction()) && webView != null) {
                webView.evaluateJavascript("window.__pellet80AudioNoisy && window.__pellet80AudioNoisy()", null);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) pendingBackup = savedInstanceState.getString(STATE_BACKUP);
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
        // No system touch haptics from the WebView: a finger held on an arrow, SPEED or FIRE would get its long-press
        // buzz, whatever the HAPTICS setting. The game's own buzzes go through the vibrator (AndroidApp.vibrate).
        webView.setHapticFeedbackEnabled(false);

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
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            webView.setOnApplyWindowInsetsListener((v, insets) -> v.onApplyWindowInsets(steadyInsets(insets)));
        }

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
        if (requestCode == REQ_SAVE_BACKUP) {
            finishBackupSave(resultCode == RESULT_OK && data != null ? data.getData() : null);
            return;
        }
        if (requestCode != REQ_PICK_ROM) return;
        if (fileCallback == null) {
            // Android ended the app, or the WebView's process, while the picker was out: the page that asked is gone
            if (resultCode == RESULT_OK) {
                Toast.makeText(this, "Pellet80 had to restart. Please pick the file again.", Toast.LENGTH_LONG).show();
            }
            return;
        }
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
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (pendingBackup != null) outState.putString(STATE_BACKUP, pendingBackup);
    }

    /**
     * EXPORT on the SETTINGS screen (src/app/backup-screen.ts): Android's own save picker, where the user picks the
     * folder and the name, starting from {@code name}. It needs no storage permission: the picker grants this one
     * file. The trip to the picker and back goes as the ROM picker's does: onPause, onResume and the window's focus
     * pause the game, hide the system bars again and keep the page's insets. A second save asked for while one waits
     * is ignored. The outcome reaches the page through reportBackup.
     */
    private void startBackupSave(String text, String name) {
        if (pendingBackup != null) return;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, name);
        pendingBackup = text;
        try {
            startPicker(intent, REQ_SAVE_BACKUP);
        } catch (ActivityNotFoundException e) {
            pendingBackup = null;
            reportBackup("failed");
        }
    }

    /**
     * Open a file picker. A TV has none of its own, only a stand-in that closes again at once, so there it is a file
     * manager the user installed. Without one a message says so, and this fails as it does with no picker at all.
     */
    private void startPicker(Intent intent, int request) {
        if (isTv(this)) {
            ActivityInfo found = null;
            int count = 0;
            for (ResolveInfo app : getPackageManager().queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)) {
                if (app.activityInfo.packageName.endsWith(".frameworkpackagestubs")) continue;
                found = app.activityInfo;
                count++;
            }
            if (found == null) {
                Toast.makeText(this, "To pick files, install a file manager on this TV.", Toast.LENGTH_LONG).show();
                throw new ActivityNotFoundException();
            }
            // with several, Android asks which one
            if (count == 1) intent.setClassName(found.packageName, found.name);
        }
        startActivityForResult(intent, request);
    }

    /** The save picker is back, with the file the user picked ({@code uri}) or none (closed). The text is written off
     *  the main thread. */
    private void finishBackupSave(Uri uri) {
        final String text = pendingBackup;
        pendingBackup = null;
        if (uri == null) {
            reportBackup("cancelled");
            return;
        }
        if (text == null) {
            reportBackup("failed");
            return;
        }
        final ContentResolver resolver = getContentResolver();
        new Thread(() -> {
            boolean ok = writeBackup(resolver, uri, text);
            runOnUiThread(() -> reportBackup(ok ? "saved" : "failed"));
        }, "pellet80-backup").start();
    }

    private static boolean writeBackup(ContentResolver resolver, Uri uri, String text) {
        try (OutputStream out = openTruncated(resolver, uri)) {
            if (out == null) return false;
            out.write(text.getBytes(StandardCharsets.UTF_8));
            return true;
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    /** The picked file, emptied first ("wt"): a file that held a longer text keeps none of it after the new one, which
     *  would no longer read back. A provider that does not take "wt" gets "w"; the file the picker creates is empty. */
    private static OutputStream openTruncated(ContentResolver resolver, Uri uri) throws FileNotFoundException {
        try {
            return resolver.openOutputStream(uri, "wt");
        } catch (IllegalArgumentException | UnsupportedOperationException | FileNotFoundException e) {
            return resolver.openOutputStream(uri, "w");
        }
    }

    /** Tell the page how the backup save went: "saved", "failed" or "cancelled". */
    private void reportBackup(String result) {
        if (webView == null) return;
        webView.evaluateJavascript(
            "window.__pellet80BackupSaved && window.__pellet80BackupSaved('" + result + "')", null
        );
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemBars();
            if (webView != null) {
                webView.evaluateJavascript("window.__pellet80Focus && window.__pellet80Focus()", null);
            }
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
        pendingBackup = null;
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

    /**
     * The insets the page lays itself out by. The WebView turns them into the page's safe area, which pads the page
     * (src/style.css). A swipe up from the bottom edge starts Android's Home gesture, and Android then shows the
     * status and navigation bars until the swipe ends, even when it ends back in the game. Passed on as they come,
     * those bars pad the page for that moment and the D-pad moves under the thumb. So while a bar shows, the page
     * keeps the insets Android last gave it with both bars hidden, as long as the window has the size and the
     * rotation it had then. The display cutout is in those insets and keeps its room. In a split screen or a window
     * the bars stay, and the insets go on as they come.
     */
    private WindowInsets steadyInsets(WindowInsets insets) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return insets;
        if (isInMultiWindowMode()) {
            barsHiddenInsets = null;
            return insets;
        }
        Rect bounds = getWindowManager().getCurrentWindowMetrics().getBounds();
        Display display = getDisplay();
        int rotation = display != null ? display.getRotation() : -1;
        if (!insets.isVisible(WindowInsets.Type.statusBars()) && !insets.isVisible(WindowInsets.Type.navigationBars())) {
            barsHiddenInsets = insets;
            barsHiddenBounds = new Rect(bounds);
            barsHiddenRotation = rotation;
            return insets;
        }
        boolean sameWindow = barsHiddenInsets != null && bounds.equals(barsHiddenBounds)
            && rotation == barsHiddenRotation;
        return sameWindow ? barsHiddenInsets : insets;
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
            // Only the project's own link may open outside the offline WebView.
            if (request.isForMainFrame() && "https://github.com/arandomhooman/pellet80".equals(request.getUrl().toString())) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                } catch (ActivityNotFoundException | SecurityException e) {
                    Toast.makeText(MainActivity.this, "No app could open GitHub.", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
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
            // A TV's file manager answers GET_CONTENT. With any type of file, Android's photo picker would come first.
            boolean tv = isTv(MainActivity.this);
            Intent intent = new Intent(tv ? Intent.ACTION_GET_CONTENT : Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(tv ? mimeTypeOf(params) : "*/*");
            if (multi) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startPicker(intent, REQ_PICK_ROM);
                return true;
            } catch (ActivityNotFoundException e) {
                if (tv) {
                    fileCallback = null;
                    cb.onReceiveValue(null);
                    return true;
                }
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

        /** The first MIME type the page's file input accepts (its list has file extensions too). */
        private String mimeTypeOf(FileChooserParams params) {
            if (params != null) {
                for (String type : params.getAcceptTypes()) if (type.indexOf('/') > 0) return type;
            }
            return "*/*";
        }
    }

    private static boolean isTv(Context context) {
        UiModeManager ui = (UiModeManager) context.getSystemService(Context.UI_MODE_SERVICE);
        return ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
    }

    public static final class AndroidApp {

        /** A game's buzz, for Android before 13: it counts as media vibration. */
        private static final AudioAttributes GAME_BUZZ =
            new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_GAME).build();
        private static final int MAX_BUZZ_PARTS = 16;
        private static final long MAX_BUZZ_MS = 2000;
        /** VibrationEffect.DEFAULT_AMPLITUDE: the phone's own strength. */
        private static final int PHONE_STRENGTH = -1;

        private final MainActivity activity;
        /** Null when the device has no vibrator. */
        private final Vibrator vibrator;
        /** The vibrator can buzz at a chosen strength, not just on or off. */
        private final boolean strengthControl;

        AndroidApp(MainActivity activity) {
            this.activity = activity;
            Vibrator v = defaultVibrator(activity);
            this.vibrator = v != null && v.hasVibrator() ? v : null;
            this.strengthControl = vibrator != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && vibrator.hasAmplitudeControl();
        }

        @SuppressWarnings("deprecation")
        private static Vibrator defaultVibrator(Context context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager manager = context.getSystemService(VibratorManager.class);
                return manager != null ? manager.getDefaultVibrator() : null;
            }
            return (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        }

        /**
         * The buzz for a game event (src/app/android.ts). {@code pattern} is a navigator.vibrate() pattern as text:
         * "250" for one buzz, or "25,50,40" for on, off, on, ... in ms. {@code strength} is 1 to 255, or -1 for the
         * phone's own; a vibrator that cannot vary its strength buzzes at its own. navigator.vibrate reaches the motor
         * too, but Android files a short buzz that does not say what it is for as touch feedback, so turning off the
         * phone's Touch feedback switch silenced the game. Sent from here it is media vibration, the kind Android files
         * games under. Returns false when nothing was sent: no vibrator, or a pattern or strength this does not take.
         */
        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public boolean vibrate(String pattern, int strength) {
            long[] timings = buzzTimings(pattern);
            if (vibrator == null || timings == null) return false;
            if (strength != PHONE_STRENGTH && (strength < 1 || strength > 255)) return false;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    int amplitude = strengthControl ? strength : VibrationEffect.DEFAULT_AMPLITUDE;
                    VibrationEffect effect;
                    if (timings.length == 2) {
                        effect = VibrationEffect.createOneShot(timings[1], amplitude);
                    } else {
                        int[] amplitudes = new int[timings.length];   // 0 for the pauses: index 0 and the even ones
                        for (int i = 1; i < timings.length; i += 2) amplitudes[i] = amplitude;
                        effect = VibrationEffect.createWaveform(timings, amplitudes, -1);
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        vibrator.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_MEDIA));
                    } else {
                        vibrator.vibrate(effect, GAME_BUZZ);
                    }
                } else {
                    vibrator.vibrate(timings, -1, GAME_BUZZ);
                }
                return true;
            } catch (RuntimeException e) {
                return false;
            }
        }

        /** "25,50,40" -> {0, 25, 50, 40}, since Android's patterns start with a pause. Null unless every part is a
         *  whole number of ms in range and some buzz is longer than 0. */
        private static long[] buzzTimings(String pattern) {
            if (pattern == null) return null;
            String[] parts = pattern.split(",", -1);
            if (parts.length > MAX_BUZZ_PARTS) return null;
            long[] timings = new long[parts.length + 1];
            boolean buzzes = false;
            for (int i = 0; i < parts.length; i++) {
                long ms;
                try {
                    ms = Long.parseLong(parts[i].trim());
                } catch (NumberFormatException e) {
                    return null;
                }
                if (ms < 0 || ms > MAX_BUZZ_MS) return null;
                timings[i + 1] = ms;
                if (i % 2 == 0 && ms > 0) buzzes = true;
            }
            return buzzes ? timings : null;
        }

        /** The app runs on a TV, worked with a remote (src/app/android.ts: isTv). */
        @JavascriptInterface
        public boolean isTv() {
            return MainActivity.isTv(activity);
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

        /**
         * EXPORT on the SETTINGS screen: save {@code text}, a backup (src/backup.ts), as a file where the user picks,
         * suggesting {@code name} (a plain "pellet80-backup-....json"; anything else gets a fixed name). Returns
         * false when nothing was started: no text, or more than a backup can be. The outcome comes back through
         * window.__pellet80BackupSaved.
         */
        @JavascriptInterface
        public boolean saveBackup(final String text, final String name) {
            if (text == null || text.isEmpty() || text.length() > MAX_BACKUP_CHARS) return false;
            final String fileName = name != null && name.length() <= 64 && name.matches("[A-Za-z0-9._-]+[.]json")
                ? name : DEFAULT_BACKUP_NAME;
            activity.runOnUiThread(() -> activity.startBackupSave(text, fileName));
            return true;
        }
    }
}
