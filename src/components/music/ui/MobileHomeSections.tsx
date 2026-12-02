import { MoreHorizontal, MoreVertical, Music2, Pause, Play, RotateCw, Sparkles, Users, WifiOff } from "lucide-react";
import { useRef, useMemo, useState, useEffect } from "react";
import { cn } from "@/lib/utils";
import { getOptimizedThumbnailUrl } from "@/lib/network-mode";
import type { Track } from "@/lib/library";
import { Equalizer } from "@/components/music/NowPlayingViz";
import { DownloadThumbnailOverlay, DownloadStatusBadge } from "@/components/music/ui/DownloadAnimation";
import { HeartLikeButton } from "@/components/music/ui/HeartLikeButton";
import { filterTracksByQuickFilters } from "@/lib/mood-genre-filters";
import { trackSubtitle, getTrackDisplayDuration } from "@/lib/track-metadata";
import { ArtistCard } from "./ArtistCard";
import { getTopArtistsForLanguages, type JioSaavnArtist } from "@/lib/artists-data";

/** Resilient track image with automatic fallback to prevent broken img icons */
function TrackThumbnail({
  src,
  alt = "",
  className,
  fallbackClassName,
}: {
  src?: string | null | undefined;
  alt?: string;
  className?: string;
  fallbackClassName?: string;
}) {
  const [hasError, setHasError] = useState(false);
  const optimized = src ? getOptimizedThumbnailUrl(src) : null;

  if (!optimized || hasError) {
    return (
      <div className={cn("flex h-full w-full items-center justify-center bg-surface text-primary/70", fallbackClassName)}>
        <Music2 className="h-7 w-7 opacity-50" />
      </div>
    );
  }

  return (
    <img
      src={optimized}
      alt={alt}
      className={className}
      loading="lazy"
      onError={() => setHasError(true)}
    />
  );
}

type Props = {
  dailyMix?: Track[] | undefined;
  freshVoices?: Track[] | undefined;
  recommended: Track[];
  offlineMix?: Track[] | undefined;
  userLanguages?: string[] | undefined;
  onPlayTrack: (track: Track, tracks: Track[], index: number) => void;
  onToggleLike: (track: Track) => void;
  onOpenOptions?: ((track: Track) => void) | undefined;
  onArtistClick?: ((artist: JioSaavnArtist) => void) | undefined;
  likedIds: Set<string>;
  downloadedIds?: Set<string> | undefined;
  downloadingIds?: Set<string> | undefined;
  downloadProgress?: Record<string, number> | undefined;
  currentId?: string | null | undefined;
  isPlaying: boolean;
  loading?: boolean | undefined;
  dailyMixLoading?: boolean | undefined;
  freshVoicesLoading?: boolean | undefined;
  recLoading?: boolean | undefined;
  tasteUpdated?: boolean | undefined;
  dailyMixUpdated?: boolean | undefined;
  madeForYouUpdated?: boolean | undefined;
  onRefreshDailyMix?: (() => void) | undefined;
  onRefreshFreshVoices?: (() => void) | undefined;
  onRefreshMadeForYou?: (() => void) | undefined;
  /** Active genre/mood quick filter ids (state lives in the home route). */
  quickFilterIds?: readonly string[] | undefined;
  onToggleQuickFilter?: ((id: string) => void) | undefined;
  onClearQuickFilters?: (() => void) | undefined;
  /** Instant match counts per filter id, shown on the chips. */
  quickFilterCounts?: Record<string, number> | undefined;

  // Deprecated/unused in JioSaavn Home mode (preserved for backward compatibility)
  recentlyPlayed?: Track[] | undefined;
  trending?: Track[] | undefined;
  oldSongs?: Track[] | undefined;
  newReleases?: Track[] | undefined;
};

/** Horizontal scrollable row of JioSaavn-styled track cards */
function HorizontalScrollRow({
  tracks,
  currentId,
  isPlaying,
  onPlayTrack,
  onToggleLike,
  onOpenOptions,
  likedIds,
  downloadedIds,
  downloadingIds,
  downloadProgress,
}: {
  tracks: Track[];
  currentId?: string | null | undefined;
  isPlaying: boolean;
  onPlayTrack: (track: Track, tracks: Track[], index: number) => void;
  onToggleLike?: ((track: Track) => void) | undefined;
  onOpenOptions?: ((track: Track) => void) | undefined;
  likedIds?: Set<string> | undefined;
  downloadedIds?: Set<string> | undefined;
  downloadingIds?: Set<string> | undefined;
  downloadProgress?: Record<string, number> | undefined;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const firstTrackId = tracks[0]?.id ?? null;

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollLeft = 0;
    }
  }, [firstTrackId]);

  return (
    <div
      ref={scrollRef}
      className="flex gap-3 overflow-x-auto pb-2 scrollbar-hide -mx-4 px-4 overscroll-x-contain"
    >
      {tracks.map((track, i) => {
        const active = currentId === track.id;
        const liked = likedIds?.has(track.id) ?? false;
        const playing = active && isPlaying;

        return (
          <div
            key={track.id}
            className="group/card relative w-[140px] sm:w-[158px] shrink-0 text-left p-2 rounded-2xl transition-all duration-200 bg-card hover:bg-card border border-hair hover:border-hair-strong hover:-translate-y-0.5 hover:shadow-md"
          >
            {/* JioSaavn Square Artwork Container */}
            <div
              className={cn(
                "relative mb-2 aspect-square w-full overflow-hidden rounded-xl bg-surface shadow-xs transition-all duration-300",
                active && "ring-2 ring-primary shadow-sm",
                "group-hover/card:shadow-sm",
              )}
            >
              <button
                type="button"
                onClick={() => onPlayTrack(track, tracks, i)}
                className="h-full w-full block focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <TrackThumbnail
                  src={track.thumbnail}
                  className="h-full w-full object-cover transition-transform duration-300 group-hover/card:scale-105"
                />

                {/* JioSaavn Dark Gradient Hover/Playing Overlay */}
                <div
                  className={cn(
                    "absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-black/30 transition-opacity duration-200",
                    active ? "opacity-100" : "opacity-0 group-hover/card:opacity-100",
                  )}
                />

                {/* Center Circular Play Button */}
                <div
                  className={cn(
                    "absolute inset-0 flex items-center justify-center pointer-events-none transition-all duration-200",
                    playing
                      ? "opacity-100 scale-100"
                      : "opacity-0 scale-90 group-hover/card:opacity-100 group-hover/card:scale-100",
                  )}
                >
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-white shadow-xl shadow-primary/35 ring-2 ring-white/20 transition-transform hover:scale-110 active:scale-95">
                    {playing ? (
                      <Pause className="h-5 w-5 fill-current" />
                    ) : (
                      <Play className="ml-0.5 h-5 w-5 fill-current" />
                    )}
                  </span>
                </div>

                {downloadingIds?.has(track.id) && (
                  <DownloadThumbnailOverlay progress={downloadProgress?.[track.id]} />
                )}
              </button>

              {/* Bottom-Left Heart Button (Inside Artwork Overlay) */}
              {onToggleLike && (
                <div
                  className={cn(
                    "absolute bottom-1.5 left-1.5 z-10 transition-opacity duration-150",
                    liked ? "opacity-100" : "opacity-0 group-hover/card:opacity-100",
                  )}
                >
                  <HeartLikeButton
                    liked={liked}
                    onToggle={() => onToggleLike(track)}
                    size="sm"
                    className="bg-black/50 backdrop-blur-md hover:bg-black/70 shadow-sm"
                  />
                </div>
              )}

              {/* Bottom-Right 3-Dots Options Menu (Inside Artwork Overlay) */}
              {onOpenOptions && (
                <div className="absolute bottom-1.5 right-1.5 z-10 opacity-0 group-hover/card:opacity-100 transition-opacity duration-150">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenOptions(track);
                    }}
                    aria-label="Track options"
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-black/50 backdrop-blur-md hover:bg-black/70 text-white/90 hover:text-white transition-colors shadow-sm"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>

            {/* Title & Artist below artwork */}
            <button
              type="button"
              onClick={() => onPlayTrack(track, tracks, i)}
              className="text-left w-full block focus:outline-none px-0.5"
            >
              <p
                className={cn(
                  "truncate text-xs sm:text-sm font-semibold leading-tight transition-colors",
                  active ? "text-primary" : "text-foreground group-hover/card:text-primary",
                )}
              >
                {track.title}
              </p>
              <p className="truncate text-[11px] sm:text-xs text-muted-foreground font-normal leading-tight mt-0.5">
                {trackSubtitle(track)}
              </p>
            </button>
          </div>
        );
      })}
      <div className="w-2 shrink-0" aria-hidden="true" />
    </div>
  );
}

/** Vertical song list row for Made For You */
function VerticalSongList({
  tracks,
  currentId,
  isPlaying,
  onPlayTrack,
  onOpenOptions,
  onToggleLike,
  likedIds,
  downloadedIds,
  downloadingIds,
  downloadProgress,
}: {
  tracks: Track[];
  currentId?: string | null | undefined;
  isPlaying: boolean;
  onPlayTrack: (track: Track, tracks: Track[], index: number) => void;
  onOpenOptions?: ((track: Track) => void) | undefined;
  onToggleLike?: ((track: Track) => void) | undefined;
  likedIds?: Set<string> | undefined;
  downloadedIds?: Set<string> | undefined;
  downloadingIds?: Set<string> | undefined;
  downloadProgress?: Record<string, number> | undefined;
}) {
  return (
    <div className="space-y-1">
      {tracks.map((track, i) => {
        const active = currentId === track.id;
        const liked = likedIds?.has(track.id) ?? false;
        return (
          <div
            key={track.id}
            className={cn(
              "flex items-center gap-3 rounded-xl p-2.5 transition-colors border active:scale-[0.99]",
              active
                ? "bg-primary/15 border-primary/30 shadow-xs"
                : "bg-card border-hair hover:border-hair-strong hover:bg-chip",
            )}
          >
            {/* Thumbnail + Play Action */}
            <button
              type="button"
              onClick={() => onPlayTrack(track, tracks, i)}
              className={cn(
                "relative h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-surface border border-hair transition-all",
                active && "ring-2 ring-primary shadow-sm",
              )}
            >
              <TrackThumbnail
                src={track.thumbnail}
                className="h-full w-full object-cover"
                fallbackClassName="text-primary/70"
              />
              {active && isPlaying && (
                <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                  <Equalizer active className="h-4 w-4 text-primary" />
                </div>
              )}
              {downloadingIds?.has(track.id) && (
                <DownloadThumbnailOverlay progress={downloadProgress?.[track.id]} />
              )}
            </button>

            {/* Track Info */}
            <button
              type="button"
              onClick={() => onPlayTrack(track, tracks, i)}
              className="min-w-0 flex-1 text-left"
            >
              <p
                className={cn(
                  "truncate text-[13px] sm:text-sm font-semibold leading-tight",
                  active ? "text-primary" : "text-foreground",
                )}
              >
                {track.title}
              </p>
              <p className="truncate text-xs text-muted-foreground font-normal leading-tight mt-0.5">
                {trackSubtitle(track)}
              </p>
            </button>

            {/* Song duration time & like button matching reference image */}
            <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
              <DownloadStatusBadge
                isDownloading={Boolean(downloadingIds?.has(track.id))}
                isDownloaded={Boolean(downloadedIds?.has(track.id))}
                progress={downloadProgress?.[track.id]}
              />
              <span className="text-xs sm:text-sm tabular-nums text-muted-foreground font-medium">
                {getTrackDisplayDuration(track)}
              </span>
              {onToggleLike && (
                <HeartLikeButton
                  liked={liked}
                  onToggle={() => onToggleLike(track)}
                  size="md"
                />
              )}
            </div>

            {/* 3-dots Menu Button */}
            {onOpenOptions && (
              <button
                type="button"
                onClick={() => onOpenOptions(track)}
                aria-label="Track options"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground transition-colors"
              >
                <MoreVertical className="h-4 w-4" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function SectionHeader({
  title,
  subtitle,
  icon: Icon,
  onRefresh,
  refreshing = false,
  tasteUpdated = false,
}: {
  title: string;
  subtitle?: string;
  icon?: typeof Music2 | typeof Sparkles | typeof Users;
  count?: number;
  onRefresh?: (() => void) | undefined;
  refreshing?: boolean | undefined;
  tasteUpdated?: boolean | undefined;
}) {
  return (
    <div className="flex items-center justify-between mb-3 px-0.5">
      <div className="flex items-center gap-2">
        {Icon && <Icon className="h-4 w-4 text-primary" />}
        <h2 className="text-base font-semibold tracking-tight text-foreground">{title}</h2>
      </div>
      <div className="flex items-center gap-2">
        {tasteUpdated && onRefresh && !refreshing ? (
          <button
            type="button"
            onClick={onRefresh}
            className="text-[11px] font-medium text-primary hover:underline cursor-pointer"
          >
            New picks ready
          </button>
        ) : (
          subtitle && (
            <span className="text-[11px] font-normal text-muted-foreground">
              {subtitle}
            </span>
          )
        )}
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label={`Refresh ${title}`}
            title={tasteUpdated ? `Refresh ${title} with updated likes & downloads` : `Refresh ${title}`}
            className={cn(
              "relative flex h-7 w-7 items-center justify-center rounded-full hover:text-foreground hover:bg-chip-subtle active:scale-95 transition-all cursor-pointer disabled:opacity-50",
              tasteUpdated && !refreshing ? "text-primary bg-primary/10" : "text-muted-foreground",
            )}
          >
            <RotateCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin text-primary")} />
            {tasteUpdated && !refreshing && (
              <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-primary animate-pulse" aria-hidden="true" />
            )}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * JioSaavn Official Home Feed:
 * 1. Daily Mix (recommended daily mixes)
 * 2. Top Artists (circular avatars)
 * 3. Made For You (personalized recommendations)
 */
export function MobileHomeSections({
  dailyMix,
  freshVoices,
  recommended,
  offlineMix,
  trending,
  userLanguages = [],
  onPlayTrack,
  onToggleLike,
  onOpenOptions,
  onArtistClick,
  likedIds,
  downloadedIds,
  downloadingIds,
  downloadProgress,
  currentId,
  isPlaying,
  loading = false,
  dailyMixLoading = false,
  freshVoicesLoading = false,
  recLoading = false,
  tasteUpdated = false,
  dailyMixUpdated,
  madeForYouUpdated,
  onRefreshDailyMix,
  onRefreshFreshVoices,
  onRefreshMadeForYou,
  quickFilterIds = [],
  onToggleQuickFilter,
  onClearQuickFilters,
  quickFilterCounts,
}: Props) {
  // Genre & mood quick filters narrow sections instantly
  const visibleDailyMix = filterTracksByQuickFilters(dailyMix ?? [], quickFilterIds);
  const visibleFreshVoices = filterTracksByQuickFilters(freshVoices ?? [], quickFilterIds);
  const visibleRecommended = filterTracksByQuickFilters(recommended, quickFilterIds);

  const topArtists = useMemo(() => {
    return getTopArtistsForLanguages(userLanguages);
  }, [userLanguages]);

  if (loading) {
    return (
      <div className="space-y-6">
        {[1, 2].map((s) => (
          <div key={s} className="space-y-3">
            <div className="h-4 w-28 rounded bg-chip animate-pulse" />
            <div className="flex gap-3 overflow-hidden">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="w-[138px] shrink-0 space-y-2">
                  <div className="aspect-square w-full rounded-xl bg-card border border-hair animate-pulse" />
                  <div className="h-3 w-3/4 rounded bg-chip animate-pulse" />
                  <div className="h-2.5 w-1/2 rounded bg-card animate-pulse" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  const hasAny = visibleDailyMix.length > 0 || visibleFreshVoices.length > 0 || visibleRecommended.length > 0;

  const filterBar = null;

  if (!hasAny && quickFilterIds.length > 0) {
    return (
      <div className="space-y-6">
        {filterBar}
        <div className="flex flex-col items-center justify-center py-16 text-center animate-fade-in">
          <Music2 className="h-10 w-10 text-muted-foreground mb-3" />
          <h3 className="text-sm font-semibold text-foreground/80 mb-1">No tracks match these filters</h3>
          <p className="text-xs text-muted-foreground max-w-xs px-4">
            Pick another genre or mood, or clear the filters to see your full feed.
          </p>
          {onClearQuickFilters && (
            <button
              type="button"
              onClick={onClearQuickFilters}
              className="mt-3 rounded-full border border-hair bg-chip px-4 py-1.5 text-xs text-secondary-foreground transition hover:bg-chip-strong hover:text-foreground"
            >
              Clear filters
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-7">
      {/* 0. Offline Mix (active when offline or network fails) */}
      {offlineMix && offlineMix.length > 0 && (
        <section className="animate-fade-in">
          <SectionHeader
            title="Offline Mix"
            subtitle="Downloaded songs & history"
            icon={WifiOff}
          />
          <VerticalSongList
            tracks={offlineMix}
            currentId={currentId}
            isPlaying={isPlaying}
            onPlayTrack={onPlayTrack}
            onOpenOptions={onOpenOptions}
            onToggleLike={onToggleLike}
            likedIds={likedIds}
            downloadedIds={downloadedIds}
            downloadingIds={downloadingIds}
            downloadProgress={downloadProgress}
          />
        </section>
      )}

      {/* 1. Daily Mix (JioSaavn Square Cards) */}
      {(visibleDailyMix.length > 0 || (dailyMixLoading && quickFilterIds.length === 0)) && (
        <section className="animate-fade-in">
          <SectionHeader
            title="Daily Mix"
            subtitle="Updated today"
            icon={Sparkles}
            onRefresh={onRefreshDailyMix}
            refreshing={dailyMixLoading}
            tasteUpdated={dailyMixUpdated ?? tasteUpdated}
          />
          {visibleDailyMix.length > 0 ? (
            <HorizontalScrollRow
              tracks={visibleDailyMix}
              currentId={currentId}
              isPlaying={isPlaying}
              onPlayTrack={onPlayTrack}
              onToggleLike={onToggleLike}
              onOpenOptions={onOpenOptions}
              likedIds={likedIds}
              downloadedIds={downloadedIds}
              downloadingIds={downloadingIds}
              downloadProgress={downloadProgress}
            />
          ) : (
            <div className="flex gap-3 overflow-hidden -mx-4 px-4 pb-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="w-[138px] shrink-0 space-y-2">
                  <div className="aspect-square w-full rounded-xl bg-card border border-hair animate-pulse" />
                  <div className="h-3 w-3/4 rounded bg-chip animate-pulse" />
                  <div className="h-2.5 w-1/2 rounded bg-card animate-pulse" />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 2. Fresh Voices (Dedicated Emerging & Breakthrough Discovery Rail) */}
      {(visibleFreshVoices.length > 0 || (freshVoicesLoading && quickFilterIds.length === 0)) && (
        <section className="animate-fade-in">
          <SectionHeader
            title="Fresh Voices"
            subtitle="Emerging singers & new sounds"
            icon={Sparkles}
            onRefresh={onRefreshFreshVoices}
            refreshing={freshVoicesLoading}
          />
          {visibleFreshVoices.length > 0 ? (
            <HorizontalScrollRow
              tracks={visibleFreshVoices}
              currentId={currentId}
              isPlaying={isPlaying}
              onPlayTrack={onPlayTrack}
              onToggleLike={onToggleLike}
              onOpenOptions={onOpenOptions}
              likedIds={likedIds}
              downloadedIds={downloadedIds}
              downloadingIds={downloadingIds}
              downloadProgress={downloadProgress}
            />
          ) : (
            <div className="flex gap-3 overflow-hidden -mx-4 px-4 pb-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="w-[138px] shrink-0 space-y-2">
                  <div className="aspect-square w-full rounded-xl bg-card border border-hair animate-pulse" />
                  <div className="h-3 w-3/4 rounded bg-chip animate-pulse" />
                  <div className="h-2.5 w-1/2 rounded bg-card animate-pulse" />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 3. Top Artists (JioSaavn Circular Avatars) */}
      {onArtistClick && topArtists.length > 0 && (
        <section className="animate-fade-in">
          <SectionHeader
            title="Top Artists"
            subtitle="Popular right now"
            icon={Users}
          />
          <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-hide -mx-4 px-4 overscroll-x-contain">
            {topArtists.map((artist) => (
              <ArtistCard
                key={artist.id}
                artist={artist}
                onClick={onArtistClick}
              />
            ))}
            <div className="w-2 shrink-0" aria-hidden="true" />
          </div>
        </section>
      )}

      {/* 3. Made For You (AI / Personalized Recommendations) */}
      {(visibleRecommended.length > 0 || (recLoading && quickFilterIds.length === 0)) && (
        <section className="animate-fade-in">
          <SectionHeader
            title="Made For You"
            subtitle="Based on your taste"
            icon={Music2}
            onRefresh={onRefreshMadeForYou}
            refreshing={recLoading}
            tasteUpdated={madeForYouUpdated ?? tasteUpdated}
          />
          {visibleRecommended.length > 0 ? (
            <VerticalSongList
              tracks={visibleRecommended}
              currentId={currentId}
              isPlaying={isPlaying}
              onPlayTrack={onPlayTrack}
              onOpenOptions={onOpenOptions}
              onToggleLike={onToggleLike}
              likedIds={likedIds}
              downloadedIds={downloadedIds}
              downloadingIds={downloadingIds}
              downloadProgress={downloadProgress}
            />
          ) : (
            <div className="space-y-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3 p-2 rounded-xl bg-card/40 border border-hair animate-pulse">
                  <div className="h-12 w-12 rounded-lg bg-chip" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-1/2 rounded bg-chip" />
                    <div className="h-2.5 w-1/3 rounded bg-card" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export default MobileHomeSections;
