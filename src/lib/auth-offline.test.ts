import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { safeStorage } from "@/lib/safe-storage";
import {
  getInitialCachedAuthState,
  saveCachedAuth,
  clearCachedAuth,
  hasStoredSession,
  CACHED_AUTH_STORAGE_KEY,
} from "@/lib/auth";

describe("Offline-First Persistent Login & Offline Mode Suite", () => {
  const routesSource = readFileSync(
    resolve(__dirname, "../routes/index.tsx"),
    "utf-8"
  );

  beforeEach(() => {
    safeStorage.clear();
  });

  afterEach(() => {
    safeStorage.clear();
    vi.restoreAllMocks();
  });

  describe("Offline Session Resilience", () => {
    it("preserves authenticated session when device is offline even if access token is expired", () => {
      // Mock navigator.onLine as false (offline)
      const originalOnLine = navigator.onLine;
      Object.defineProperty(navigator, "onLine", {
        value: false,
        configurable: true,
      });

      try {
        const expiredOfflineSession = {
          currentSession: {
            expires_at: Math.floor(Date.now() / 1000) - 7200, // Expired 2 hours ago
            user: {
              id: "offline-traveler-456",
              email: "traveler@melodymap.com",
              is_anonymous: false,
              user_metadata: { display_name: "Offline Traveler" },
            },
          },
        };

        safeStorage.setItem(
          "sb-project-auth-token",
          JSON.stringify(expiredOfflineSession)
        );

        const authState = getInitialCachedAuthState();
        expect(authState.userId).toBe("offline-traveler-456");
        expect(authState.isCloudAuth).toBe(true);
        expect(authState.email).toBe("traveler@melodymap.com");
        expect(authState.profile?.display_name).toBe("Offline Traveler");
      } finally {
        Object.defineProperty(navigator, "onLine", {
          value: originalOnLine,
          configurable: true,
        });
      }
    });

    it("restores user instantly when refresh_token is present without waiting for network", () => {
      const activeSessionWithRefresh = {
        currentSession: {
          expires_at: Math.floor(Date.now() / 1000) - 300, // Token expired 5 mins ago
          refresh_token: "mock-valid-refresh-token",
          user: {
            id: "online-instant-789",
            email: "instant@melodymap.com",
            is_anonymous: false,
            user_metadata: { full_name: "Instant Listener" },
          },
        },
      };

      safeStorage.setItem(
        "sb-instant-auth-token",
        JSON.stringify(activeSessionWithRefresh)
      );

      const authState = getInitialCachedAuthState();
      expect(authState.userId).toBe("online-instant-789");
      expect(authState.isCloudAuth).toBe(true);
      expect(authState.email).toBe("instant@melodymap.com");
      expect(authState.profile?.display_name).toBe("Instant Listener");
    });

    it("clears cached auth immediately when user explicitly signs out", () => {
      // 1. Initial cached auth
      saveCachedAuth({
        userId: "signed-out-user",
        isCloudAuth: true,
        email: "user@melodymap.com",
        profile: {
          id: "signed-out-user",
          display_name: "Listener",
          avatar_url: null,
          email: "user@melodymap.com",
        },
      });

      // 2. Explicit sign out
      clearCachedAuth();

      const authState = getInitialCachedAuthState();
      expect(authState.userId).toBeNull();
      expect(authState.isCloudAuth).toBe(false);
      expect(safeStorage.getItem(CACHED_AUTH_STORAGE_KEY)).toBeNull();
    });

    it("saveCachedAuth and clearCachedAuth write and remove storage correctly", () => {
      saveCachedAuth({
        userId: "test-user-1",
        isCloudAuth: true,
        email: "test@example.com",
        profile: {
          id: "test-user-1",
          display_name: "Test",
          avatar_url: null,
          email: "test@example.com",
        },
      });

      expect(safeStorage.getItem(CACHED_AUTH_STORAGE_KEY)).toContain("test-user-1");

      clearCachedAuth();
      expect(safeStorage.getItem(CACHED_AUTH_STORAGE_KEY)).toBeNull();
    });

    it("hasStoredSession returns true if any valid session exists and false when empty", () => {
      expect(hasStoredSession()).toBe(false);

      // Check with Supabase auth token
      safeStorage.setItem("sb-proj-auth-token", JSON.stringify({ user: { id: "u-1" } }));
      expect(hasStoredSession()).toBe(true);

      safeStorage.clear();
      expect(hasStoredSession()).toBe(false);

      // Check with cached auth key
      saveCachedAuth({
        userId: "u-cached",
        isCloudAuth: true,
        email: "c@test.com",
        profile: null,
      });
      expect(hasStoredSession()).toBe(true);
    });

    it("verifies user session persists and redirect guard blocks /auth navigation when opening offline with an existing session", () => {
      // 1. Simulate user had logged in on an older version (only sb-*-auth-token exists)
      const olderSession = {
        currentSession: {
          expires_at: Math.floor(Date.now() / 1000) - 10000, // Expired hours ago
          user: {
            id: "persisted-listener-999",
            email: "listener@melodymap.com",
            is_anonymous: false,
            user_metadata: { display_name: "Melody User" },
          },
        },
      };
      safeStorage.setItem("sb-myproject-auth-token", JSON.stringify(olderSession));

      // 2. Offline startup
      const originalOnLine = navigator.onLine;
      Object.defineProperty(navigator, "onLine", { value: false, configurable: true });

      try {
        const initialState = getInitialCachedAuthState();
        expect(initialState.userId).toBe("persisted-listener-999");
        expect(hasStoredSession()).toBe(true);

        // 3. Simulate routes/index.tsx redirect guard evaluation
        const isGuest = safeStorage.getItem("melodymap.guest_mode") === "true";
        const isDeviceOffline = typeof navigator !== "undefined" && navigator.onLine === false;
        const hasStored = hasStoredSession();
        const wouldRedirectToAuth = !isDeviceOffline && (!initialState.userId && !isGuest && !hasStored);

        // Under NO circumstances should it redirect to /auth
        expect(wouldRedirectToAuth).toBe(false);
        expect(isDeviceOffline).toBe(true);

        // 4. Even if Android WebView incorrectly reports navigator.onLine as true when offline:
        const wouldRedirectIfOnlineBug = !initialState.userId && !isGuest && !hasStored;
        expect(wouldRedirectIfOnlineBug).toBe(false); // Protected by both userId and hasStored!
      } finally {
        Object.defineProperty(navigator, "onLine", { value: originalOnLine, configurable: true });
      }
    });
  });

  describe("Offline Route Protection & Banner Verification", () => {
    it("verifies routes/index.tsx prevents redirect to /auth when device is offline or has stored session", () => {
      expect(routesSource).toContain("const isDeviceOffline = typeof navigator !== \"undefined\" && navigator.onLine === false;");
      expect(routesSource).toContain("if (isDeviceOffline) return;");
      expect(routesSource).toContain("const hasStored = hasStoredSession();");
      expect(routesSource).toContain("if (!auth.userId && !isGuest && !hasStored)");
    });

    it("verifies routes/index.tsx tracks online/offline state dynamically", () => {
      expect(routesSource).toContain("window.addEventListener(\"online\", handleOnline);");
      expect(routesSource).toContain("window.addEventListener(\"offline\", handleOffline);");
      expect(routesSource).toContain("window.removeEventListener(\"online\", handleOnline);");
      expect(routesSource).toContain("window.removeEventListener(\"offline\", handleOffline);");
    });

    it("verifies routes/index.tsx renders Option 3 Offline Mode Banner with Downloads action", () => {
      expect(routesSource).toContain("Offline Mode");
      expect(routesSource).toContain("No internet connection. Playing your downloaded & saved music.");
      expect(routesSource).toContain("WifiOff");
      expect(routesSource).toContain("downloadedTracks.length > 0");
      expect(routesSource).toContain('onClick={() => setTab("downloads")}');
    });

    it("verifies offline interaction stability: no Explore infinite loop, no reload on chunk error, and no skip cascade", () => {
      const rootSource = readFileSync(resolve(__dirname, "../routes/__root.tsx"), "utf-8");
      const appModalsSource = readFileSync(
        resolve(__dirname, "../components/music/layout/AppModals.tsx"),
        "utf-8",
      );
      const errorBoundarySource = readFileSync(
        resolve(__dirname, "../components/music/ErrorBoundary.tsx"),
        "utf-8",
      );
      const audioPlayerSource = readFileSync(
        resolve(__dirname, "./use-audio-player.ts"),
        "utf-8",
      );

      // 1. Explore tab only auto-populates once per tab visit and skips when offline
      expect(routesSource).toContain("exploreAutoAttemptedRef");
      expect(routesSource).toContain("if (!hydrated || isDeviceOffline()) return;");

      // 2. Core playback/settings modals are statically imported via AppModals (never crash offline on tap)
      expect(routesSource).toContain('from "@/components/music/layout/AppModals"');
      expect(appModalsSource).toContain('from "@/components/music/ui/FullScreenPlayer"');
      expect(appModalsSource).toContain('from "@/components/music/ui/SongOptionsModal"');
      expect(appModalsSource).toContain("function safeLazy");

      // 3. Root vite:preloadError and ErrorBoundary never reload page while offline
      expect(rootSource).toContain("navigator.onLine === false");
      expect(rootSource).toContain("event.preventDefault()");
      expect(errorBoundarySource).toContain("navigator.onLine === false");

      // 4. Offline non-downloaded song click checks hasDownload before replacing queue/current
      expect(routesSource).toContain("if (isDeviceOffline() && !downloadedIdsRef.current.has(track.id))");
      expect(routesSource).toContain("You're offline. This song isn't downloaded.");

      // 5. Audio error handler probes real connectivity before 5x reconnect or goNext skip loop
      expect(audioPlayerSource).toContain("async function probeLikelyOffline");
      expect(audioPlayerSource).toContain("void probeLikelyOffline().then");
    });
  });
});
