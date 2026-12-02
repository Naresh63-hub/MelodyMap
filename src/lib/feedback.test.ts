import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  shouldPromptFeedback,
  markFeedbackDismissed,
  markFeedbackOptOut,
  markFeedbackSubmitted,
  submitAppFeedback,
  FEEDBACK_CATEGORIES,
  NEW_USER_SNOOZE_MS,
  REPEAT_SNOOZE_MS,
  SUBMITTED_COOLDOWN_MS,
  VERSION_UPGRADE_COOLDOWN_MS,
} from "./feedback";
import { safeStorage } from "./safe-storage";
import { supabase } from "./supabase";

vi.mock("./supabase", () => ({
  supabase: {
    from: vi.fn().mockReturnValue({
      insert: vi.fn().mockResolvedValue({ error: null }),
    }),
  },
}));

describe("Feedback System Rules & Storage", () => {
  beforeEach(() => {
    vi.useRealTimers();
    safeStorage.clear();
    if (typeof localStorage !== "undefined") {
      try { localStorage.clear(); } catch {}
    }
    vi.clearAllMocks();
  });

  it("exposes sensible improvement categories", () => {
    expect(FEEDBACK_CATEGORIES).toContain("Sound Quality");
    expect(FEEDBACK_CATEGORIES).toContain("Song Recommendations");
    expect(FEEDBACK_CATEGORIES).toContain("Search & Discovery");
  });

  it("should not prompt feedback for brand new user with 0 songs and under 90s session", () => {
    const shouldPrompt = shouldPromptFeedback({
      historyCount: 0,
      sessionDurationSeconds: 15,
    });
    expect(shouldPrompt).toBe(false);
  });

  it("prompts feedback once user has listened to at least one song", () => {
    const shouldPrompt = shouldPromptFeedback({
      historyCount: 1,
      sessionDurationSeconds: 10,
    });
    expect(shouldPrompt).toBe(true);
  });

  it("prompts feedback if user has spent at least 90s in meaningful app usage", () => {
    const shouldPrompt = shouldPromptFeedback({
      historyCount: 0,
      sessionDurationSeconds: 95,
    });
    expect(shouldPrompt).toBe(true);
  });

  it("never prompts again once user dismissed the prompt", () => {
    markFeedbackDismissed();
    const shouldPrompt = shouldPromptFeedback({
      historyCount: 5,
      sessionDurationSeconds: 300,
    });
    expect(shouldPrompt).toBe(false);
  });

  it("never prompts again once user submitted feedback", () => {
    markFeedbackSubmitted();
    const shouldPrompt = shouldPromptFeedback({
      historyCount: 5,
      sessionDurationSeconds: 300,
    });
    expect(shouldPrompt).toBe(false);
  });

  it("submits feedback cleanly for guest users without throwing", async () => {
    const res = await submitAppFeedback({
      rating: 5,
      categories: ["Sound Quality"],
      comment: "Great first impression!",
      isGuest: true,
      platform: "web",
    });
    expect(res.success).toBe(true);
    expect(safeStorage.getItem("melodymap.feedback_status")).toBe("submitted");
    expect(safeStorage.getItem("melodymap.last_feedback")).toContain("Great first impression!");
    expect(supabase?.from).toHaveBeenCalledWith("app_feedback");
  });

  it("submits feedback cleanly for authenticated users", async () => {
    const res = await submitAppFeedback({
      rating: 4,
      categories: ["Design & Layout"],
      comment: "Nice purple theme",
      userId: "user-123",
      isGuest: false,
      platform: "android",
    });
    expect(res.success).toBe(true);
    expect(safeStorage.getItem("melodymap.feedback_status")).toBe("submitted");
    expect(supabase?.from).toHaveBeenCalledWith("app_feedback");
  });

  it("triggers when user likes or downloads a track even with zero play history", () => {
    expect(shouldPromptFeedback({ likesCount: 1 })).toBe(true);
    expect(shouldPromptFeedback({ downloadsCount: 1 })).toBe(true);
  });

  it("snoozes for 12h on first dismissal, 3d on second dismissal, and stops after 3 dismissals", () => {
    const t0 = 1_700_000_000_000;
    vi.spyOn(Date, "now").mockReturnValue(t0);

    markFeedbackDismissed();
    expect(shouldPromptFeedback({ historyCount: 2, now: t0 + 1000 })).toBe(false);
    expect(shouldPromptFeedback({ historyCount: 2, now: t0 + NEW_USER_SNOOZE_MS + 1000 })).toBe(true);

    const t1 = t0 + NEW_USER_SNOOZE_MS + 2000;
    vi.spyOn(Date, "now").mockReturnValue(t1);
    markFeedbackDismissed();
    expect(shouldPromptFeedback({ historyCount: 2, now: t1 + NEW_USER_SNOOZE_MS + 1000 })).toBe(false);
    expect(shouldPromptFeedback({ historyCount: 2, now: t1 + REPEAT_SNOOZE_MS + 1000 })).toBe(true);

    const t2 = t1 + REPEAT_SNOOZE_MS + 2000;
    vi.spyOn(Date, "now").mockReturnValue(t2);
    markFeedbackDismissed();
    expect(shouldPromptFeedback({ historyCount: 5, now: t2 + 365 * 24 * 60 * 60 * 1000 })).toBe(false);
  });

  it("never prompts again when user selects permanent opt-out", () => {
    const t0 = 1_700_000_000_000;
    markFeedbackOptOut();
    expect(
      shouldPromptFeedback({
        historyCount: 25,
        likesCount: 10,
        sessionDurationSeconds: 600,
        now: t0 + 365 * 24 * 60 * 60 * 1000,
      })
    ).toBe(false);
  });

  it("re-prompts after 30 days on same version or 7 days after an app upgrade", () => {
    const t0 = 1_700_000_000_000;
    vi.spyOn(Date, "now").mockReturnValue(t0);
    safeStorage.setItem("melodymap.feedback_submitted_version", "1.0.0");
    markFeedbackSubmitted();

    // Still inside 30d cooldown on same version
    expect(
      shouldPromptFeedback({
        historyCount: 5,
        now: t0 + VERSION_UPGRADE_COOLDOWN_MS + 1000,
        appVersion: safeStorage.getItem("melodymap.feedback_submitted_version") ?? "1.0.0",
      })
    ).toBe(false);

    // Re-prompts after 30 days on same version
    expect(
      shouldPromptFeedback({
        historyCount: 5,
        now: t0 + SUBMITTED_COOLDOWN_MS + 1000,
        appVersion: safeStorage.getItem("melodymap.feedback_submitted_version") ?? "1.0.0",
      })
    ).toBe(true);

    // Re-prompts after 7 days when appVersion changed
    expect(
      shouldPromptFeedback({
        historyCount: 5,
        now: t0 + VERSION_UPGRADE_COOLDOWN_MS + 1000,
        appVersion: "99.9.9-upgrade",
      })
    ).toBe(true);
  });
});
