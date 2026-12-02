import { X, Trash2, GripVertical, Music2, RotateCw } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Equalizer } from "@/components/music/NowPlayingViz";
import { Button } from "@/components/ui/button";
import type { Track } from "@/lib/library";
import { sameSong } from "@/lib/feed-freshness";

type Props = {
  tracks: Track[];
  index: number;
  isPlaying: boolean;
  onJump: (index: number) => void;
  onRemove: (index: number) => void;
  onClear: () => void;
  onClose: () => void;
  onReorder?: (from: number, to: number) => void;
  onRefreshQueue?: () => void;
  refreshingQueue?: boolean;
  queueUpdated?: boolean;
};

/**
 * Mobile queue panel rendered as a bottom sheet.
 * Shows now playing + upcoming tracks with drag-to-reorder and manual refresh support.
 */
export function MobileQueue({
  tracks,
  index,
  isPlaying,
  onJump,
  onRemove,
  onClear,
  onClose,
  onReorder,
  onRefreshQueue,
  refreshingQueue = false,
  queueUpdated = false,
}: Props) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const current = tracks[index];

  // Deduplicate upcoming: exclude any track matching current, previously played in this queue, or repeated in upcoming
  const seenIds = new Set<string>();
  if (current?.id) seenIds.add(current.id);
  for (let p = 0; p <= index; p++) {
    if (tracks[p]?.id) seenIds.add(tracks[p]!.id);
  }

  const upcomingEntries: { track: Track; realIndex: number }[] = [];
  for (let i = index + 1; i < tracks.length; i++) {
    const t = tracks[i];
    if (!t?.id) continue;
    if (current && (t.id === current.id || sameSong(t, current))) continue;
    if (seenIds.has(t.id) || upcomingEntries.some((item) => sameSong(item.track, t))) continue;
    seenIds.add(t.id);
    upcomingEntries.push({ track: t, realIndex: i });
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col justify-end bg-black/75 backdrop-blur-md animate-fade-in"
      onClick={onClose}
    >
      {/* Sheet */}
      <div
        className="relative max-h-[82vh] w-full max-w-md sm:max-w-lg md:max-w-xl mx-auto flex flex-col rounded-t-3xl bg-background border-t border-hair-strong shadow-2xl animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Handle */}
        <div className="flex justify-center pt-3 pb-1">
          <div className="h-1 w-10 rounded-full bg-chip-strong" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-2 border-b border-hair">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-bold text-foreground">Queue</h3>
            {queueUpdated && !refreshingQueue && (
              <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-primary/15 text-primary border border-primary/30">
                Taste updated
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {onRefreshQueue && (
              <Button
                variant="ghost"
                size="sm"
                onClick={onRefreshQueue}
                disabled={refreshingQueue || tracks.length === 0}
                title={queueUpdated ? "Update upcoming queue with your latest likes & downloads" : "Refresh upcoming queue"}
                aria-label="Refresh upcoming queue"
                className={cn(
                  "text-xs h-8 px-2.5 rounded-full transition-colors",
                  queueUpdated && !refreshingQueue
                    ? "text-primary bg-primary/10 hover:bg-primary/20 font-medium"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <RotateCw className={cn("h-3.5 w-3.5 mr-1", refreshingQueue && "animate-spin text-primary")} />
                {refreshingQueue ? "Updating..." : "Refresh"}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={onClear}
              disabled={tracks.length === 0}
              className="text-muted-foreground hover:text-foreground text-xs"
            >
              <Trash2 className="h-3.5 w-3.5 mr-1" />
              Clear
            </Button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground active:bg-chip"
              aria-label="Close queue"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Track list */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3">
          {/* Now Playing */}
          {current && (
            <div className="mb-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-primary mb-2 px-1 flex items-center gap-1.5">
                <span className="inline-block h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
                Now Playing
              </p>
              <div className="flex items-center gap-3 rounded-xl bg-popover border border-primary/30 p-3 shadow-md">
                <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-card">
                  {current.thumbnail ? (
                    <img src={current.thumbnail} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full items-center justify-center bg-chip">
                      <Music2 className="h-5 w-5 text-foreground/20" />
                    </div>
                  )}
                  {isPlaying && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40">
                      <div className="flex items-end gap-[2px] h-3">
                        {[0, 1, 2].map((j) => (
                          <div
                            key={j}
                            className="w-[2px] rounded-full bg-primary animate-bar"
                            style={{ animationDelay: `${j * 0.15}s`, height: "100%" }}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-foreground">{current.title}</p>
                  <p className="truncate text-xs text-secondary-foreground mt-0.5">{current.artist}</p>
                </div>
                <Equalizer active={isPlaying} className="h-4 w-4 text-primary shrink-0" />
              </div>
            </div>
          )}

          {/* Upcoming */}
          {upcomingEntries.length > 0 && (
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-2 px-1">
                Next Up
              </p>
              <div className="space-y-1">
                {upcomingEntries.map(({ track, realIndex }) => {
                  const isDragging = dragIndex === realIndex;
                  const isOver = overIndex === realIndex;
                  return (
                    <div
                      key={`${track.id}-${realIndex}`}
                      draggable
                      onDragStart={() => setDragIndex(realIndex)}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setOverIndex(null);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setOverIndex(realIndex);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragIndex !== null && dragIndex !== realIndex && onReorder) {
                          onReorder(dragIndex, realIndex);
                        }
                        setDragIndex(null);
                        setOverIndex(null);
                      }}
                      className={cn(
                        "flex items-center gap-3 rounded-xl p-2.5 transition-all",
                        isDragging ? "opacity-40 scale-95 bg-chip" : "active:bg-chip",
                        isOver && dragIndex !== null && dragIndex !== realIndex
                          ? "ring-1 ring-white/20 bg-chip-strong"
                          : "",
                      )}
                    >
                      <span className="cursor-grab active:cursor-grabbing p-1 text-muted-foreground hover:text-foreground transition-colors">
                        <GripVertical className="h-4 w-4 shrink-0" />
                      </span>
                      <button
                        type="button"
                        onClick={() => onJump(realIndex)}
                        className="flex min-w-0 flex-1 items-center gap-3"
                      >
                        <div className="relative h-9 w-9 shrink-0 overflow-hidden rounded-md bg-card">
                          {track.thumbnail ? (
                            <img src={track.thumbnail} alt="" className="h-full w-full object-cover" loading="lazy" />
                          ) : (
                            <div className="flex h-full items-center justify-center bg-chip">
                              <Music2 className="h-3.5 w-3.5 text-foreground/15" />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1 text-left">
                          <p className="truncate text-[13px] font-semibold text-foreground">{track.title}</p>
                          <p className="truncate text-[11px] text-secondary-foreground mt-0.5">{track.artist}</p>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemove(realIndex)}
                        className="h-11 w-11 shrink-0 flex items-center justify-center rounded-full text-muted-foreground active:text-destructive"
                        aria-label={`Remove ${track.title} from queue`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Empty upcoming state */}
          {current && upcomingEntries.length === 0 && (
            <div className="py-8 text-center">
              <p className="text-xs text-muted-foreground">No more songs in queue</p>
              <p className="text-[11px] text-muted-foreground/60 mt-1">Select any song or album to add to Up Next</p>
            </div>
          )}

          {/* Empty state */}
          {tracks.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Music2 className="h-10 w-10 text-foreground/15 mb-3" />
              <p className="text-sm text-muted-foreground">Queue is empty</p>
              <p className="text-xs text-muted-foreground/60 mt-1">Add songs to build your queue</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
