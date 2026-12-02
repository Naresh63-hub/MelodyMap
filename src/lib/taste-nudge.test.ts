import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { safeStorage } from "./safe-storage";
import {
  TASTE_NUDGE_DISMISS_COOLDOWN_MS,
  TASTE_NUDGE_DISMISS_COUNT_KEY,
  TASTE_NUDGE_DISMISSED_AT_KEY,
  TASTE_NUDGE_FIRST_TIP_KEY,
  TASTE_NUDGE_MAX_DISMISS_COOLDOWN_MS,
  TASTE_NUDGE_SHOWN_AT_KEY,
  TASTE_NUDGE_SHOWN_COOLDOWN_MS,
  consumeFirstActionRecommendationTip,
  evaluateTasteNudge,
  markTasteNudgeActed,
  markTasteNudgeDismissed,
  markTasteNudgeShown,
} from "./taste-nudge";

describe("Taste Nudge (Option A + Section 3 Anti-Annoyance)", () => {
  const baseNow = 1_700_000_000_000;

  beforeEach(() => {
    safeStorage.removeItem(TASTE_NUDGE_SHOWN_AT_KEY);
    safeStorage.removeItem(TASTE_NUDGE_DISMISSED_AT_KEY);
    safeStorage.removeItem(TASTE_NUDGE_DISMISS_COUNT_KEY);
    safeStorage.removeItem(TASTE_NUDGE_FIRST_TIP_KEY);
  });

  it("triggers on high completion (>= 70% listened on track >= 30s)", () => {
    const res = evaluateTasteNudge({
      trackId: "saavn:123",
      isPlaying: true,
      positionSeconds: 150,
      durationSeconds: 200,
      likesCount: 0,
      downloadsCount: 0,
      now: baseNow,
    });
    expect(res).toEqual({ shouldShow: true, reason: "high_completion" });
  });

  it("triggers on song replay in current session", () => {
    const res = evaluateTasteNudge({
      trackId: "saavn:123",
      isPlaying: true,
      trackPlayCount: 2,
      positionSeconds: 12,
      durationSeconds: 200,
      likesCount: 1,
      downloadsCount: 0,
      now: baseNow,
    });
    expect(res).toEqual({ shouldShow: true, reason: "replay" });
  });

  it("triggers on cold start after 2+ songs played when engagement is 0", () => {
    const res = evaluateTasteNudge({
      trackId: "saavn:456",
      isPlaying: true,
      sessionTracksPlayed: 2,
      positionSeconds: 25,
      durationSeconds: 220,
      likesCount: 0,
      downloadsCount: 0,
      now: baseNow,
    });
    expect(res).toEqual({ shouldShow: true, reason: "cold_start" });
  });

  it("auto-disables once user already has 3+ likes and downloads combined", () => {
    const res = evaluateTasteNudge({
      trackId: "saavn:789",
      isPlaying: true,
      positionSeconds: 180,
      durationSeconds: 200,
      likesCount: 2,
      downloadsCount: 1,
      now: baseNow,
    });
    expect(res.shouldShow).toBe(false);
  });

  it("enforces max 1 nudge per session and 3-day shown cooldown", () => {
    expect(
      evaluateTasteNudge({
        trackId: "saavn:123",
        isPlaying: true,
        positionSeconds: 150,
        durationSeconds: 200,
        shownThisSession: true,
        now: baseNow,
      }).shouldShow,
    ).toBe(false);

    markTasteNudgeShown(baseNow);
    expect(
      evaluateTasteNudge({
        trackId: "saavn:123",
        isPlaying: true,
        positionSeconds: 150,
        durationSeconds: 200,
        now: baseNow + TASTE_NUDGE_SHOWN_COOLDOWN_MS - 1000,
      }).shouldShow,
    ).toBe(false);

    expect(
      evaluateTasteNudge({
        trackId: "saavn:123",
        isPlaying: true,
        positionSeconds: 150,
        durationSeconds: 200,
        now: baseNow + TASTE_NUDGE_SHOWN_COOLDOWN_MS + 1000,
      }).shouldShow,
    ).toBe(true);
  });

  it("respects 7-day dismissal cooldown and expands to 30 days on 2nd dismissal", () => {
    markTasteNudgeDismissed(baseNow);
    expect(
      evaluateTasteNudge({
        trackId: "saavn:123",
        isPlaying: true,
        positionSeconds: 150,
        durationSeconds: 200,
        now: baseNow + TASTE_NUDGE_DISMISS_COOLDOWN_MS - 1000,
      }).shouldShow,
    ).toBe(false);

    const afterFirstSnooze = baseNow + TASTE_NUDGE_DISMISS_COOLDOWN_MS + 1000;
    expect(
      evaluateTasteNudge({
        trackId: "saavn:123",
        isPlaying: true,
        positionSeconds: 150,
        durationSeconds: 200,
        now: afterFirstSnooze,
      }).shouldShow,
    ).toBe(true);

    // 2nd dismissal triggers 30-day quiet window
    markTasteNudgeDismissed(afterFirstSnooze);
    expect(
      evaluateTasteNudge({
        trackId: "saavn:123",
        isPlaying: true,
        positionSeconds: 150,
        durationSeconds: 200,
        now: afterFirstSnooze + TASTE_NUDGE_DISMISS_COOLDOWN_MS + 1000,
      }).shouldShow,
    ).toBe(false);

    expect(
      evaluateTasteNudge({
        trackId: "saavn:123",
        isPlaying: true,
        positionSeconds: 150,
        durationSeconds: 200,
        now: afterFirstSnooze + TASTE_NUDGE_MAX_DISMISS_COOLDOWN_MS + 1000,
      }).shouldShow,
    ).toBe(true);
  });

  it("never stacks over blocking overlays, ignores podcasts, and ignores already-saved tracks", () => {
    expect(
      evaluateTasteNudge({
        trackId: "saavn:123",
        isPlaying: true,
        positionSeconds: 150,
        durationSeconds: 200,
        hasBlockingOverlay: true,
        now: baseNow,
      }).shouldShow,
    ).toBe(false);

    expect(
      evaluateTasteNudge({
        trackId: "podcast:ep:123",
        isPodcast: true,
        isPlaying: true,
        positionSeconds: 1500,
        durationSeconds: 1800,
        now: baseNow,
      }).shouldShow,
    ).toBe(false);

    expect(
      evaluateTasteNudge({
        trackId: "saavn:123",
        isPlaying: true,
        positionSeconds: 150,
        durationSeconds: 200,
        isTrackLiked: true,
        isTrackDownloaded: true,
        now: baseNow,
      }).shouldShow,
    ).toBe(false);
  });

  it("markTasteNudgeActed enforces cooldown", () => {
    markTasteNudgeActed(baseNow);
    expect(
      evaluateTasteNudge({
        trackId: "saavn:123",
        isPlaying: true,
        positionSeconds: 150,
        durationSeconds: 200,
        now: baseNow + 60_000,
      }).shouldShow,
    ).toBe(false);
  });

  it("consumeFirstActionRecommendationTip fires once for early actions", () => {
    expect(consumeFirstActionRecommendationTip(1)).toBe(true);
    expect(consumeFirstActionRecommendationTip(2)).toBe(false);
  });

  it("TasteNudgeCoachmark provides non-blocking floating UI with Like, Download, and Got it actions", () => {
    const coachmarkSource = readFileSync(
      resolve(__dirname, "../components/music/ui/TasteNudgeCoachmark.tsx"),
      "utf-8",
    );
    expect(coachmarkSource).toContain("Like song");
    expect(coachmarkSource).toContain("Download");
    expect(coachmarkSource).toContain("Got it");
    expect(coachmarkSource).toContain("fixed bottom-24 right-4");
  });
});
