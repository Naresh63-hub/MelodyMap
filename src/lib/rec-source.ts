/**
 * Remembers which recommendation surface produced each track so telemetry
 * events can carry `context.source` (and rec-metrics can split rates by it).
 * In-memory only and bounded; untagged tracks (search, library) read as undefined.
 */

const MAX_ENTRIES = 1000;
const sources = new Map<string, string>();

export function tagTrackSource(
  tracks: ReadonlyArray<{ id?: string | undefined }>,
  source: string,
): void {
  for (const t of tracks) {
    if (!t.id) continue;
    sources.delete(t.id); // refresh insertion order so eviction is oldest-first
    sources.set(t.id, source);
  }
  while (sources.size > MAX_ENTRIES) {
    const oldest = sources.keys().next().value;
    if (oldest === undefined) break;
    sources.delete(oldest);
  }
}

export function getTrackSource(id: string | null | undefined): string | undefined {
  return id ? sources.get(id) : undefined;
}

export function clearTrackSources(): void {
  sources.clear();
}

export interface TrackPlaybackContextLike {
  id?: string | undefined;
  album?: string | undefined;
  podcastId?: string | undefined;
  source?: string | undefined;
}

/**
 * Maps an internal source tag (and optional track/tab context) into a polished,
 * user-facing playback location label (e.g. "Daily Mix", "Fresh Mix", "Made For You", "Podcasts").
 */
export function formatPlaybackSource(
  source?: string | undefined,
  track?: TrackPlaybackContextLike | null | undefined,
  currentTab?: string | undefined,
): string {
  if (source) {
    if (source === "daily-mix") return "Daily Mix";
    if (source === "discover" || source === "fresh-voices") return "Fresh Mix";
    if (source === "made-for-you") return "Made For You";
    if (source === "trending") return "Explore • Trending";
    if (source === "new-releases") return "Explore • New Releases";
    if (source === "old-songs") return "Explore • Classics";
    if (source === "mix") return "Explore Mix";
    if (source === "offline-mix") return "Offline Mix";
    if (source === "autodj-radio") return "Song Radio";
    if (source === "autodj-taste") return "Taste Mix";
    if (source === "dj") return "Melody DJ";
    if (source === "search") return "Search Results";
    if (source === "likes") return "My Favourites";
    if (source === "history") return "Recently Played";
    if (source === "downloads") return "Downloaded Songs";
    if (source === "library") return "Your Library";
    if (source === "languages") return "Languages";
    if (source === "jam") return "Jam Session";
    if (source === "ambient" || source === "radar") return "Ambient Radar";
    if (source.startsWith("mood:")) return `Mood • ${source.slice(5)}`;
    if (source === "mood") return "Moods & Energy";
    if (source.startsWith("playlist:")) return source.slice(9);
    if (source === "playlist") return "Playlists";
    if (source.startsWith("story:")) return `Story • ${source.slice(6)}`;
    if (source === "story") return track?.album ? `Story • ${track.album}` : "Melody Stories";
    if (source.startsWith("podcasts:")) return `Podcast • ${source.slice(9)}`;
    if (source === "podcasts") return track?.album ? `Podcast • ${track.album}` : "Podcasts";
  }

  // Heuristic fallbacks from track metadata
  if (track) {
    if (track.id?.startsWith("story:") || track.podcastId?.startsWith("story:")) {
      return track.album ? `Story • ${track.album}` : "Melody Stories";
    }
    if (track.source === "podcast" || track.podcastId) {
      return track.album ? `Podcast • ${track.album}` : "Podcasts";
    }
  }

  // Heuristic fallbacks from active tab
  if (currentTab) {
    if (currentTab === "stories") return "Melody Stories";
    if (currentTab === "podcasts") return "Podcasts";
    if (currentTab === "likes") return "My Favourites";
    if (currentTab === "history") return "Recently Played";
    if (currentTab === "downloads") return "Downloaded Songs";
    if (currentTab === "playlists") return "Playlists";
    if (currentTab === "languages") return "Languages";
    if (currentTab === "search") return "Search Results";
    if (currentTab === "explore") return "Explore";
    if (currentTab === "mixes") return "Explore Mix";
    if (currentTab === "foryou") return "Made For You";
  }

  return "Made For You";
}
