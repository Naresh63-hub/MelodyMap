import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";

import { ErrorBoundary } from "@/components/music/ErrorBoundary";
import { setupNativeAuthListeners, isAuthCallbackUrl, handleAuthCallback } from "@/lib/auth-deep-link";
import { hasStoredSession } from "@/lib/auth";
import { safeSessionStorage } from "@/lib/safe-storage";
import { applyTheme } from "@/lib/theme";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    console.error("[MelodyMap] Root error:", error);
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover",
      },
      { name: "theme-color", content: "#10091f" },
      { name: "color-scheme", content: "dark" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "default" },
      { name: "apple-mobile-web-app-title", content: "MelodyMap" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "application-name", content: "MelodyMap" },
      { name: "msapplication-TileColor", content: "#8b5cf6" },
      { name: "msapplication-tap-highlight", content: "no" },
      { name: "format-detection", content: "telephone=no" },
      { title: "MelodyMap — Stream Music & Podcasts Free" },
      { name: "description", content: "Stream any song or podcast for free with AI-powered recommendations that learn your taste. No account needed." },
      { property: "og:title", content: "MelodyMap — Stream Music & Podcasts Free" },
      { property: "og:description", content: "Stream any song or podcast for free with AI-powered recommendations that learn your taste." },
      { property: "og:type", content: "website" },
      { property: "og:image", content: "/icons/icon-512.png?v=3" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "dns-prefetch", href: "https://fonts.googleapis.com" },
      { rel: "dns-prefetch", href: "https://fonts.gstatic.com" },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "preload",
        as: "style",
        href: "https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;400;500;600;700&family=Inter:wght@300;400;500;600&display=swap",
      },
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "icon", href: "/favicon.ico?v=3", sizes: "any" },
      { rel: "icon", type: "image/png", sizes: "32x32", href: "/favicon-32x32.png?v=3" },
      { rel: "icon", type: "image/png", sizes: "16x16", href: "/favicon-16x16.png?v=3" },
      { rel: "icon", type: "image/svg+xml", href: "/icons/icon.svg?v=3" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png?v=3" },
      { rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch-icon.png?v=3" },
      { rel: "apple-touch-icon", sizes: "192x192", href: "/icons/icon-192.png?v=3" },
      { rel: "apple-touch-icon", sizes: "512x512", href: "/icons/icon-512.png?v=3" },
      { rel: "manifest", href: "/manifest.json" },
      { rel: "mask-icon", href: "/icons/icon.svg?v=3", color: "#8b5cf6" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark" style={{ colorScheme: "dark" }}>
      <head>
        <HeadContent />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;400;500;600;700&family=Inter:wght@300;400;500;600&display=swap"
          media="print"
          onLoad={(e) => {
            e.currentTarget.media = "all";
          }}
        />
        <noscript>
          <link
            rel="stylesheet"
            href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;400;500;600;700&family=Inter:wght@300;400;500;600&display=swap"
          />
        </noscript>
        {/* Synchronize theme mode (Dark / Light / Auto) before first paint to prevent FOUC */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              '(function(){try{' +
              'var t=localStorage.getItem("melodymap-theme")||"dark";' +
              'var r=t;' +
              'if(t==="auto"){r=(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches)?"dark":"light";}' +
              'if(r==="light"){' +
              'document.documentElement.classList.remove("dark");' +
              'document.documentElement.classList.add("light");' +
              'document.documentElement.style.colorScheme="light";' +
              'var mt=document.querySelector(\'meta[name="theme-color"]\');if(mt)mt.content="#FAF9FF";' +
              'if(window.AndroidTheme&&window.AndroidTheme.setStatusBarTheme){window.AndroidTheme.setStatusBarTheme(true);}' +
              '}else{' +
              'document.documentElement.classList.remove("light");' +
              'document.documentElement.classList.add("dark");' +
              'document.documentElement.style.colorScheme="dark";' +
              'var mt=document.querySelector(\'meta[name="theme-color"]\');if(mt)mt.content="#0b0813";' +
              'if(window.AndroidTheme&&window.AndroidTheme.setStatusBarTheme){window.AndroidTheme.setStatusBarTheme(false);}' +
              '}' +
              '}catch(e){}})();',
          }}
        />
        {/* Native mobile touch & zoom lock: block pinch-zoom gestures while preserving fast single-finger taps */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              '(function(){try{' +
              'if(typeof document!=="undefined"){' +
              'document.addEventListener("gesturestart",function(e){e.preventDefault();},{passive:false});' +
              'document.addEventListener("gesturechange",function(e){e.preventDefault();},{passive:false});' +
              'document.addEventListener("gestureend",function(e){e.preventDefault();},{passive:false});' +
              'document.addEventListener("touchstart",function(e){if(e.touches&&e.touches.length>1){e.preventDefault();}},{passive:false});' +
              '}' +
              '}catch(e){}})();',
          }}
        />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();

  // Initialize and synchronize runtime theme state (media listeners, Android status bar)
  useEffect(() => {
    applyTheme();
  }, []);

  // Listen for Vite preload errors (e.g. dynamically imported chunk updates) and reload safely when online
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handlePreloadError = (event: Event) => {
      // Never reload the page while offline; doing so destroys the loaded offline shell
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        event.preventDefault();
        return;
      }
      try {
        const lastAttempt = safeSessionStorage.getItem("melodymap.chunk_recovery");
        const now = Date.now();
        if (!lastAttempt || now - Number(lastAttempt) > 8000) {
          safeSessionStorage.setItem("melodymap.chunk_recovery", String(now));
          window.location.reload();
        }
      } catch {}
    };
    window.addEventListener("vite:preloadError", handlePreloadError);
    return () => {
      window.removeEventListener("vite:preloadError", handlePreloadError);
    };
  }, []);

  // Set up native deep-link auth listener for Android OAuth return
  useEffect(() => {
    const cleanup = setupNativeAuthListeners(() => {
      void router.navigate({ to: "/", replace: true });
    });
    return cleanup;
  }, [router]);

  // Handle incoming web auth callbacks (email confirmations, PKCE, OAuth)
  useEffect(() => {
    if (typeof window !== "undefined" && isAuthCallbackUrl(window.location.href)) {
      void handleAuthCallback(window.location.href, undefined, {
        onSuccess: () => {
          void router.navigate({ to: "/", replace: true });
        },
        onError: (err) => {
          console.warn("[Root] Web auth callback notice:", err.message);
          if (typeof navigator !== "undefined" && navigator.onLine === false) return;
          if (hasStoredSession()) return;
          void router.navigate({ to: "/auth", replace: true });
        },
      });
    }
  }, [router]);

  // Register the service worker for PWA / offline support, purge stale caches, and auto-update
  useEffect(() => {
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      // Purge any lingering legacy caches from previous versions
      if ("caches" in window) {
        window.caches.keys().then((keys) => {
          keys.forEach((key) => {
            if (key.includes("v1") || key.includes("v2") || key.includes("v3")) {
              window.caches.delete(key);
            }
          });
        }).catch(() => {});
      }

      navigator.serviceWorker
        .register("/sw.js")
        .then((reg) => {
          reg.update().catch(() => {});

          // If a new worker is waiting, activate immediately
          if (reg.waiting) {
            reg.waiting.postMessage("skipWaiting");
          }

          reg.addEventListener("updatefound", () => {
            const newWorker = reg.installing;
            if (newWorker) {
              newWorker.addEventListener("statechange", () => {
                if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                  newWorker.postMessage("skipWaiting");
                }
              });
            }
          });
        })
        .catch((err) => {
          if (import.meta.env.DEV) {
            console.debug("[MelodyMap] SW registration failed:", err);
          }
        });

      let refreshing = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!refreshing) {
          refreshing = true;
          window.location.reload();
        }
      });
    }
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <main id="main-content" role="main" className="min-h-screen w-full">
          {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
          <Outlet />
        </main>
      </ErrorBoundary>
    </QueryClientProvider>
  );
}
