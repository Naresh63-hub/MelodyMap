import { useEffect } from "react";
import { Download, Heart, Sparkles, X } from "lucide-react";
import type { Track } from "@/lib/library";
import type { TasteNudgeTriggerReason } from "@/lib/taste-nudge";
import { triggerHaptic } from "@/lib/haptics";

export interface TasteNudgeCoachmarkProps {
  track: Track;
  reason?: TasteNudgeTriggerReason | undefined;
  isLiked: boolean;
  isDownloaded: boolean;
  onLike: (track: Track) => void;
  onDownload: (track: Track) => void;
  onDismiss: () => void;
  onAutoHide: () => void;
}

/**
 * Option A: Non-blocking floating smart coachmark above MiniPlayer.
 * Invites listeners to Like (♡) or Download (↓) songs they enjoy
 * so MelodyMap personalizes future Made For You & Daily Mix picks.
 */
export function TasteNudgeCoachmark({
  track,
  reason = "high_completion",
  isLiked,
  isDownloaded,
  onLike,
  onDownload,
  onDismiss,
  onAutoHide,
}: TasteNudgeCoachmarkProps) {
  useEffect(() => {
    const timer = setTimeout(() => {
      onAutoHide();
    }, 18_000);
    return () => clearTimeout(timer);
  }, [onAutoHide]);

  const headline =
    reason === "replay"
      ? `On repeat: "${track.title}"?`
      : reason === "cold_start"
        ? "Shape your recommendations"
        : `Enjoying "${track.title}"?`;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Recommendation personalization tip"
      className="pointer-events-auto fixed bottom-24 right-4 sm:right-6 max-lg:left-1/2 max-lg:-translate-x-1/2 max-lg:right-auto max-lg:bottom-[calc(146px+var(--mm-inset-bottom,0px))] z-40 w-[calc(100vw-2rem)] max-w-sm rounded-2xl border border-primary/30 bg-card/95 backdrop-blur-xl p-3.5 shadow-2xl shadow-purple-950/20 ring-1 ring-white/10 animate-slide-up"
    >
      <div className="flex items-start gap-3">
        {/* Track artwork or Sparkles badge */}
        <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-xl border border-hair-strong bg-primary/10 flex items-center justify-center">
          {track.thumbnail ? (
            <img src={track.thumbnail} alt="" className="h-full w-full object-cover" />
          ) : (
            <Sparkles className="h-4 w-4 text-primary" />
          )}
          <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-primary-foreground shadow">
            <Sparkles className="h-2.5 w-2.5" />
          </span>
        </div>

        {/* Message */}
        <div className="min-w-0 flex-1 pr-5">
          <p className="truncate text-xs font-bold text-foreground leading-snug">
            {headline}
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            Like or download songs you love so MelodyMap crafts smarter future mixes.
          </p>
        </div>

        {/* Close button */}
        <button
          type="button"
          onClick={() => {
            triggerHaptic("selection");
            onDismiss();
          }}
          aria-label="Dismiss tip"
          className="absolute right-2.5 top-2.5 flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Action buttons */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!isLiked && (
          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              onLike(track);
            }}
            className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-[11px] font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 active:scale-95 transition-all cursor-pointer"
          >
            <Heart className="h-3 w-3 fill-current" />
            <span>Like song</span>
          </button>
        )}

        {!isDownloaded && (
          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              onDownload(track);
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-hair-strong bg-chip hover:bg-chip-strong px-3 py-1.5 text-[11px] font-semibold text-foreground active:scale-95 transition-all cursor-pointer"
          >
            <Download className="h-3 w-3 text-primary" />
            <span>Download</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            triggerHaptic("selection");
            onDismiss();
          }}
          className="ml-auto rounded-full px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
        >
          Got it
        </button>
      </div>
    </div>
  );
}
