import { Search, X } from "lucide-react";
import { TrackList } from "@/components/music/TrackList";
import { Button } from "@/components/ui/button";
import type { Playlist, Track } from "@/lib/library";
import { cn } from "@/lib/utils";

export type LibraryCollectionKind = "likes" | "history" | "downloads";

const COLLECTION_TITLE: Record<LibraryCollectionKind, string> = {
  likes: "Your Favourites",
  downloads: "Downloaded Songs",
  history: "Recently Played",
};

interface LibraryCollectionTabProps {
  kind: LibraryCollectionKind;
  tracks: Track[];
  currentId?: string | undefined;
  isPlaying: boolean;
  likedIds: Set<string>;
  dislikedIds: Set<string>;
  downloadedIds: Set<string>;
  downloadingIds: Set<string>;
  downloadProgress: Record<string, number>;
  playlists: Playlist[];
  historyCount: number;
  historyQuery: string;
  tabDirection: "left" | "right";
  onHistoryQueryChange: (q: string) => void;
  onClearHistory: () => void;
  onPlay: (track: Track, index: number) => void;
  onDownload: (track: Track) => void;
  onRemoveDownload: (track: Track) => void;
  onOpenOptions: (track: Track) => void;
  onToggleLike: (track: Track) => void;
  onToggleDislike: (track: Track) => void;
  onArtistClick: (artist: string, track?: Track) => void;
  onAddToPlaylist: (playlistId: string, track: Track) => void;
  onAddToQueue: (track: Track) => void;
  onCreatePlaylistWith: (track: Track) => void;
}

/** Unified, structured collection view for Favourites, Listening History, and Saved Downloads. */
export function LibraryCollectionTab({
  kind,
  tracks,
  currentId,
  isPlaying,
  likedIds,
  dislikedIds,
  downloadedIds,
  downloadingIds,
  downloadProgress,
  playlists,
  historyCount,
  historyQuery,
  tabDirection,
  onHistoryQueryChange,
  onClearHistory,
  onPlay,
  onDownload,
  onRemoveDownload,
  onOpenOptions,
  onToggleLike,
  onToggleDislike,
  onArtistClick,
  onAddToPlaylist,
  onAddToQueue,
  onCreatePlaylistWith,
}: LibraryCollectionTabProps) {
  const emptyMessage =
    kind === "likes"
      ? "Tap the heart on any song to save your favourites."
      : kind === "downloads"
        ? "No downloaded songs yet. Tap the 3 dots on any song and choose 'Download' to listen offline."
        : historyQuery
          ? `No songs found matching "${historyQuery}" in your history.`
          : "Songs you listen to will appear here.";

  return (
    <div className={cn("space-y-4", tabDirection === "right" ? "animate-slide-right" : "animate-slide-left")}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h2 className="text-xl font-semibold tracking-tight text-foreground">
            {COLLECTION_TITLE[kind]}
          </h2>
          {tracks.length > 0 && (
            <span className="rounded-full bg-chip px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground border border-hair">
              {tracks.length}
            </span>
          )}
        </div>
        {kind === "history" && historyCount > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (typeof window !== "undefined" && window.confirm("Clear playback history?")) {
                onClearHistory();
              }
            }}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            Clear history
          </Button>
        )}
      </div>

      {kind === "history" && historyCount > 0 && (
        <div className="relative flex items-center w-full">
          <Search className="absolute left-3.5 h-4 w-4 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            value={historyQuery}
            onChange={(e) => onHistoryQueryChange(e.target.value)}
            placeholder="Search listening history..."
            className="w-full rounded-xl bg-card border border-hair pl-10 pr-9 py-2 text-base md:text-sm text-foreground shadow-xs placeholder:text-muted-foreground focus:border-primary focus:ring-2 focus:ring-primary/10 focus:outline-none transition-all"
          />
          {historyQuery && (
            <button
              type="button"
              onClick={() => onHistoryQueryChange("")}
              className="absolute right-2.5 p-1 rounded-full text-muted-foreground hover:text-foreground hover:bg-chip transition-colors"
              title="Clear history search"
              aria-label="Clear history search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      <TrackList
        tracks={tracks}
        variant={kind === "downloads" ? "minimal" : "standard"}
        currentId={currentId}
        isPlaying={isPlaying}
        likedIds={likedIds}
        dislikedIds={dislikedIds}
        downloadedIds={downloadedIds}
        downloadingIds={downloadingIds}
        downloadProgress={downloadProgress}
        onDownload={onDownload}
        onRemoveDownload={onRemoveDownload}
        onOpenOptions={onOpenOptions}
        onPlay={onPlay}
        onToggleLike={onToggleLike}
        onToggleDislike={onToggleDislike}
        onArtistClick={onArtistClick}
        playlists={playlists}
        onAddToPlaylist={onAddToPlaylist}
        onAddToQueue={onAddToQueue}
        onCreatePlaylistWith={onCreatePlaylistWith}
        emptyMessage={emptyMessage}
      />
    </div>
  );
}
