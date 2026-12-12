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
import { cleanSongTitle } from "./track-metadata";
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

const STRONG_SEARCH_SCORE_THRESHOLD = 80;
const FALLBACK_SEARCH_SCORE_THRESHOLD = 65;

/** Strip brackets, quotes, hyphens, and filler search terms like "lyrics" / "full song". */
export function simplifySearchQuery(query: string): string {
  return query
    .replace(/[([]((?:(?![()\]]).)*)[)\]]/g, " ")
    .replace(/["']/g, " ")
    .replace(/[-–—]/g, " ")
    .replace(SEARCH_NOISE_REGEX, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSearchText(text: string | undefined | null): string {
  return (text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeSearchText(text: string | undefined | null): string[] {
  return normalizeSearchText(text)
    .split(" ")
    .filter(Boolean);
}

/**
 * Multi-signal search track scorer combining normalized title/artist match,
 * multi-token "song + artist" coverage, originality penalties, and bounded popularity.
 */
export function scoreSearchTrack(track: Track, query: string): number {
  const simplified = simplifySearchQuery(query) || query;
  const qLower = simplified.toLowerCase().trim();
  const qNorm = normalizeSearchText(simplified);
  const queryTokens = tokenizeSearchText(simplified);
  const wantsVariant = VARIANT_INTENT_REGEX.test(query.toLowerCase());

  const rawTitle = track.title || "";
  const cleanTitle = cleanSongTitle(rawTitle) || rawTitle;
  const titleLower = rawTitle.toLowerCase().trim();
  const normTitle = normalizeSearchText(rawTitle);
  const normCleanTitle = normalizeSearchText(cleanTitle);
  const normArtist = normalizeSearchText(track.artist);
  const normAlbum = normalizeSearchText(track.album);

  let score = 0;
  let hasSubstringHit = false;

  if (qNorm && (normCleanTitle === qNorm || normTitle === qNorm || titleLower === qLower)) {
    score += 110;
    hasSubstringHit = true;
  } else if (
    qNorm &&
    (normCleanTitle.startsWith(qNorm) || normTitle.startsWith(qNorm) || titleLower.startsWith(qLower))
  ) {
    score += 65;
    hasSubstringHit = true;
  } else if (qNorm && (normCleanTitle.includes(qNorm) || normTitle.includes(qNorm) || titleLower.includes(qLower))) {
    score += 38;
    hasSubstringHit = true;
  } else if (qNorm && normArtist === qNorm) {
    score += 45;
    hasSubstringHit = true;
  } else if (qNorm && normArtist.includes(qNorm)) {
    score += 22;
    hasSubstringHit = true;
  } else if (qNorm && normAlbum.includes(qNorm)) {
    score += 16;
    hasSubstringHit = true;
  }

  // Multi-token scoring handles "Blinding Lights Weeknd" / "Taylor Swift Love Story" queries
  let coverageRatio = 0;
  if (queryTokens.length >= 2) {
    const titleTokenSet = new Set(tokenizeSearchText(cleanTitle));
    const rawTitleTokenSet = new Set(tokenizeSearchText(rawTitle));
    const artistTokenSet = new Set(tokenizeSearchText(track.artist));

    let matchedTitle = 0;
    let matchedArtist = 0;
    let matchedCombined = 0;

    for (const tok of queryTokens) {
      const inTitle = titleTokenSet.has(tok) || rawTitleTokenSet.has(tok);
      const inArtist = artistTokenSet.has(tok);
      if (inTitle) matchedTitle++;
      if (inArtist) matchedArtist++;
      if (inTitle || inArtist) matchedCombined++;
    }

    coverageRatio = matchedCombined / queryTokens.length;
    score += Math.round(coverageRatio * 55);

    if (coverageRatio === 1 && matchedTitle > 0 && matchedArtist > 0) {
      score += 30;
    }

    const cleanTitleTokens = tokenizeSearchText(cleanTitle).filter((t) => t.length >= 2);
    if (
      cleanTitleTokens.length > 0 &&
      matchedArtist > 0 &&
      cleanTitleTokens.every((t) => queryTokens.includes(t))
    ) {
      score += 25;
    }
  }

  // Prefer studio originals ahead of covers/karaoke/remixes unless user asked for a variant
  if (!wantsVariant) {
    if (isOriginalSong(track)) {
      score += 25;
    } else if (
      /\b(cover|karaoke|tribute|recreation|ringtone|8d audio|nightcore)\b/i.test(
        `${track.title || ""} ${track.artist || ""}`,
      )
    ) {
      score -= 35;
    } else {
      score -= 15;
    }
  }

  // Bounded popularity tie-breaker boosts real commercial tracks over unknown clones
  if (
    typeof track.playCount === "number" &&
    track.playCount > 0 &&
    (hasSubstringHit || coverageRatio >= 0.5)
  ) {
    score += Math.min(14, Math.round(Math.log10(track.playCount) * 2));
  }

  if (track.id?.startsWith("saavn:") || (track as { provider?: string }).provider === "saavn") {
    score += 2;
  }

  return score;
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

export function rankSearchTracks(tracks: Track[], query: string): Track[] {
  return tracks
    .map((track, index) => ({ track, score: scoreSearchTrack(track, query), index }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.track);
}

function getBestMatchScore(tracks: readonly Track[], query: string): number {
  let best = 0;
  for (const t of tracks) {
    const s = scoreSearchTrack(t, query);
    if (s > best) best = s;
  }
  return best;
}

function hasNonLatinScript(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return !/^[\p{Script=Latin}\s\p{P}\p{S}\d]+$/u.test(trimmed);
}

async function resolveCanonicalEnglishCandidates(
  query: string,
  limit: number,
): Promise<Track[]> {
  if (hasNonLatinScript(query)) return [];
  try {
    const { searchDeezerTracks } = await import("./providers/deezer");
    const { searchSaavn } = await import("./providers/saavn");
    const deezerHits = await searchDeezerTracks(query, {
      limit: 4,
      signal: AbortSignal.timeout(2200),
    });
    if (deezerHits.length === 0) return [];

    const canonicalQueries: string[] = [];
    const seenQ = new Set<string>();
    for (const hit of deezerHits) {
      const cleanTitle = (cleanSongTitle(hit.title) || hit.title || "").trim();
      const primaryArtist = (hit.artist || "").split(/[,&]/)[0]?.trim() || "";
      if (!cleanTitle) continue;
      const canonical = primaryArtist ? `${cleanTitle} ${primaryArtist}` : cleanTitle;
      const key = canonical.toLowerCase();
      if (!seenQ.has(key)) {
        seenQ.add(key);
        canonicalQueries.push(canonical);
      }
      if (canonicalQueries.length >= 2) break;
    }

    if (canonicalQueries.length === 0) return [];
    const saavnBatches = await Promise.allSettled(
      canonicalQueries.map((cq) =>
        searchSaavn(cq, { limit: Math.min(limit, 10), page: 1, includeVariants: false }),
      ),
    );
    const resolved: Track[] = [];
    for (const batch of saavnBatches) {
      if (batch.status === "fulfilled") {
        resolved.push(...(batch.value as Track[]));
      }
    }
    return resolved;
  } catch {
    return [];
  }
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

    // Weak-match recovery on page 1: use Deezer canonical metadata to locate the studio hit on JioSaavn
    if (
      currentPage === 1 &&
      !isCollectionFilter &&
      (collected.length === 0 || getBestMatchScore(collected, cleanQ) < STRONG_SEARCH_SCORE_THRESHOLD)
    ) {
      const canonicalTracks = await resolveCanonicalEnglishCandidates(cleanQ, limit);
      if (canonicalTracks.length > 0) {
        appendUniqueTracks(collected, canonicalTracks, seenIds, limit);
      }
    }
  } catch (err) {
    console.warn("[MelodyMap] Saavn primary search notice:", err);
  }

  // Fallback to directly playable open catalogs (Audius, Jamendo, Internet Archive)
  // when JioSaavn has no match or only returned weak/off-target results on page 1
  const bestScore = getBestMatchScore(collected, cleanQ);
  if ((collected.length === 0 || bestScore < FALLBACK_SEARCH_SCORE_THRESHOLD) && currentPage === 1) {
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
