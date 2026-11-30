import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { safeStorage } from "@/lib/safe-storage";
import { getOAuthRedirectUrl, isNativeApp } from "@/lib/auth-deep-link";
import { Capacitor } from "@capacitor/core";
import {
  isNativeGoogleAuthSupported,
  getGoogleWebClientId,
  signInWithNativeGoogle,
} from "@/lib/native-google-auth";
import type { User } from "@supabase/supabase-js";

export type Profile = {
  id: string;
  display_name: string | null;
  avatar_url: string | null;
  email?: string | null;
  provider?: string | null;
};

export const CACHED_AUTH_STORAGE_KEY = "melodymap.cached_auth.v1";

export function saveCachedAuth(userAuth: {
  userId: string;
  isCloudAuth: boolean;
  email: string | null;
  profile: Profile | null;
}): void {
  try {
    safeStorage.setItem(CACHED_AUTH_STORAGE_KEY, JSON.stringify(userAuth));
  } catch {}
}

export function clearCachedAuth(): void {
  try {
    safeStorage.removeItem(CACHED_AUTH_STORAGE_KEY);
  } catch {}
}

export function hasStoredSession(): boolean {
  try {
    if (safeStorage.getItem(CACHED_AUTH_STORAGE_KEY)) return true;
    if (safeStorage.getItem("melodymap.local_user")) return true;
    if (safeStorage.getItem("melodymap.guest_mode") === "true") return true;
    const len = safeStorage.length || 0;
    for (let i = 0; i < len; i++) {
      const k = safeStorage.key(i);
      if (k && k.startsWith("sb-") && k.endsWith("-auth-token")) {
        const val = safeStorage.getItem(k);
        if (val && (val.includes('"user"') || val.includes('"access_token"'))) return true;
      }
    }
  } catch {}
  return false;
}

export function getInitialCachedAuthState(): {
  userId: string | null;
  isCloudAuth: boolean;
  email: string | null;
  profile: Profile | null;
} {
  try {
    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;

    // 1. Dedicated persistent cached auth record (primary offline resilience)
    const rawCached = safeStorage.getItem(CACHED_AUTH_STORAGE_KEY);
    if (rawCached) {
      try {
        const parsed = JSON.parse(rawCached);
        if (parsed && typeof parsed === "object" && parsed.userId) {
          return {
            userId: parsed.userId,
            isCloudAuth: Boolean(parsed.isCloudAuth),
            email: parsed.email || null,
            profile: parsed.profile || null,
          };
        }
      } catch {}
    }

    // 2. Scan Supabase session tokens
    const len = safeStorage.length || 0;
    for (let i = 0; i < len; i++) {
      const k = safeStorage.key(i);
      if (k && k.startsWith("sb-") && k.endsWith("-auth-token")) {
        const raw = safeStorage.getItem(k);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            const session = parsed?.currentSession || parsed;
            const user = session?.user;
            const expiresAt = session?.expires_at;
            const isExpired = expiresAt ? expiresAt * 1000 < Date.now() : false;
            const hasRefreshToken = Boolean(session?.refresh_token);

            // Trust session if: not expired, or device is offline, or refresh token is available
            const shouldTrustSession = user?.id && (!isExpired || isOffline || hasRefreshToken);

            if (shouldTrustSession) {
              const isAnonymous = Boolean(user.is_anonymous);
              const userProvider = user.app_metadata?.provider || (isAnonymous ? "anonymous" : "email");
              const displayName =
                user.user_metadata?.["display_name"] ||
                user.user_metadata?.["full_name"] ||
                user.email?.split("@")[0] ||
                "Listener";
              const profileObj: Profile = {
                id: user.id,
                display_name: displayName,
                avatar_url: user.user_metadata?.["avatar_url"] || null,
                email: user.email || null,
                provider: userProvider,
              };

              return {
                userId: user.id,
                isCloudAuth: !isAnonymous,
                email: user.email || null,
                profile: profileObj,
              };
            }
          } catch {}
        }
      }
    }

    const rawLocal = safeStorage.getItem("melodymap.local_user");
    if (rawLocal) {
      const parsed = JSON.parse(rawLocal);
      if (parsed && typeof parsed === "object") {
        const localId = parsed.id || "local-listener";
        return {
          userId: localId,
          isCloudAuth: false,
          email: parsed.email || null,
          profile: {
            id: localId,
            display_name: parsed.name || parsed.display_name || "Listener",
            avatar_url: parsed.avatar_url || null,
          },
        };
      }
    }
  } catch {}

  return {
    userId: null,
    isCloudAuth: false,
    email: null,
    profile: null,
  };
}

/** Session + profile for the signed-in listener backed by Supabase Auth & PostgreSQL */
export function useAuth() {
  const [initialState] = useState(getInitialCachedAuthState);
  const [userId, setUserId] = useState<string | null>(initialState.userId);
  const [isCloudAuth, setIsCloudAuth] = useState(initialState.isCloudAuth);
  const [email, setEmail] = useState<string | null>(initialState.email);
  const [profile, setProfile] = useState<Profile | null>(initialState.profile);
  const [ready, setReady] = useState(false);

  // Sync initial cached auth to CACHED_AUTH_STORAGE_KEY if missing
  useEffect(() => {
    if (initialState.userId && !safeStorage.getItem(CACHED_AUTH_STORAGE_KEY)) {
      saveCachedAuth({
        userId: initialState.userId,
        isCloudAuth: initialState.isCloudAuth,
        email: initialState.email,
        profile: initialState.profile,
      });
    }
  }, [initialState]);

  // Sync profile from Supabase profiles table
  const fetchProfile = useCallback(async (user: User) => {
    try {
      const userProvider = user.app_metadata?.provider || (user.is_anonymous ? "anonymous" : "email");
      const { data, error } = await supabase
        .from("profiles")
        .select("id, display_name, avatar_url, email, provider")
        .eq("id", user.id)
        .maybeSingle();

      let finalProfile: Profile;
      if (data && !error) {
        finalProfile = {
          id: user.id,
          display_name: data.display_name || user.user_metadata?.["display_name"] || user.email?.split("@")[0] || "Listener",
          avatar_url: data.avatar_url || user.user_metadata?.["avatar_url"] || null,
          email: data.email || user.email || null,
          provider: data.provider || userProvider,
        };
      } else {
        // Upsert default profile if not exists
        const fallbackName = user.user_metadata?.["display_name"] || user.user_metadata?.["full_name"] || user.email?.split("@")[0] || "Listener";
        const fallbackAvatar = user.user_metadata?.["avatar_url"] || null;
        try {
          await supabase.from("profiles").upsert({
            id: user.id,
            email: user.email || null,
            provider: userProvider,
            display_name: fallbackName,
            avatar_url: fallbackAvatar,
            updated_at: new Date().toISOString(),
          });
        } catch {
          // Fallback if table does not yet have email/provider columns
          try {
            await supabase.from("profiles").upsert({
              id: user.id,
              display_name: fallbackName,
              avatar_url: fallbackAvatar,
              updated_at: new Date().toISOString(),
            });
          } catch {}
        }

        finalProfile = {
          id: user.id,
          display_name: fallbackName,
          avatar_url: fallbackAvatar,
          email: user.email || null,
          provider: userProvider,
        };
      }

      setProfile(finalProfile);
      saveCachedAuth({
        userId: user.id,
        isCloudAuth: !user.is_anonymous,
        email: user.email || null,
        profile: finalProfile,
      });
    } catch {
      const fallbackProfile: Profile = {
        id: user.id,
        display_name: user.user_metadata?.["display_name"] || user.email?.split("@")[0] || "Listener",
        avatar_url: user.user_metadata?.["avatar_url"] || null,
        email: user.email || null,
        provider: user.app_metadata?.provider || (user.is_anonymous ? "anonymous" : "email"),
      };
      setProfile(fallbackProfile);
      saveCachedAuth({
        userId: user.id,
        isCloudAuth: !user.is_anonymous,
        email: user.email || null,
        profile: fallbackProfile,
      });
    }
  }, []);

  useEffect(() => {
    let mounted = true;

    // Listen to Supabase auth events
    const { data: authListener } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (!mounted) return;

      if (event === "PASSWORD_RECOVERY") {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("melodymap:password-recovery"));
        }
      }

      if (session?.user) {
        setUserId(session.user.id);
        setIsCloudAuth(!session.user.is_anonymous);
        setEmail(session.user.email || null);
        saveCachedAuth({
          userId: session.user.id,
          isCloudAuth: !session.user.is_anonymous,
          email: session.user.email || null,
          profile: {
            id: session.user.id,
            display_name: session.user.user_metadata?.["display_name"] || session.user.email?.split("@")[0] || "Listener",
            avatar_url: session.user.user_metadata?.["avatar_url"] || null,
            email: session.user.email || null,
            provider: session.user.app_metadata?.provider || "email",
          },
        });
        await fetchProfile(session.user);
      } else {
        // When session is null, do NOT wipe user session if we have an active or cached user!
        // Supabase client emits "SIGNED_OUT" or null session on network timeouts, offline, or expired token refreshes.
        if (initialState.userId || safeStorage.getItem(CACHED_AUTH_STORAGE_KEY)) {
          const rawCached = safeStorage.getItem(CACHED_AUTH_STORAGE_KEY);
          if (rawCached) {
            try {
              const parsed = JSON.parse(rawCached);
              if (parsed && typeof parsed === "object" && parsed.userId) {
                setUserId(parsed.userId);
                setIsCloudAuth(Boolean(parsed.isCloudAuth));
                setEmail(parsed.email || null);
                setProfile(parsed.profile || null);
                setReady(true);
                return;
              }
            } catch {}
          }
          if (initialState.userId) {
            setUserId(initialState.userId);
            setIsCloudAuth(initialState.isCloudAuth);
            setEmail(initialState.email);
            setProfile(initialState.profile);
            setReady(true);
            return;
          }
        }

        // Fallback to local guest profile if saved
        const raw = safeStorage.getItem("melodymap.local_user");
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") {
              const localId = parsed.id || "local-listener";
              setUserId(localId);
              setIsCloudAuth(false);
              setEmail(parsed.email || null);
              setProfile({
                id: localId,
                display_name: parsed.name || parsed.display_name || "Listener",
                avatar_url: parsed.avatar_url || null,
              });
              setReady(true);
              return;
            }
          } catch {}
        }

        // Only clear if there is no persistent cached login
        setUserId(null);
        setIsCloudAuth(false);
        setEmail(null);
        setProfile(null);
      }
      setReady(true);
    });

    // Check initial session
    void supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (!mounted) return;
      if (session?.user) {
        setUserId(session.user.id);
        setIsCloudAuth(!session.user.is_anonymous);
        setEmail(session.user.email || null);
        await fetchProfile(session.user);
      }
      setReady(true);
    }).catch(() => {
      if (mounted) setReady(true);
    });

    // Background reconnect sync: refresh session silently when coming back online
    const handleOnline = () => {
      void supabase.auth.getSession().then(async ({ data: { session } }) => {
        if (!mounted) return;
        if (session?.user) {
          setUserId(session.user.id);
          setIsCloudAuth(!session.user.is_anonymous);
          setEmail(session.user.email || null);
          await fetchProfile(session.user);
        }
      }).catch(() => {});
    };

    if (typeof window !== "undefined") {
      window.addEventListener("online", handleOnline);
    }

    return () => {
      mounted = false;
      authListener.subscription.unsubscribe();
      if (typeof window !== "undefined") {
        window.removeEventListener("online", handleOnline);
      }
    };
  }, [fetchProfile]);

  const updateProfile = useCallback(
    async (patch: { display_name?: string; avatar_url?: string }): Promise<{ success: boolean; error?: string }> => {
      if (!userId) return { success: false, error: "Not signed in" };

      const { data: sessionData } = await supabase.auth.getSession();
      const currentUser = sessionData.session?.user;

      if (!currentUser) {
        // Local mode update
        const updated: Profile = {
          id: userId,
          display_name: patch.display_name ?? profile?.display_name ?? "Listener",
          avatar_url: patch.avatar_url ?? profile?.avatar_url ?? null,
        };
        setProfile(updated);
        safeStorage.setItem("melodymap.local_user", JSON.stringify(updated));
        return { success: true };
      }

      try {
        const { error } = await supabase.from("profiles").upsert({
          id: currentUser.id,
          display_name: patch.display_name ?? profile?.display_name ?? "Listener",
          avatar_url: patch.avatar_url ?? profile?.avatar_url ?? null,
          updated_at: new Date().toISOString(),
        });

        if (error) throw error;

        setProfile((prev) => ({
          id: currentUser.id,
          display_name: patch.display_name ?? prev?.display_name ?? "Listener",
          avatar_url: patch.avatar_url ?? prev?.avatar_url ?? null,
        }));

        return { success: true };
      } catch (err: any) {
        console.warn("[Auth] updateProfile error:", err);
        return { success: false, error: err?.message || "Failed to update profile." };
      }
    },
    [userId, profile],
  );

  const updatePassword = useCallback(
    async (newPassword: string): Promise<{ success: boolean; error?: string }> => {
      try {
        const { error } = await supabase.auth.updateUser({ password: newPassword });
        if (error) throw error;
        return { success: true };
      } catch (err: any) {
        console.warn("[Auth] updatePassword error:", err);
        return { success: false, error: err?.message || "Failed to update password." };
      }
    },
    [],
  );

  const signOut = useCallback(async () => {
    try {
      await supabase.auth.signOut();
    } catch (err) {
      console.warn("[Auth] signOut error:", err);
    } finally {
      clearCachedAuth();
      safeStorage.removeItem("melodymap.guest_mode");
      safeStorage.removeItem("melodymap.local_user");
      setUserId(null);
      setIsCloudAuth(false);
      setEmail(null);
      setProfile(null);
    }
  }, []);

  const signInWithGoogle = useCallback(async (): Promise<{ success: boolean; error?: string }> => {
    try {
      const webClientId = getGoogleWebClientId();
      if (isNativeGoogleAuthSupported() && webClientId) {
        const nativeRes = await signInWithNativeGoogle(supabase, webClientId);
        if (nativeRes.success) {
          if (nativeRes.user) {
            await fetchProfile(nativeRes.user);
          }
          return { success: true };
        }
        if (nativeRes.error && !nativeRes.error.toLowerCase().includes("cancel")) {
          console.warn("[Auth] Native Google Auth failed, trying OAuth redirect:", nativeRes.error);
        } else if (nativeRes.error && nativeRes.error.toLowerCase().includes("cancel")) {
          return { success: false, error: "Sign in was cancelled." };
        }
      }

      const redirectUrl = getOAuthRedirectUrl();
      const isNative = Capacitor.isNativePlatform() || isNativeApp();

      if (isNative) {
        const { data, error } = await supabase.auth.signInWithOAuth({
          provider: "google",
          options: {
            redirectTo: redirectUrl,
            skipBrowserRedirect: true,
            queryParams: {
              access_type: "offline",
              prompt: "consent",
            },
          },
        });
        if (error) throw error;
        if (data?.url) {
          if (typeof window !== "undefined") {
            if (window.AndroidGoogleAuth && typeof window.AndroidGoogleAuth.openBrowser === "function") {
              window.AndroidGoogleAuth.openBrowser(data.url);
            } else {
              window.open(data.url, "_system", "noopener,noreferrer");
            }
          }
          return { success: true };
        }
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: redirectUrl,
          queryParams: {
            access_type: "offline",
            prompt: "consent",
          },
        },
      });
      if (error) throw error;
      return { success: true };
    } catch (err: any) {
      console.warn("[Auth] signInWithGoogle error:", err);
      return { success: false, error: err?.message || "Google sign in failed" };
    }
  }, [fetchProfile]);

  const signInWithEmail = useCallback(async (emailInput: string, passwordInput: string) => {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: emailInput.trim(),
        password: passwordInput,
      });
      if (error) throw error;
      if (data.user) {
        await fetchProfile(data.user);
      }
      return { success: true, user: data.user };
    } catch (err: any) {
      return { success: false, error: err?.message || "Sign in failed" };
    }
  }, [fetchProfile]);

  const signUpWithEmail = useCallback(async (emailInput: string, passwordInput: string, name?: string) => {
    try {
      const redirectUrl = typeof window !== "undefined" ? `${window.location.origin}/auth` : undefined;
      const { data, error } = await supabase.auth.signUp({
        email: emailInput.trim(),
        password: passwordInput,
        options: {
          data: {
            display_name: name?.trim() || "",
            full_name: name?.trim() || "",
          },
          ...(redirectUrl ? { emailRedirectTo: redirectUrl } : {}),
        },
      });
      if (error) throw error;
      if (data.user) {
        await fetchProfile(data.user);
      }
      return {
        success: true,
        user: data.user,
        session: data.session,
        requiresVerification: Boolean(data.user && !data.session),
      };
    } catch (err: any) {
      return { success: false, error: err?.message || "Sign up failed" };
    }
  }, [fetchProfile]);

  const resendVerificationEmail = useCallback(async (emailInput: string) => {
    try {
      const redirectUrl = typeof window !== "undefined" ? `${window.location.origin}/auth` : undefined;
      const { error } = await supabase.auth.resend({
        type: "signup",
        email: emailInput.trim(),
        options: redirectUrl ? { emailRedirectTo: redirectUrl } : {},
      });
      if (error) throw error;
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || "Failed to resend verification email" };
    }
  }, []);

  const resetPassword = useCallback(async (emailInput: string) => {
    try {
      const redirectUrl = typeof window !== "undefined" ? `${window.location.origin}/auth` : undefined;
      const { error } = await supabase.auth.resetPasswordForEmail(
        emailInput.trim(),
        redirectUrl ? { redirectTo: redirectUrl } : {},
      );
      if (error) throw error;
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || "Password reset failed" };
    }
  }, []);

  return {
    ready,
    userId,
    isCloudAuth,
    email,
    profile,
    updateProfile,
    updatePassword,
    signOut,
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    resendVerificationEmail,
    resetPassword,
  };
}

export function saveLocalUser(user: {
  id?: string | undefined;
  name: string;
  email?: string | null | undefined;
  avatar_url?: string | null | undefined;
}) {
  const id =
    user.id ||
    "user-" +
      (typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : Date.now());
  safeStorage.setItem(
    "melodymap.local_user",
    JSON.stringify({
      id,
      name: user.name,
      email: user.email,
      avatar_url: user.avatar_url,
    }),
  );
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("melodymap:auth-changed"));
  }
}
