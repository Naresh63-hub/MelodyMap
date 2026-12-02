/**
 * Taste Nudge (Option A + Section 3 Anti-Annoyance Rules)
 *
 * Non-blocking smart coachmark eligibility & cooldown manager that teaches
 * listeners how liking (♡) or downloading (↓) songs sharpens future MelodyMap
 * recommendations, while strictly enforcing frequency caps and auto-disable.
 */

import { safeStorage } from "./safe-storage";

export const TASTE_NUDGE_SHOWN_AT_KEY = "melodymap.taste_nudge.shown_at";
export const TASTE_NUDGE_DISMISSED_AT_KEY = "melodymap.taste_nudge.dismissed_at";
export const TASTE_NUDGE_DISMISS_COUNT_KEY = "melodymap.taste_nudge.dismiss_count";
export const TASTE_NUDGE_FIRST_TIP_KEY = "melodymap.taste_nudge.first_tip_shown";

export const TASTE_NUDGE_SHOWN_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000; // 3 days
export const TASTE_NUDGE_DISMISS_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const TASTE_NUDGE_MAX_DISMISS_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000; // 30 days after 2+ dismissals
export const TASTE_NUDGE_ENGAGEMENT_DISABLE_THRESHOLD = 3;

export type TasteNudgeTriggerReason = "high_completion" | "replay" | "cold_start";

export interface TasteNudgeCheckInput {
  trackId?: string | undefined;
  isPodcast?: boolean | undefined;
  isPlaying?: boolean | undefined;
  isTrackLiked?: boolean | undefined;
  isTrackDownloaded?: boolean | undefined;
  positionSeconds?: number | undefined;
  durationSeconds?: number | undefined;
  trackPlayCount?: number | undefined;
  sessionTracksPlayed?: number | undefined;
  likesCount?: number | undefined;
  downloadsCount?: number | undefined;
  shownThisSession?: boolean | undefined;
  hasBlockingOverlay?: boolean | undefined;
  now?: number | undefined;
}

export interface TasteNudgeDecision {
  shouldShow: boolean;
  reason?: TasteNudgeTriggerReason | undefined;
}

/**
 * Evaluates whether the floating taste nudge coachmark should appear right now.
 * Strictly enforces anti-annoyance rules:
 *  - Never stacks with modals/full-screen overlays
 *  - Auto-disables once user has >= 3 likes + downloads combined
 *  - Caps to once per session + 3-day cooldown after shown + 7-30d cooldown on dismiss
 *  - Fires only on high-intent listening signals (>=70% played, replay, or 2nd+ cold-start song)
 */
export function evaluateTasteNudge({
  trackId,
  isPodcast = false,
  isPlaying = false,
  isTrackLiked = false,
  isTrackDownloaded = false,
  positionSeconds = 0,
  durationSeconds = 0,
  trackPlayCount = 1,
  sessionTracksPlayed = 1,
  likesCount = 0,
  downloadsCount = 0,
  shownThisSession = false,
  hasBlockingOverlay = false,
  now = Date.now(),
}: TasteNudgeCheckInput): TasteNudgeDecision {
  if (!trackId || isPodcast || !isPlaying) {
    return { shouldShow: false };
  }

  // Never stack over modals, sheets, or full-screen player
  if (hasBlockingOverlay || shownThisSession) {
    return { shouldShow: false };
  }

  // Track already saved both ways -> nothing to nudge for this track
  if (isTrackLiked && isTrackDownloaded) {
    return { shouldShow: false };
  }

  // Smart auto-disable: user already knows how likes/downloads train recommendations
  if (likesCount + downloadsCount >= TASTE_NUDGE_ENGAGEMENT_DISABLE_THRESHOLD) {
    return { shouldShow: false };
  }

  // Respect explicit dismissal cooldown (7 days first dismiss, 30 days on 2+)
  const dismissedAt = Number(safeStorage.getItem(TASTE_NUDGE_DISMISSED_AT_KEY) || "0");
  const dismissCount = Number(safeStorage.getItem(TASTE_NUDGE_DISMISS_COUNT_KEY) || "0");
  if (dismissedAt > 0) {
    const dismissCooldown =
      dismissCount >= 2 ? TASTE_NUDGE_MAX_DISMISS_COOLDOWN_MS : TASTE_NUDGE_DISMISS_COOLDOWN_MS;
    if (now - dismissedAt < dismissCooldown) {
      return { shouldShow: false };
    }
  }

  // Respect general 3-day cooldown after last display
  const lastShownAt = Number(safeStorage.getItem(TASTE_NUDGE_SHOWN_AT_KEY) || "0");
  if (lastShownAt > 0 && now - lastShownAt < TASTE_NUDGE_SHOWN_COOLDOWN_MS) {
    return { shouldShow: false };
  }

  // Trigger 1: Replay of the same song in current session (after settling 8s)
  if (trackPlayCount >= 2 && positionSeconds >= 8) {
    return { shouldShow: true, reason: "replay" };
  }

  // Trigger 2: Deep listen (>= 70% of track >= 30s)
  if (durationSeconds >= 30 && positionSeconds / durationSeconds >= 0.7) {
    return { shouldShow: true, reason: "high_completion" };
  }

  // Trigger 3: Cold-start discoverability (0 engagement after playing 2+ tracks for >= 20s)
  if (likesCount + downloadsCount === 0 && sessionTracksPlayed >= 2 && positionSeconds >= 20) {
    return { shouldShow: true, reason: "cold_start" };
  }

  return { shouldShow: false };
}

/** Records that the nudge was displayed (starts the 3-day cooldown). */
export function markTasteNudgeShown(now = Date.now()): void {
  safeStorage.setItem(TASTE_NUDGE_SHOWN_AT_KEY, String(now));
}

/** Records explicit dismissal ("Got it" or close X). */
export function markTasteNudgeDismissed(now = Date.now()): void {
  const prevCount = Number(safeStorage.getItem(TASTE_NUDGE_DISMISS_COUNT_KEY) || "0");
  safeStorage.setItem(TASTE_NUDGE_DISMISSED_AT_KEY, String(now));
  safeStorage.setItem(TASTE_NUDGE_DISMISS_COUNT_KEY, String(prevCount + 1));
  safeStorage.setItem(TASTE_NUDGE_SHOWN_AT_KEY, String(now));
}

/** Records that user acted via the nudge (Like or Download). */
export function markTasteNudgeActed(now = Date.now()): void {
  safeStorage.setItem(TASTE_NUDGE_SHOWN_AT_KEY, String(now));
}

/**
 * Returns true once when a user performs their first like or download,
 * allowing a brief reinforcement toast explaining future recommendation impact.
 */
export function consumeFirstActionRecommendationTip(totalEngagementAfterAction: number): boolean {
  if (totalEngagementAfterAction > TASTE_NUDGE_ENGAGEMENT_DISABLE_THRESHOLD) {
    return false;
  }
  const alreadyShown = safeStorage.getItem(TASTE_NUDGE_FIRST_TIP_KEY);
  if (alreadyShown === "true") {
    return false;
  }
  safeStorage.setItem(TASTE_NUDGE_FIRST_TIP_KEY, "true");
  return true;
}
