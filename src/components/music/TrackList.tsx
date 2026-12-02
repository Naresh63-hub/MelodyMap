import { useState } from "react";
import {
  Play,
  Plus,
  ThumbsDown,
  Music2,
  Trash2,
  MoreVertical,
} from "lucide-react";
import type { Playlist, Track } from "@/lib/library";
import { Equalizer } from "@/components/music/NowPlayingViz";
import { HeartLikeButton } from "@/components/music/ui/HeartLikeButton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { DownloadThumbnailOverlay, DownloadStatusBadge } from "@/components/music/ui/DownloadAnimation";
import { getOptimizedThumbnailUrl } from "@/lib/network-mode";
import { cleanSongTitle, trackSubtitle, isChannelOrLabelName, getTrackDisplayDuration } from "@/lib/track-metadata";

type Props = {
  tracks: Track[];
  currentId?: string | undefined;
  isPlaying: boolean;
  likedIds: Set<string>;
  dislikedIds?: Set<string> | undefined;
  onPlay: (track: Track, index: number) => void;
  onToggleLike: (track: Track) => void;
  onToggleDislike?: ((track: Track) => void) | undefined;
  onArtistClick?: ((artist: string, track?: Track) => void) | undefined;
  emptyMessage?: string | undefined;
  playlists?: Playlist[] | undefined;
  onAddToPlaylist?: ((playlistId: string, track: Track) => void) | undefined;
  onCreatePlaylistWith?: ((track: Track) => void) | undefined;
  onAddToQueue?: ((track: Track) => void) | undefined;
  downloadedIds?: Set<string> | undefined;
  downloadingIds?: Set<string> | undefined;
  downloadProgress?: Record<string, number> | undefined;
  onDownload?: ((track: Track) => void) | undefined;
  onRemoveDownload?: ((track: Track) => void) | undefined;
  onOpenOptions?: ((track: Track) => void) | undefined;
  variant?: "standard" | "minimal";
};

export function TrackList({
  tracks,
  currentId,
  isPlaying,
  likedIds,
  dislikedIds,
  onPlay,
  onToggleLike,
  onToggleDislike,
  onArtistClick,
  emptyMessage,
  playlists,
  onAddToPlaylist,
  onCreatePlaylistWith,
  onAddToQueue,
  downloadedIds,
  downloadingIds,
  downloadProgress,
  onDownload,
  onRemoveDownload,
  onOpenOptions,
  variant = "standard",
}: Props) {
  const [brokenImgIds, setBrokenImgIds] = useState<Set<string>>(() => new Set());


  if (tracks.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-hair-strong bg-chip-subtle px-5 py-10 text-center">
        <Music2 className="mx-auto h-12 w-12 text-foreground/20 mb-3" />
        <p className="text-sm text-foreground/30">
          {emptyMessage ?? "Nothing here yet."}
        </p>
      </div>
    );
  }

  return (
    <ul className="flex flex-col gap-0.5">
      {tracks.map((track, index) => {
        const active = track.id === currentId;
        const liked = likedIds.has(track.id);
        const isDownloading = Boolean(downloadingIds?.has(track.id));
        const isDownloaded = Boolean(downloadedIds?.has(track.id));
        const progress = downloadProgress?.[track.id];
        return (
          <li
            key={track.id}
            className={cn(
              "group flex items-center gap-3 rounded-xl px-2.5 py-2 transition-all sm:px-3",
              active
                ? "bg-secondary text-primary shadow-xs"
                : "hover:bg-chip",
            )}
          >
            <button
              type="button"
              onClick={() => onPlay(track, index)}
              className="relative h-10 w-10 sm:h-11 sm:w-11 shrink-0 overflow-hidden rounded-md bg-card border border-hair transition-transform duration-150 active:scale-95"
              aria-label={`Play ${track.title}`}
            >
              {track.thumbnail && !brokenImgIds.has(track.id) ? (
                <img
                  src={getOptimizedThumbnailUrl(track.thumbnail)}
                  alt=""
                  loading="lazy"
                  onError={() =>
                    setBrokenImgIds((prev) => {
                      if (prev.has(track.id)) return prev;
                      const next = new Set(prev);
                      next.add(track.id);
                      return next;
                    })
                  }
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-surface text-primary/60">
                  <Music2 className="h-4 w-4" />
                </div>
              )}
              <div className="absolute inset-0 bg-black/40 opacity-0 transition-opacity duration-200 group-hover:opacity-100" />
              <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                {active && isPlaying ? (
                  <div className="flex items-center gap-0.5">
                    <Equalizer active className="h-3.5 w-3.5 text-primary" />
                  </div>
                ) : (
                  <Play className="h-3.5 w-3.5 text-white fill-current ml-0.5" />
                )}
              </span>
              {active && (
                <div className="absolute inset-0 bg-black/40 flex items-center justify-center group-hover:hidden">
                  <Equalizer active className="h-3.5 w-3.5 text-primary" />
                </div>
              )}
              {isDownloading && (
                <DownloadThumbnailOverlay progress={progress} />
              )}
            </button>

            {(() => {
              const displayTitle = cleanSongTitle(track.title) || track.title;
              const displaySubtitle = trackSubtitle(track) || (track.artist && !isChannelOrLabelName(track.artist) ? track.artist : "");
              return (
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onPlay(track, index)}
                    className="block w-full min-w-0 text-left"
                  >
                    <p
                      className={cn(
                        "truncate text-sm font-semibold transition-colors duration-150",
                        active ? "text-primary" : "text-foreground group-hover:text-foreground",
                      )}
                    >
                      {displayTitle}
                    </p>
                  </button>
                  <p className="truncate text-xs text-secondary-foreground group-hover:text-foreground transition-colors duration-150 mt-0.5">
                    {onArtistClick && displaySubtitle ? (
                      <button
                        type="button"
                        onClick={() => onArtistClick(displaySubtitle, track)}
                        className="hover:text-foreground hover:underline transition-colors"
                      >
                        {displaySubtitle}
                      </button>
                    ) : (
                      displaySubtitle
                    )}
                    {track.reason ? ` · ${track.reason}` : ""}
                  </p>
                </div>
              );
            })()}

              {variant !== "minimal" ? (
                <>
                  {/* Song duration time & like button matching reference image */}
                  <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
                    <DownloadStatusBadge
                      isDownloading={isDownloading}
                      isDownloaded={isDownloaded}
                      progress={progress}
                    />
                    <span className="text-xs sm:text-sm tabular-nums text-muted-foreground font-medium">
                      {getTrackDisplayDuration(track)}
                    </span>
                    <HeartLikeButton
                      liked={liked}
                      onToggle={() => onToggleLike(track)}
                      size="md"
                    />
                  </div>

                  {/* Direct Delete Download Button when track is downloaded */}
                  {isDownloaded && onRemoveDownload && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveDownload(track);
                      }}
                      title="Delete downloaded song"
                      aria-label={`Delete downloaded song ${track.title}`}
                      className="rounded-full p-2 text-foreground/40 transition-colors hover:text-red-400 hover:bg-red-500/10 active:scale-95"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}

                  {onToggleDislike && (
                    <button
                      type="button"
                      onClick={() => onToggleDislike(track)}
                      aria-label="Not for me"
                      className="hidden sm:inline-flex rounded-full p-2 text-foreground/40 transition-colors hover:text-red-400 active:scale-95"
                    >
                      <ThumbsDown
                        className={cn(
                          "h-4 w-4 transition-colors",
                          dislikedIds?.has(track.id) && "fill-red-500 text-red-500",
                        )}
                      />
                    </button>
                  )}
                </>
              ) : null}

              {onOpenOptions ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenOptions(track);
                  }}
                  title="Track options"
                  aria-label="Track options"
                  className="rounded-full p-2 text-foreground/40 transition-colors hover:text-foreground hover:bg-chip-strong active:scale-95 shrink-0"
                >
                  <MoreVertical className="h-4 w-4" />
                </button>
              ) : onAddToPlaylist && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label="Add to playlist"
                    className="rounded-full p-2 text-foreground/40 transition-colors hover:text-foreground active:scale-95"
                  >
                    <Plus className="h-4 w-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {onAddToQueue && (
                      <>
                        <DropdownMenuItem onSelect={() => onAddToQueue(track)}>
                          Add to queue
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    )}
                    <DropdownMenuLabel>Add to playlist</DropdownMenuLabel>
                    {(playlists ?? []).map((p) => (
                      <DropdownMenuItem key={p.id} onSelect={() => onAddToPlaylist(p.id, track)}>
                        {p.name}
                      </DropdownMenuItem>
                    ))}
                    {onCreatePlaylistWith && (
                      <>
                        {(playlists ?? []).length > 0 && <DropdownMenuSeparator />}
                        <DropdownMenuItem onSelect={() => onCreatePlaylistWith(track)}>
                          New playlist…
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
          </li>
        );
      })}
    </ul>
  );
}
