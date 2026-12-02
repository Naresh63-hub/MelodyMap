import { Capacitor } from "@capacitor/core";
import { supabase } from "./supabase";
import { safeStorage } from "./safe-storage";
import { CURRENT_APP_VERSION } from "./app-update";

export const FEEDBACK_CATEGORIES = [
  "Sound Quality",
  "Song Recommendations",
  "Search & Discovery",
  "App Speed & Smoothness",
  "Design & Layout",
  "Lyrics & Player",
] as const;

export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export interface AppFeedbackPayload {
  rating: number; // 1 - 5
  categories?: string[] | undefined;
  comment?: string | undefined;
  userId?: string | null | undefined;
  isGuest?: boolean | undefined;
  platform?: "android" | "web" | "desktop" | undefined;
  metadata?: Record<string, unknown> | undefined;
}

const STORAGE_KEY_STATUS = "melodymap.feedback_status";
const STORAGE_KEY_DISMISSED_AT = "melodymap.feedback_dismissed_at";
const STORAGE_KEY_DISMISS_COUNT = "melodymap.feedback_dismiss_count";
const STORAGE_KEY_SUBMITTED_AT = "melodymap.feedback_submitted_at";
const STORAGE_KEY_SUBMITTED_VERSION = "melodymap.feedback_submitted_version";
const STORAGE_KEY_BACKUP = "melodymap.last_feedback";

export const NEW_USER_SNOOZE_MS = 12 * 60 * 60 * 1000; // 12 hours for new listeners
export const REPEAT_SNOOZE_MS = 3 * 24 * 60 * 60 * 1000; // 3 days after 2nd snooze
export const SUBMITTED_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000; // 30 days periodic check-in
export const VERSION_UPGRADE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days after major update

/**
 * Checks whether the listener is eligible for an in-app experience feedback pulse:
 * - Respects permanent "opt_out" ("Don't ask again")
 * - Snoozes gracefully on "dismissed" ("Maybe later": 12h for first/new-user snooze, 3d for second, auto-quiet after 3 snoozes)
 * - Allows gentle periodic re-check after 30 days (or 7 days after an app version upgrade) post-submission
 * - Requires meaningful usage: >= 1 played song, >= 1 like/download, or >= 90s active session
 */
export function shouldPromptFeedback({
  historyCount = 0,
  likesCount = 0,
  downloadsCount = 0,
  sessionDurationSeconds = 0,
  now = Date.now(),
  appVersion = CURRENT_APP_VERSION,
}: {
  historyCount?: number;
  likesCount?: number;
  downloadsCount?: number;
  sessionDurationSeconds?: number;
  now?: number;
  appVersion?: string;
}): boolean {
  const currentStatus = safeStorage.getItem(STORAGE_KEY_STATUS);
  if (currentStatus === "opt_out") {
    return false;
  }

  if (currentStatus === "dismissed") {
    const dismissedAt = Number(safeStorage.getItem(STORAGE_KEY_DISMISSED_AT) || "0");
    const dismissCount = Number(safeStorage.getItem(STORAGE_KEY_DISMISS_COUNT) || "1");
    if (dismissCount >= 3) {
      return false;
    }
    const snoozeDuration = dismissCount <= 1 ? NEW_USER_SNOOZE_MS : REPEAT_SNOOZE_MS;
    if (!dismissedAt || now - dismissedAt < snoozeDuration) {
      return false;
    }
  }

  if (currentStatus === "submitted") {
    const submittedAt = Number(safeStorage.getItem(STORAGE_KEY_SUBMITTED_AT) || "0");
    const submittedVersion = safeStorage.getItem(STORAGE_KEY_SUBMITTED_VERSION);
    if (!submittedAt) return false;
    const elapsed = now - submittedAt;
    const isNewVersion = Boolean(submittedVersion && appVersion && submittedVersion !== appVersion);
    if (isNewVersion) {
      if (elapsed < VERSION_UPGRADE_COOLDOWN_MS) return false;
    } else if (elapsed < SUBMITTED_COOLDOWN_MS) {
      return false;
    }
  }

  const hasPlayedSong = historyCount >= 1;
  const hasEngagement = likesCount >= 1 || downloadsCount >= 1;
  const hasMeaningfulTime = sessionDurationSeconds >= 90;

  return hasPlayedSong || hasEngagement || hasMeaningfulTime;
}

/**
 * Records that the user snoozed/dismissed feedback ("Maybe later").
 * First dismissal snoozes for 12h so new users get checked on again naturally.
 */
export function markFeedbackDismissed(now = Date.now()): void {
  const prevCount = Number(safeStorage.getItem(STORAGE_KEY_DISMISS_COUNT) || "0");
  safeStorage.setItem(STORAGE_KEY_STATUS, "dismissed");
  safeStorage.setItem(STORAGE_KEY_DISMISSED_AT, String(now));
  safeStorage.setItem(STORAGE_KEY_DISMISS_COUNT, String(prevCount + 1));
}

/**
 * Permanently opts the user out of automatic feedback prompts ("Don't ask again").
 */
export function markFeedbackOptOut(): void {
  safeStorage.setItem(STORAGE_KEY_STATUS, "opt_out");
  safeStorage.setItem(STORAGE_KEY_DISMISSED_AT, String(Date.now()));
}

/**
 * Records that the user completed feedback for the current app version.
 */
export function markFeedbackSubmitted(now = Date.now(), appVersion = CURRENT_APP_VERSION): void {
  safeStorage.setItem(STORAGE_KEY_STATUS, "submitted");
  safeStorage.setItem(STORAGE_KEY_SUBMITTED_AT, String(now));
  safeStorage.setItem(STORAGE_KEY_SUBMITTED_VERSION, appVersion);
  safeStorage.setItem(STORAGE_KEY_DISMISS_COUNT, "0");
}

/**
 * Returns detected platform ("android", "web", or "desktop").
 */
export function getAppPlatform(): "android" | "web" | "desktop" {
  if (Capacitor.isNativePlatform()) {
    const platform = Capacitor.getPlatform();
    if (platform === "android") return "android";
    if (platform === "ios") return "android";
  }
  if (typeof window !== "undefined") {
    const ua = navigator.userAgent.toLowerCase();
    if (/android|iphone|ipad|ipod|windows phone/i.test(ua)) {
      return "android";
    }
  }
  return "web";
}

/**
 * Submits feedback to Supabase app_feedback table with fast, non-blocking local backup.
 */
export async function submitAppFeedback(
  payload: AppFeedbackPayload
): Promise<{ success: boolean; error?: string }> {
  markFeedbackSubmitted();

  const finalPlatform = payload.platform || getAppPlatform();
  const cleanPayload = {
    rating: Math.max(1, Math.min(5, Math.round(payload.rating))),
    categories: Array.isArray(payload.categories) ? payload.categories : [],
    comment: payload.comment?.trim() || null,
    user_id: payload.userId || null,
    is_guest: Boolean(payload.isGuest),
    platform: finalPlatform,
    metadata: {
      timestamp: Date.now(),
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "unknown",
      ...payload.metadata,
    },
  };

  // Always save local backup
  try {
    safeStorage.setItem(STORAGE_KEY_BACKUP, JSON.stringify(cleanPayload));
  } catch {}

  try {
    if (supabase) {
      // Fire-and-forget or fast timeout so exit is never held up
      const insertPromise = supabase.from("app_feedback").insert(cleanPayload);
      const timeoutPromise = new Promise<{ error: Error }>((resolve) =>
        setTimeout(() => resolve({ error: new Error("Supabase insert timeout") }), 3000)
      );

      const res = await Promise.race([insertPromise, timeoutPromise]);
      if ((res as any)?.error) {
        console.warn("[Feedback] Supabase feedback insert notice:", (res as any).error.message);
      }
    }
    return { success: true };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.warn("[Feedback] Submission network issue:", errorMsg);
    return { success: true };
  }
}
