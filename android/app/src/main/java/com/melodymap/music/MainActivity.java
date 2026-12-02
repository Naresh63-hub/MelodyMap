package com.melodymap.music;

import android.app.DownloadManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static MainActivity instance;
    private GoogleAuthBridge googleAuthBridge;

    public static MainActivity getInstance() {
        return instance;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = this;

        // Ensure system status bar and navigation bars do not overlap web content
        try {
            androidx.core.view.WindowCompat.setDecorFitsSystemWindows(getWindow(), true);
            setStatusBarStyle(true);
        } catch (Exception ignored) {}

        // Enforce strict native app webview parameters (disable all zoom and web artifacts)
        configureNativeWebView();

        // Register bridges and configure WebView interfaces
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                // Register SleepTimer JavaScript interface bridge
                webView.addJavascriptInterface(new SleepTimerBridge(this), "AndroidSleepTimer");

                // Register Native Google Play Services Authentication bridge
                googleAuthBridge = new GoogleAuthBridge(this);
                webView.addJavascriptInterface(googleAuthBridge, "AndroidGoogleAuth");

                // Register Spotify-style background playback bridge
                webView.addJavascriptInterface(new PlaybackBridge(this), "AndroidPlayback");

                // Register Native Theme synchronization bridge
                webView.addJavascriptInterface(new ThemeBridge(this), "AndroidTheme");

                // Register Native APK Update bridge (Option B in-app installation)
                webView.addJavascriptInterface(new UpdateBridge(this), "AndroidUpdate");
            }
        } catch (Exception ignored) {}

        // NOTE: no unconditional Activity-owned wake lock and no unconditional
        // startForegroundService here. Locks and the foreground notification are
        // now owned by MediaPlaybackService and only held while audio is playing
        // (via PlaybackBridge.onPlay/onPause). A service that shows a
        // notification without active playback gets killed by modern Android,
        // and an always-on wake lock drains the battery.

        // Request POST_NOTIFICATIONS runtime permission on Android 13+ (API 33+) for foreground media notification
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 1002);
                }
            }
        } catch (Exception ignored) {}
    }

    public void startMediaPlaybackService() {
        try {
            Intent serviceIntent = new Intent(this, MediaPlaybackService.class);
            serviceIntent.setAction(MediaPlaybackService.ACTION_START);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(serviceIntent);
            } else {
                startService(serviceIntent);
            }
        } catch (Exception ignored) {}
    }

    public void stopMediaPlaybackService() {
        try {
            Intent serviceIntent = new Intent(this, MediaPlaybackService.class);
            serviceIntent.setAction(MediaPlaybackService.ACTION_STOP);
            startService(serviceIntent);
        } catch (Exception ignored) {}
    }

    /**
     * Dynamically update system status bar and navigation bar icon contrast
     * to prevent icons (clock, battery, WiFi) from being invisible against light surfaces.
     */
    public void setStatusBarStyle(boolean isLight) {
        runOnUiThread(() -> {
            try {
                androidx.core.view.WindowInsetsControllerCompat controller =
                    androidx.core.view.WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
                if (controller != null) {
                    controller.setAppearanceLightStatusBars(isLight);
                    controller.setAppearanceLightNavigationBars(isLight);
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    getWindow().setStatusBarColor(isLight ? 0xFFF8FAFC : 0xFF0A0515);
                    getWindow().setNavigationBarColor(isLight ? 0xFFF8FAFC : 0xFF0A0515);
                }
            } catch (Exception ignored) {}
        });
    }

    /**
     * Forward a media button command (play/pause/next/prev/seek/like) from the
     * MediaSession / notification / headset into the web player.
     *
     * @return true when a live WebView was available to receive the command. Callers
     *         that must not silently swallow a user tap (the lock-screen Like button)
     *         use this to decide whether to undo their own de-duplication guard.
     */
    public boolean dispatchMediaCommand(String command) {
        if (command == null || command.isEmpty()) return false;
        if ("play".equals(command) && PlaybackBridge.isCallAudioMode(this)) {
            return false;
        }
        final WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) return false;
        runOnUiThread(() -> {
            try {
                webView.evaluateJavascript(
                        "if (window.__melodymap_media_command) { window.__melodymap_media_command(" + JSONObject.quote(command) + "); }",
                        null);
            } catch (Exception ignored) {}
        });
        return true;
    }

    public void handleSleepTimerExpired() {
        // Sleep timer fired: stop playback and tear down the media session so
        // the device can actually sleep (dispatches the stop into the WebView).
        stopMediaPlaybackService();

        runOnUiThread(() -> {
            try {
                WebView webView = getBridge().getWebView();
                if (webView != null) {
                    webView.evaluateJavascript(
                        "if (window.__melodymap_sleep_timer_expire) { window.__melodymap_sleep_timer_expire(); }",
                        null
                    );
                }
            } catch (Exception ignored) {}
        });
    }

    /**
     * Enforce strict native app feel: disable all browser-style zoom gestures,
     * zoom controls, text magnification, overscroll glow/bounce, and scrollbars.
     */
    private void configureNativeWebView() {
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                WebView webView = getBridge().getWebView();
                WebSettings settings = webView.getSettings();
                settings.setMediaPlaybackRequiresUserGesture(false);

                // Strictly disable pinch zoom, double-tap zoom, and built-in zoom controls
                settings.setSupportZoom(false);
                settings.setBuiltInZoomControls(false);
                settings.setDisplayZoomControls(false);

                // Lock text zoom to 100% so system display/font size variations do not distort layout
                settings.setTextZoom(100);

                // Disable browser-like scrollbars and overscroll bounces
                webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
                webView.setVerticalScrollBarEnabled(false);
                webView.setHorizontalScrollBarEnabled(false);

                // Enable system DownloadManager for direct APK & audio download links inside WebView
                webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
                    try {
                        DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
                        String fileName = URLUtil.guessFileName(url, contentDisposition, mimeType);
                        request.setMimeType(mimeType);
                        String cookies = CookieManager.getInstance().getCookie(url);
                        if (cookies != null) {
                            request.addRequestHeader("cookie", cookies);
                        }
                        request.addRequestHeader("User-Agent", userAgent);
                        request.setTitle(fileName);
                        request.setDescription("Downloading from MelodyMap...");
                        request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                        request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
                        DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                        if (dm != null) {
                            dm.enqueue(request);
                            Toast.makeText(getApplicationContext(), "Downloading " + fileName + "...", Toast.LENGTH_SHORT).show();
                            return;
                        }
                    } catch (Exception ignored) {}

                    try {
                        Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                        browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(browserIntent);
                    } catch (Exception ignored) {}
                });
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onResume() {
        super.onResume();
        configureNativeWebView();
    }

    @Override
    public void onPause() {
        super.onPause();
        // Prevent WebView from freezing audio processing and JS timers when screen turns off
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                webView.onResume();
                webView.resumeTimers();
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onStop() {
        super.onStop();
        // Prevent WebView from freezing audio processing and JS timers when app is minimized
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                webView.onResume();
                webView.resumeTimers();
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // Prevent WebView from suspending audio decoding when notification shade drops or screen locks
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                webView.onResume();
                webView.resumeTimers();
            }
        } catch (Exception ignored) {}
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLink(intent);
    }

    private void handleDeepLink(Intent intent) {
        if (intent != null && intent.getData() != null) {
            String url = intent.getData().toString();
            if (url.startsWith("com.melodymap.music") || url.contains("callback")) {
                runOnUiThread(() -> {
                    try {
                        WebView webView = getBridge().getWebView();
                        if (webView != null) {
                            webView.evaluateJavascript(
                                "if (window.__melodymap_handle_auth_callback) { window.__melodymap_handle_auth_callback(" + JSONObject.quote(url) + "); }",
                                null
                            );
                        }
                    } catch (Exception ignored) {}
                });
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (googleAuthBridge != null && googleAuthBridge.handleActivityResult(requestCode, resultCode, data)) {
            return;
        }
    }

    @Override
    public void onDestroy() {
        stopMediaPlaybackService();
        if (instance == this) {
            instance = null;
        }
        super.onDestroy();
    }
}
