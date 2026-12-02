import { useState } from "react";
import { Sparkles, Check, X, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { triggerHaptic } from "@/lib/haptics";
import {
  FEEDBACK_CATEGORIES,
  type FeedbackCategory,
  getAppPlatform,
  submitAppFeedback,
  markFeedbackDismissed,
  markFeedbackOptOut,
} from "@/lib/feedback";

interface WebFeedbackPromptProps {
  userId?: string | null | undefined;
  isGuest?: boolean | undefined;
  isNewListener?: boolean | undefined;
  onDismiss: () => void;
}

const RATING_EMOJIS = [
  { score: 1, emoji: "😡", label: "Terrible" },
  { score: 2, emoji: "😕", label: "Poor" },
  { score: 3, emoji: "😐", label: "Okay" },
  { score: 4, emoji: "😊", label: "Good" },
  { score: 5, emoji: "😍", label: "Loved it" },
];

export function WebFeedbackPrompt({
  userId,
  isGuest = true,
  isNewListener = false,
  onDismiss,
}: WebFeedbackPromptProps) {
  const [rating, setRating] = useState<number | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<FeedbackCategory[]>([]);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const toggleCategory = (cat: FeedbackCategory) => {
    triggerHaptic("selection");
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const handleSubmit = async () => {
    if (!rating) return;
    setSubmitting(true);
    triggerHaptic("selection");

    try {
      await submitAppFeedback({
        rating,
        categories: selectedCategories,
        comment,
        userId,
        isGuest,
        platform: getAppPlatform(),
      });
      setSubmitted(true);
      setTimeout(() => {
        onDismiss();
      }, 1800);
    } catch {
      onDismiss();
    } finally {
      setSubmitting(false);
    }
  };

  const handleDismiss = () => {
    triggerHaptic("selection");
    markFeedbackDismissed();
    onDismiss();
  };

  const handleOptOut = () => {
    triggerHaptic("selection");
    markFeedbackOptOut();
    onDismiss();
  };

  return (
    <div
      role="region"
      aria-label="Experience Feedback"
      className="fixed bottom-24 right-4 sm:right-6 max-lg:bottom-[calc(142px+var(--mm-inset-bottom,0px))] z-40 max-w-sm w-[calc(100vw-2rem)] sm:w-96 rounded-2xl border border-[#E9DDFD] dark:border-purple-800/40 bg-white/95 dark:bg-[#160F29]/95 backdrop-blur-xl p-4 shadow-2xl shadow-purple-950/15 text-[#1A1033] dark:text-white animate-slide-up pointer-events-auto"
    >
      {submitted ? (
        <div className="py-3 flex items-center gap-3">
          <div className="h-9 w-9 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <Check className="h-5 w-5 stroke-[2.5]" />
          </div>
          <div>
            <p className="text-xs font-bold text-foreground">Thank you for your feedback!</p>
            <p className="text-[11px] text-muted-foreground">It helps make MelodyMap better.</p>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Top Bar with Title, New Listener Badge, and Close */}
          <div className="flex items-start justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-xs font-bold text-primary">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Enjoying MelodyMap?</span>
              </span>
              {isNewListener && (
                <span className="px-2 py-0.5 rounded-full text-[9px] font-semibold uppercase tracking-wider bg-primary/10 text-primary border border-primary/20">
                  Quick Pulse
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Dismiss feedback"
              className="h-6 w-6 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <p className="text-xs text-[#716A80] dark:text-[#A69ABD]">
            {isNewListener
              ? "How is your first impression of MelodyMap so far?"
              : "How is your listening experience so far?"}
          </p>

          {/* Emoji row */}
          <div className="flex items-center justify-between gap-1 py-1">
            {RATING_EMOJIS.map((r) => {
              const isSelected = rating === r.score;
              return (
                <button
                  key={r.score}
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    setRating(r.score);
                  }}
                  title={r.label}
                  className={cn(
                    "flex flex-col items-center gap-0.5 p-1.5 rounded-xl transition-all cursor-pointer flex-1",
                    isSelected
                      ? "bg-primary/15 border-2 border-primary scale-105 shadow-xs"
                      : "hover:bg-muted/60 active:scale-95"
                  )}
                >
                  <span className="text-xl sm:text-2xl select-none" role="img" aria-label={r.label}>
                    {r.emoji}
                  </span>
                  <span
                    className={cn(
                      "text-[9px] font-medium leading-tight truncate",
                      isSelected ? "text-primary font-bold" : "text-muted-foreground"
                    )}
                  >
                    {r.label}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Expandable fields once rating is picked */}
          {rating !== null ? (
            <div className="space-y-2.5 pt-1 animate-fade-in">
              <p className="text-[11px] font-semibold text-foreground/85">
                {rating <= 3 ? "What can we improve first? (Optional)" : "What are you loving most? (Optional)"}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {FEEDBACK_CATEGORIES.slice(0, 6).map((cat) => {
                  const isSelected = selectedCategories.includes(cat);
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => toggleCategory(cat)}
                      className={cn(
                        "px-2.5 py-1 rounded-full text-[11px] font-medium transition-all cursor-pointer",
                        isSelected
                          ? "bg-primary text-white shadow-xs"
                          : "bg-chip text-muted-foreground hover:text-foreground border border-hair"
                      )}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>

              <input
                type="text"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder={rating <= 3 ? "Tell us what felt off..." : "Share a quick thought... (Optional)"}
                className="w-full rounded-xl bg-card border border-border p-2.5 text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
              />

              <div className="flex items-center justify-between pt-1 gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDismiss}
                    className="text-[11px] font-semibold text-muted-foreground hover:text-foreground py-1 px-2 cursor-pointer"
                  >
                    Maybe later
                  </button>
                  <button
                    type="button"
                    onClick={handleOptOut}
                    className="text-[10px] text-muted-foreground/70 hover:text-foreground py-1 px-1 cursor-pointer"
                  >
                    Don&apos;t ask again
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 mm-btn-gradient py-1.5 px-3.5 rounded-xl text-xs font-bold text-white shadow-xs active:scale-95 cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3 h-3" />
                  <span>{submitting ? "Sending..." : "Send"}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between pt-0.5 text-[10px] text-muted-foreground">
              <button
                type="button"
                onClick={handleDismiss}
                className="hover:text-foreground font-medium cursor-pointer"
              >
                Maybe later
              </button>
              <button
                type="button"
                onClick={handleOptOut}
                className="hover:text-foreground/80 cursor-pointer"
              >
                Don&apos;t ask again
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
