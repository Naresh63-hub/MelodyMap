/**
 * Hybrid music search — Saavn primary, multi-provider fallback.
 *
 * JioSaavn delivers licensed, full-length tracks with clean metadata.
 * No YouTube dependency - pure streaming experience.
 *
 * Strategy:
 * 1. Search JioSaavn first (full songs, clean metadata)
 * 2. If Saavn fails or returns nothing, search multi-provider
 * 3. Playback is resolved later by the stream proxy (full-length only)
 */

import type { Track, SearchFilter } from "./music.server";
import { isOriginalSong, isSearchTrackAcceptable } from "./track-filters";

export type HybridTrack = Track;

export type HybridSearchResult = {
  tracks: HybridTrack[];
  continuation?: string | undefined;
};

const VARIANT_INTENT_REGEX =
  /\b(remix|remixed|lofi|lo-fi|unplugged|acoustic|cover|karaoke|instrumental|slowed|reverb|reprise|female|male|bgm|theme|live|mashup)\b/i;

const SEARCH_NOISE_REGEX =
  /\b(full\s+song|video\s+song|audio\s+song|song\s+with\s+lyrics|with\s+lyrics|lyrics|lyrical|official\s+audio|official\s+video|mp3|4k|hd|songs?|by)\b/gi;

/** Strip brackets, quotes, and filler search terms like "lyrics" / "full song". */
export function simplifySearchQuery(query: string): string {
  return query
    .replace(/[([]((?:(?![()\]]).)*)[)\]]/g, " ")
    .replace(/["']/g, " ")
    .replace(SEARCH_NOISE_REGEX, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function appendUniqueTracks(target: Track[], incoming: Track[], seenIds: Set<string>, limit: number) {
  for (const track of incoming) {
    if (!track?.id || seenIds.has(track.id)) continue;
    if (!isSearchTrackAcceptable(track)) continue;
    seenIds.add(track.id);
    target.push(track);
    if (target.length >= limit) break;
  }
}

function rankSearchTracks(tracks: Track[], query: string): Track[] {
  const qLower = query.toLowerCase().trim();
  const wantsVariant = VARIANT_INTENT_REGEX.test(qLower);

  return tracks
    .map((track, index) => {
      const titleLower = (track.title || "").toLowerCase();
      const artistLower = (track.artist || "").toLowerCase();
      const albumLower = (track.album || "").toLowerCase();
      let score = 0;

      if (titleLower === qLower) score += 100;
      else if (titleLower.startsWith(qLower)) score += 60;
      else if (titleLower.includes(qLower)) score += 35;
      else if (albumLower.includes(qLower) || artistLower.includes(qLower)) score += 20;

      // Keep pure originals ahead of remixes/lofi/covers/compilations unless the query asks for them
      if (!wantsVariant && isOriginalSong(track)) {
        score += 25;
      }

      return { track, score, index };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.track);
}

/**
 * Search with Saavn primary (songs + simplified retry + album/artist/playlist
 * expansion), and directly-playable multi-provider fallback (Audius/Jamendo/Archive).
 */
export async function searchHybrid(
  query: string,
  limit = 50,
  continuation?: string,
  filter: SearchFilter = "all",
  offset?: number,
  page?: number,
): Promise<HybridSearchResult> {
  const cleanQ = query.trim();
  if (!cleanQ) return { tracks: [] };

  const currentPage = page ?? (continuation ? Number(continuation) || 1 : 1);
  const collected: Track[] = [];
  const seenIds = new Set<string>();

  try {
    const { searchSaavn, searchSaavnCollections } = await import("./providers/saavn");
    const isCollectionFilter =
      filter === "artists" || filter === "albums" || filter === "playlists";

    if (isCollectionFilter && currentPage === 1) {
      const [collectionTracks, directTracks] = await Promise.all([
        searchSaavnCollections(cleanQ, filter, limit).catch(() => []),
        searchSaavn(cleanQ, { limit, page: currentPage, includeVariants: true }).catch(() => []),
      ]);
      appendUniqueTracks(collected, collectionTracks as Track[], seenIds, limit);
      appendUniqueTracks(collected, directTracks as Track[], seenIds, limit);
    } else {
      const saavnRes = await searchSaavn(cleanQ, {
        limit,
        page: currentPage,
        includeVariants: true,
      });
      appendUniqueTracks(collected, saavnRes as Track[], seenIds, limit);
    }

    // Sparse-result recovery on page 1: expand simplified query + album tracks
    if (currentPage === 1 && collected.length < 5) {
      const simplified = simplifySearchQuery(cleanQ);
      const tasks: Promise<Track[]>[] = [];

      if (simplified && simplified.toLowerCase() !== cleanQ.toLowerCase()) {
        tasks.push(
          searchSaavn(simplified, { limit, page: currentPage, includeVariants: true }) as Promise<Track[]>,
        );
      }
      if (!isCollectionFilter) {
        tasks.push(searchSaavnCollections(cleanQ, "albums", Math.min(limit, 25)) as Promise<Track[]>);
      }

      if (tasks.length > 0) {
        const extraBatches = await Promise.allSettled(tasks);
        for (const batch of extraBatches) {
          if (batch.status === "fulfilled") {
            appendUniqueTracks(collected, batch.value, seenIds, limit);
          }
        }
      }
    }
  } catch (err) {
    console.warn("[MelodyMap] Saavn primary search notice:", err);
  }

  // Fallback to directly playable open catalogs (Audius, Jamendo, Internet Archive)
  // when JioSaavn has no match or fails
  if (collected.length === 0 && currentPage === 1) {
    try {
      const { searchMultiProvider } = await import("./providers/multi-search");
      const multiRes = await searchMultiProvider(cleanQ, { limit });
      const playableFallback = multiRes.tracks.filter(
        (t) => t.playable && Boolean(t.playbackSource?.url) && isSearchTrackAcceptable(t),
      );
      appendUniqueTracks(collected, playableFallback as Track[], seenIds, limit);
    } catch (err) {
      console.warn("[MelodyMap] Multi-provider fallback search notice:", err);
    }
  }

  if (collected.length === 0) {
    return { tracks: [] };
  }

  const ranked = rankSearchTracks(collected, cleanQ).slice(0, limit);
  const pageAdvance = limit >= 45 && currentPage === 1 ? 2 : 1;
  const nextPage = currentPage + pageAdvance;
  return {
    tracks: ranked,
    continuation: ranked.length >= 8 ? String(nextPage) : undefined,
  };
}

/**
 * Get radio/recommendation tracks — YouTube radio.
 */
export async function getRadioHybrid(
  videoId: string,
  count = 15,
): Promise<HybridTrack[]> {
  // Try YouTube radio
  try {
    const { getRadioTracks } = await import("./radio.server");
    const res = await getRadioTracks(videoId, count);
    if (res.tracks.length >= 3) {
      return res.tracks;
    }
  } catch (err) {
    console.warn("[MelodyMap] YouTube radio failed:", err);
  }

  return [];
}

/**
 * Check if a track is a Deezer track.
 */
export function isDeezerTrack(track: Track): track is HybridTrack {
  return track.source === "deezer" || track.id.startsWith("deezer:");
}

/**
 * Get the playable URL for a track.
 */
export function getTrackStreamUrl(track: Track): string {
  return `/api/stream/${track.id}`;
}
