# Keep WebView @JavascriptInterface methods (window.AndroidApp)
-keepattributes *Annotation*
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class io.github.arandomhooman.pellet80.MainActivity$AndroidApp { *; }
