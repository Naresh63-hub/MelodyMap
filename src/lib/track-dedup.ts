/**
 * Reusable track identity & deduplication helpers.
 *
 * Use these everywhere tracks are collected — queue, playlists, likes,
 * history, recommendations, search, downloads — so duplicate-detection
 * logic lives in exactly one place.
 *
 * This module is intentionally free of circular dependencies: it defines
 * a minimal compatible Track interface rather than importing from library.ts.
 */

import { parseDurationSeconds } from "./track-filters";
import { cleanMovieName, cleanSongTitle, isChannelOrLabelName } from "./track-metadata";
export { cleanSongTitle };

/** Minimal track shape used for identity and comparison. */
export interface TrackLike {
  id: string;
  title: string;
  artist: string;
  album?: string | undefined;
  duration?: string | number | undefined;
  thumbnail?: string | undefined;
  reason?: string | undefined;
  previewUrl?: string | undefined;
  source?: string | undefined;
  durationSeconds?: number | null | undefined;
}

// ─── Normalization & Fuzzy Distance ─────────────────────────────────

/** Lowercase, collapse whitespace, strip noise words/punctuation. */
export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘'’`]/g, "'") // normalize smart quotes
    .replace(/[()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .replace(
      /\b(official|music|video|audio|lyric|lyrics|lyrical|hd|4k|8k|mv|vevo|topic|full song|full video|full audio|song|songs|track|tracks|remastered|remaster|live version|live|acoustic version|acoustic)\b/gi,
      "",
    )
    .replace(/[^\p{L}\p{N}' ]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Tokenize and return sorted unique word set for order-independent comparison */
export function tokenizeSorted(s: string): string[] {
  return Array.from(new Set(norm(s).split(/\s+/).filter(Boolean))).sort();
}

/** Levenshtein distance calculation between two normalized strings */
export function levenshteinDistance(s1: string, s2: string): number {
  if (s1 === s2) return 0;
  if (!s1.length) return s2.length;
  if (!s2.length) return s1.length;

  const v0 = new Int32Array(s2.length + 1);
  const v1 = new Int32Array(s2.length + 1);

  for (let i = 0; i <= s2.length; i++) v0[i] = i;

  for (let i = 0; i < s1.length; i++) {
    v1[0] = i + 1;
    for (let j = 0; j < s2.length; j++) {
      const cost = s1[i] === s2[j] ? 0 : 1;
      const val1 = (v1[j] ?? 0) + 1;
      const val2 = (v0[j + 1] ?? 0) + 1;
      const val3 = (v0[j] ?? 0) + cost;
      v1[j + 1] = Math.min(val1, val2, val3);
    }
    for (let j = 0; j <= s2.length; j++) v0[j] = v1[j] ?? 0;
  }
  return v0[s2.length] ?? s2.length;
}

/** Fuzzy string similarity score between 0.0 (completely different) and 1.0 (identical) */
export function stringSimilarity(s1: string, s2: string): number {
  const n1 = norm(s1);
  const n2 = norm(s2);
  if (!n1 && !n2) return 1.0;
  if (!n1 || !n2) return 0.0;
  if (n1 === n2) return 1.0;

  // Token-sorted comparison (handles "Artist - Song" vs "Song - Artist")
  const tokens1 = tokenizeSorted(n1).join(" ");
  const tokens2 = tokenizeSorted(n2).join(" ");
  if (tokens1 === tokens2) return 0.98;

  const maxLen = Math.max(tokens1.length, tokens2.length);
  if (maxLen === 0) return 1.0;
  const dist = levenshteinDistance(tokens1, tokens2);
  return Math.max(0, 1.0 - dist / maxLen);
}

/** Duration tolerance: two tracks are "the same length" if within ±8 seconds. */

const DURATION_TOLERANCE = 8;

function durationSec(d: string | number | undefined): number {
  if (typeof d === "number") return d;
  return parseDurationSeconds(d);
}


// ─── Identity & Multi-Factor Similarity ──────────────────────────

const KNOWN_PROVIDERS = ["saavn", "yt", "youtube", "audius", "jamendo", "podcast"] as const;

/**
 * Extracts canonical provider + pure track ID (e.g. "saavn:123", "yt:abc").
 * Normalizes repeated prefixes ("saavn:saavn:123" -> "saavn:123").
 */
export function getCanonicalTrackId(trackOrId: TrackLike | string, source?: string): string {
  const rawId = typeof trackOrId === "string" ? trackOrId : trackOrId.id;
  if (!rawId || typeof rawId !== "string") return "";
  const rawSource = typeof trackOrId !== "string" ? trackOrId.source : source;
  let current = rawId.trim();
  let provider: string | undefined;

  while (true) {
    const colonIdx = current.indexOf(":");
    if (colonIdx === -1) break;
    const prefix = current.slice(0, colonIdx).toLowerCase();
    const rest = current.slice(colonIdx + 1);
    if ((KNOWN_PROVIDERS as readonly string[]).includes(prefix)) {
      provider = prefix === "youtube" ? "yt" : prefix;
      current = rest;
    } else {
      break;
    }
  }

  if (!provider && rawSource) {
    const s = rawSource.toLowerCase().trim();
    provider = s === "youtube" ? "yt" : s;
  }

  return provider ? `${provider}:${current}` : current;
}

export type TrackVersion =
  | "original"
  | "remix"
  | "acoustic"
  | "live"
  | "cover"
  | "reprise"
  | "instrumental"
  | "karaoke"
  | "slowed"
  | "female"
  | "male"
  | "sad"
  | "duet"
  | "theme";

/**
 * Extracts musical version signature from track title to prevent different
 * recordings, remixes, covers, acoustics, and live versions from merging.
 */
export function extractTrackVersion(title: string): TrackVersion {
  const t = (title || "").toLowerCase();
  if (/\b(remix|remixed|dj\s*remix|club\s*mix|edm\s*mix|party\s*mix|dance\s*remix)\b/i.test(t)) return "remix";
  if (/\b(acoustic|unplugged)\b/i.test(t)) return "acoustic";
  if (/\b(live|concert|live\s*version)\b/i.test(t)) return "live";
  if (/\b(cover|covered\s*by)\b/i.test(t)) return "cover";
  if (/\b(reprise)\b/i.test(t)) return "reprise";
  if (/\b(instrumental|karaoke|backing\s*track)\b/i.test(t)) return "instrumental";
  if (/\b(slowed|reverb|lofi|lo-fi)\b/i.test(t)) return "slowed";
  if (/\b(female\s*version|female\s*vocals?)\b|(?:-\s*|\(|\[)\s*female\b|\bfemale\s*[)\]]/i.test(t)) return "female";
  if (/\b(male\s*version|male\s*vocals?)\b|(?:-\s*|\(|\[)\s*male\b|\bmale\s*[)\]]/i.test(t)) return "male";
  if (/\b(sad\s*version)\b|(?:-\s*|\(|\[)\s*sad\b/i.test(t)) return "sad";
  if (/\b(duet\s*version)\b|(?:-\s*|\(|\[)\s*duet\b/i.test(t)) return "duet";
  if (/\b(theme\s*music|bgm)\b/i.test(t)) return "theme";
  return "original";
}

const ARTIST_ALIASES: Record<string, string> = {
  dsp: "devi sri prasad",
  "devi sri prasad": "devi sri prasad",
  "a r rahman": "ar rahman",
  "ar rahman": "ar rahman",
  arrahman: "ar rahman",
  rahman: "ar rahman",
  spb: "sp balasubrahmanyam",
  "sp balasubrahmanyam": "sp balasubrahmanyam",
  "s p balasubrahmanyam": "sp balasubrahmanyam",
  "ks chithra": "ks chithra",
  "k s chithra": "ks chithra",
  chithra: "ks chithra",
  "p susheela": "p susheela",
  "s janaki": "s janaki",
  "kj yesudas": "kj yesudas",
  "k j yesudas": "kj yesudas",
  yesudas: "kj yesudas",
  "shreya ghoshal": "shreya ghoshal",
  "shreya ghosal": "shreya ghoshal",
  "harris jayaraj": "harris jayaraj",
  "harris jayraj": "harris jayaraj",
  "gv prakash kumar": "gv prakash kumar",
  "g v prakash kumar": "gv prakash kumar",
  "gv prakash": "gv prakash kumar",
  "mm keeravaani": "mm keeravaani",
  "m m keeravaani": "mm keeravaani",
  "mm keeravani": "mm keeravaani",
  "m m keeravani": "mm keeravaani",
  keeravani: "mm keeravaani",
  maragathamani: "mm keeravaani",
  "yuvan shankar raja": "yuvan shankar raja",
  yuvan: "yuvan shankar raja",
  ilaiyaraaja: "ilaiyaraaja",
  ilaiyaraja: "ilaiyaraaja",
  ilayaraja: "ilaiyaraaja",
  ilayaraaja: "ilaiyaraaja",
  "anirudh ravichander": "anirudh ravichander",
  anirudh: "anirudh ravichander",
  "thaman s": "thaman s",
  "s thaman": "thaman s",
  "ss thaman": "thaman s",
  thaman: "thaman s",
  "sid sriram": "sid sriram",
  "s sriram": "sid sriram",
  "arijit singh": "arijit singh",
  arijit: "arijit singh",
  "yo yo honey singh": "honey singh",
  "honey singh": "honey singh",
  "guru randhawa": "guru randhawa",
  "the weeknd": "the weeknd",
  weeknd: "the weeknd",
};

/**
 * Normalizes artist name, resolving well-known aliases to canonical identities.
 */
export function normalizeArtistAlias(rawArtist?: string | null | undefined): string {
  if (!rawArtist) return "";
  const primary = extractPrimaryArtist(rawArtist);
  const n = norm(primary);
  return ARTIST_ALIASES[n] || n;
}

/**
 * Stable identity string for a track.
 * Priority:
 * 1. Canonical track ID from music provider.
 * 2. Normalized title + primary artist + version + duration bucket fallback.
 */
export function getTrackIdentity(track: TrackLike): string {
  const canonId = getCanonicalTrackId(track);
  if (canonId) {
    return `canon:${canonId}`;
  }
  const cleanTitle = cleanSongTitle(track.title) || track.title;
  const version = extractTrackVersion(track.title);
  const durSec = durationSec(track.duration);
  const durBucket = durSec > 0 ? Math.round(durSec / 10) * 10 : 0;
  return `meta:${norm(cleanTitle)}|${normalizeArtistAlias(track.artist)}|${version}|${durBucket}`;
}

/** Extracts the clean movie or album name for a track to group soundtrack songs */
export function extractTrackMovieOrAlbum(track?: { album?: string | undefined; title?: string | undefined } | null | undefined): string {
  if (!track) return "";
  const movie = cleanMovieName(track.album, track.title);
  if (movie) return norm(movie);
  if (track.album) return norm(track.album);
  return "";
}

const GENERIC_TITLES = new Set([
  "love", "intro", "outro", "theme", "interlude", "reprise", "remix",
  "instrumental", "track 1", "track 2", "song", "forever", "stay", "home",
  "hello", "goodbye", "hero", "baby", "smile", "rain", "dance", "you",
  "hold on", "one", "alone", "run", "dream", "dreams", "time", "alive",
  "fire", "magic", "night", "nights", "crazy", "angel", "without you",
  "with you", "falling", "fly", "paradise", "memories", "sugar", "happy",
  "sorry", "shine", "closer", "sweet", "beautiful", "stars", "summer",
  "winter", "ghost", "breath", "breathe", "free", "destiny", "desire",
  "hope", "peace", "tears", "sunshine", "sunrise", "moonlight", "prelude",
  "meditation", "ambient", "relax", "sleep", "piano", "guitar", "beat",
]);

export function isGenericTitle(cleanTitle: string): boolean {
  const n = norm(cleanTitle);
  if (!n || n.length < 5) return true;
  return GENERIC_TITLES.has(n);
}

/**
 * Multi-factor similarity score between two tracks (0.0 to 1.0).
 * Weighted across Title, Artist, Version signature, Duration, and Movie/Album.
 */
export function calculateTrackSimilarity(a: TrackLike, b: TrackLike): number {
  // 1. Exact or canonical ID match
  if (a.id && b.id && a.id === b.id) return 1.0;
  const canonA = getCanonicalTrackId(a);
  const canonB = getCanonicalTrackId(b);
  if (canonA && canonB && canonA === canonB) return 1.0;

  // 2. Version signature gate: remixes, covers, acoustic & live recordings MUST NOT merge
  const verA = extractTrackVersion(a.title);
  const verB = extractTrackVersion(b.title);
  if (verA !== verB) {
    return 0.1;
  }

  // 2b. Distinct known languages (e.g. Telugu vs Hindi/Kannada dubbed soundtrack) MUST NOT merge
  const langA = (a as { languageCode?: string }).languageCode?.trim().toLowerCase();
  const langB = (b as { languageCode?: string }).languageCode?.trim().toLowerCase();
  if (
    langA &&
    langB &&
    langA !== "unknown" &&
    langA !== "und" &&
    langA !== "zxx" &&
    langB !== "unknown" &&
    langB !== "und" &&
    langB !== "zxx" &&
    langA !== langB
  ) {
    return 0.15;
  }

  const rawTitleA = a.title || "";
  const rawTitleB = b.title || "";
  const cleanA = cleanSongTitle(rawTitleA) || rawTitleA;
  const cleanB = cleanSongTitle(rawTitleB) || rawTitleB;

  const titleScore = Math.max(
    stringSimilarity(rawTitleA, rawTitleB),
    stringSimilarity(cleanA, cleanB),
  );

  const normArtA = normalizeArtistAlias(a.artist);
  const normArtB = normalizeArtistAlias(b.artist);
  const artistScore = normArtA && normArtB && normArtA === normArtB
    ? 1.0
    : Math.max(stringSimilarity(a.artist, b.artist), stringSimilarity(normArtA, normArtB));

  const durA = durationSec(a.duration);
  const durB = durationSec(b.duration);
  const hasBothDurations = durA > 0 && durB > 0;
  const durationDiff = hasBothDurations ? Math.abs(durA - durB) : -1;

  const genericA = isGenericTitle(cleanA);
  const genericB = isGenericTitle(cleanB);
  const eitherGeneric = genericA || genericB;

  // Generic short titles ("Love", "Stay", "Hero", "Sunrise", etc.) MUST NOT merge across different artists
  if (eitherGeneric && normArtA !== normArtB && artistScore < 0.95) {
    return 0.2;
  }

  // 3. Movie/album soundtrack matching (including when movie name appears as artist credit):
  const movieA = extractTrackMovieOrAlbum(a);
  const movieB = extractTrackMovieOrAlbum(b);
  const movieMatches = Boolean(
    (movieA &&
      movieB &&
      (movieA === movieB ||
        stringSimilarity(movieA, movieB) >= 0.8 ||
        movieA.includes(movieB) ||
        movieB.includes(movieA))) ||
    (movieA && normArtB && (movieA === normArtB || movieA.includes(normArtB) || normArtB.includes(movieA))) ||
    (movieB && normArtA && (movieB === normArtA || movieB.includes(normArtA) || normArtA.includes(movieB))),
  );

  // Case A: Identical or near-identical movie soundtrack song:
  // e.g. "Rambai Neemeeda Narayana" from "Raju Weds Rambai"
  // even if one lists playback singer and one lists composer or movie, same movie + song title + length => duplicate!
  if (
    movieMatches &&
    titleScore >= 0.82 &&
    (durationDiff === -1 || durationDiff <= 5)
  ) {
    return 0.95;
  }

  // Case B: Re-uploaded by different channel/label, artist containment, or token overlap
  const tokensA = tokenizeSorted(normArtA);
  const tokensB = tokenizeSorted(normArtB);
  const tokensOverlap = tokensA.length > 0 && tokensB.length > 0 && tokensA.some((t) => tokensB.includes(t));
  const artistContained = Boolean(normArtA && normArtB && (normArtA.includes(normArtB) || normArtB.includes(normArtA)));

  if (
    titleScore >= 0.88 &&
    (durationDiff === -1 || durationDiff <= 5) &&
    (isChannelOrLabelName(a.artist) ||
      isChannelOrLabelName(b.artist) ||
      artistScore >= 0.5 ||
      artistContained ||
      tokensOverlap)
  ) {
    return 0.95;
  }

  // Case C: Exact/near-exact title and duration match for DISTINCTIVE titles
  // Distinctive songs (not short generic titles like "Love" or "Stay") with matching duration (<= 4s)
  // are the same recording even if credit tags differ (e.g. singer vs composer vs movie credit).
  if (!eitherGeneric && titleScore >= 0.90 && hasBothDurations && durationDiff <= 4) {
    return 0.95;
  }

  let durationScore = 0.85; // neutral when duration is unknown

  if (hasBothDurations) {
    if (durationDiff <= 3) durationScore = 1.0;
    else if (durationDiff <= DURATION_TOLERANCE) durationScore = 0.8;
    else if (durationDiff > 45) return 0.2; // Likely radio vs extended or completely different
    else durationScore = Math.max(0.1, 1.0 - durationDiff / 30);
  }

  const baseScore = titleScore * 0.45 + artistScore * 0.4 + durationScore * 0.15;
  if (movieMatches && titleScore >= 0.75) {
    return Math.max(baseScore, 0.90);
  }
  return baseScore;
}

/**
 * Check if two tracks represent the same logical song using multi-factor matching.
 */
export function areSameTrack(a: TrackLike, b: TrackLike): boolean {
  if (a.id && b.id && a.id === b.id) return true;
  const canonA = getCanonicalTrackId(a);
  const canonB = getCanonicalTrackId(b);
  if (canonA && canonB && canonA === canonB) return true;
  return calculateTrackSimilarity(a, b) >= 0.88;
}

// ─── Deduplication ─────────────────────────────────────────────────

export interface DedupeTracksOptions {
  likedIds?: Set<string> | undefined;
  likedTracks?: TrackLike[] | undefined;
  downloadedIds?: Set<string> | undefined;
}

/**
 * Remove duplicate tracks from an array using multi-factor fuzzy clustering.
 * Preserves first occurrence and retains highest-fidelity metadata.
 * Prioritizes liked and downloaded track entries so user favorite status is preserved.
 */
export function dedupeTracks<T extends TrackLike>(
  tracks: T[],
  options?: DedupeTracksOptions,
): T[] {
  const out: T[] = [];

  for (const candidate of tracks) {
    if (!candidate) continue;
    const existingIndex = out.findIndex((existing) => areSameTrack(existing, candidate));
    if (existingIndex === -1) {
      out.push(candidate);
    } else {
      const existing = out[existingIndex]!;
      const existingIsLiked =
        Boolean(options?.likedIds?.has(existing.id)) ||
        Boolean(options?.likedTracks?.some((t) => areSameTrack(t, existing)));
      const candidateIsLiked =
        Boolean(options?.likedIds?.has(candidate.id)) ||
        Boolean(options?.likedTracks?.some((t) => areSameTrack(t, candidate)));

      const existingIsDownloaded = Boolean(options?.downloadedIds?.has(existing.id));
      const candidateIsDownloaded = Boolean(options?.downloadedIds?.has(candidate.id));

      const candidatePriority =
        (candidateIsLiked ? 2 : 0) + (candidateIsDownloaded ? 1 : 0);
      const existingPriority =
        (existingIsLiked ? 2 : 0) + (existingIsDownloaded ? 1 : 0);

      const preferred = candidatePriority > existingPriority ? candidate : existing;
      const secondary = preferred === candidate ? existing : candidate;

      const preferredHasBetterArtist = preferred.artist && !isChannelOrLabelName(preferred.artist);
      const secondaryHasBetterArtist = secondary.artist && !isChannelOrLabelName(secondary.artist);
      const chosenArtist = preferredHasBetterArtist
        ? preferred.artist
        : secondaryHasBetterArtist
          ? secondary.artist
          : preferred.artist || secondary.artist;

      const merged: T = {
        ...secondary,
        ...preferred,
        artist: chosenArtist,
        album: preferred.album || secondary.album,
        duration: preferred.duration || secondary.duration,
        thumbnail: preferred.thumbnail || secondary.thumbnail,
        previewUrl: preferred.previewUrl || secondary.previewUrl,
      };
      out[existingIndex] = merged;
    }
  }
  return out;
}

/**
 * Check if a track is liked, matching either by exact ID or by logical identity (same movie + title + duration)
 * across alternate releases.
 */
export function isTrackLiked(
  track?: TrackLike | null,
  likedIds?: Set<string>,
  likedTracks?: TrackLike[],
): boolean {
  if (!track) return false;
  if (track.id && likedIds?.has(track.id)) return true;
  if (!likedTracks || likedTracks.length === 0) return false;
  return likedTracks.some((liked) => areSameTrack(liked, track));
}

/**
 * Check if a track already exists in a collection.
 */
export function trackExistsIn<T extends TrackLike>(collection: T[], track: T): boolean {
  return collection.some((t) => areSameTrack(t, track));
}

/**
 * Append a track to a collection only if it's not already present.
 */
export function appendIfNew<T extends TrackLike>(collection: T[], track: T): T[] {
  if (trackExistsIn(collection, track)) return collection;
  return [...collection, track];
}

/** Extracts the main leading artist from complex multi-artist strings */
export function extractPrimaryArtist(rawArtist?: string | null | undefined): string {
  if (!rawArtist) return "";
  const firstPart = rawArtist.split(/[,&/|]|\b(?:feat|ft|featuring|with|and)\b/i)[0] || "";
  return norm(firstPart);
}

export interface DiversifyOptions {
  /** Maximum number of tracks allowed from the same primary artist. Defaults to 2. */
  maxPerArtist?: number | undefined;
  /** Maximum number of tracks allowed from the same movie/soundtrack album. Defaults to 1. */
  maxPerAlbum?: number | undefined;
  /** Minimum number of intervening tracks required between songs by the same artist. Defaults to 2. */
  minArtistSpacing?: number | undefined;
  /** Minimum number of intervening tracks required between songs from the same movie/album. Defaults to 3. */
  minAlbumSpacing?: number | undefined;
}

/**
 * Enforces per-artist and per-movie diversity and interleaving across recommendations and queues.
 * Prevents continuous clusters of the same singer or same movie soundtrack.
 */
export function diversifyTrackList<T extends TrackLike>(
  tracks: T[],
  options?: DiversifyOptions,
): T[] {
  if (!tracks || tracks.length <= 1) return tracks ?? [];

  const maxPerArtist = Math.max(1, options?.maxPerArtist ?? 2);
  const maxPerAlbum = Math.max(1, options?.maxPerAlbum ?? 1);
  const minArtistSpacing = Math.max(1, options?.minArtistSpacing ?? 2);
  const minAlbumSpacing = Math.max(1, options?.minAlbumSpacing ?? 3);

  // Deduplicate before diversifying
  const deduped = dedupeTracks(tracks);

  // Pool candidates
  const candidates: Array<{ track: T; artist: string; album: string }> = deduped.map((t) => ({
    track: t,
    artist: normalizeArtistAlias(t.artist) || extractPrimaryArtist(t.artist),
    album: extractTrackMovieOrAlbum(t),
  }));

  const artistCounts = new Map<string, number>();
  const albumCounts = new Map<string, number>();
  const result: T[] = [];
  const recentArtists: string[] = [];
  const recentAlbums: string[] = [];

  while (candidates.length > 0) {
    // Purge any candidates whose artist or album cap has already been reached
    for (let cIdx = candidates.length - 1; cIdx >= 0; cIdx--) {
      const c = candidates[cIdx]!;
      const aCount = c.artist ? (artistCounts.get(c.artist) || 0) : 0;
      const albCount = c.album ? (albumCounts.get(c.album) || 0) : 0;
      if ((c.artist && aCount >= maxPerArtist) || (c.album && albCount >= maxPerAlbum)) {
        candidates.splice(cIdx, 1);
      }
    }

    if (candidates.length === 0) break;

    let bestIndex = -1;
    let bestPenalty = Infinity;

    for (let i = 0; i < candidates.length; i++) {
      const { artist, album } = candidates[i]!;

      // Spacing penalties: how recently was this artist/album used?
      let spacingPenalty = 0;
      if (artist) {
        const lastIdx = recentArtists.lastIndexOf(artist);
        if (lastIdx !== -1) {
          const dist = recentArtists.length - lastIdx; // 1 means immediate previous track
          if (dist <= minArtistSpacing) {
            spacingPenalty += (minArtistSpacing - dist + 1) * 1000;
          }
        }
      }
      if (album) {
        const lastIdx = recentAlbums.lastIndexOf(album);
        if (lastIdx !== -1) {
          const dist = recentAlbums.length - lastIdx;
          if (dist <= minAlbumSpacing) {
            spacingPenalty += (minAlbumSpacing - dist + 1) * 2000;
          }
        }
      }

      // Base index penalty to preserve original ranking order when diverse
      const rankPenalty = i;
      const totalPenalty = spacingPenalty + rankPenalty;

      if (totalPenalty < bestPenalty) {
        bestPenalty = totalPenalty;
        bestIndex = i;
        if (totalPenalty === rankPenalty) {
          break; // Ideal candidate with zero collisions
        }
      }
    }

    if (bestIndex === -1) break;

    const chosen = candidates.splice(bestIndex, 1)[0]!;
    result.push(chosen.track);

    if (chosen.artist) {
      artistCounts.set(chosen.artist, (artistCounts.get(chosen.artist) || 0) + 1);
      recentArtists.push(chosen.artist);
    } else {
      recentArtists.push("");
    }

    if (chosen.album) {
      albumCounts.set(chosen.album, (albumCounts.get(chosen.album) || 0) + 1);
      recentAlbums.push(chosen.album);
    } else {
      recentAlbums.push("");
    }
  }

  return result;
}

/**
 * Cleans YouTube video titles and channel names to yield clean song titles, real artist names, and album names.
 * Strips record labels (e.g. SonyMusicSouthVEVO, Aditya Music, T-Series) and video junk (e.g. Video Song, 4K, Official Video).
 */
export function cleanYouTubeTrackMetadata(
  rawTitle: string,
  rawArtist: string,
): { title: string; artist: string; album?: string } {
  let title = (rawTitle || "").trim();
  let artist = (rawArtist || "").trim();
  let album: string | undefined = undefined;

  const LABEL_PATTERNS = [
    /vevo$/i,
    /-\s*topic$/i,
    /\b(music|records|recordings|series|company|official|audio|entertainment|films|studios|production|media)\b/i,
    /\b(t-series|saregama|lahari|yrf|tips|aditya|sony|zee|speed\s*records|eros|geetha\s*arts|think\s*music|mango|madhura|times\s*music|volga|maa\s*paata)\b/i,
  ];
  const isLabelArtist = isChannelOrLabelName(artist) || LABEL_PATTERNS.some((p) => p.test(artist));

  // Extract '(From "Album/Movie")' if present
  const fromMatch = title.match(/\((?:From\s+["']?([^"')]+)["']?)\)/i);
  if (fromMatch && fromMatch[1]) {
    album = fromMatch[1].trim();
  }

  // Normalize delimiters (double pipes || -> |, // -> |)
  let cleaned = title
    .replace(/\|\|+/g, " | ")
    .replace(/\/\/+/g, " | ")
    .trim();

  // Strip typical video noise tags
  cleaned = cleaned
    .replace(/\s*\[[^\]]*\b(official|video|song|lyric|audio|4k|8k|hd|1080p|720p|1440p|remastered)\b[^\]]*\]/gi, "")
    .replace(/\s*\([^)]*\b(official|video|song|lyric|audio|4k|8k|hd|1080p|720p|1440p|remastered)\b[^)]*\)/gi, "")
    .replace(/\s*\|\s*(official\s*(music\s*)?video|video\s*song|lyric(al)?\s*video|full\s*(video\s*)?song|audio\s*song|audio|4k|8k|hd|1080p|remastered).*/gi, "")
    .replace(/\s*\|\s*$/g, "")
    .trim();

  // Strip noise phrases commonly in Indian YouTube titles
  cleaned = cleaned
    .replace(/\b(8k|4k|1080p|720p|hd|uhd)\s+full\s+song\b/gi, "")
    .replace(/\bwith\s*(?:telugu|hindi|tamil|english|kannada|malayalam)?\s*lyrics?\b/gi, "")
    .replace(/\bfull\s*song\s*with\s*lyrics\b/gi, "")
    .replace(/\b(full\s*song|video\s*song|lyric(al)?\s*song|audio\s*song)\b/gi, "")
    .trim();

  // Check colon pattern: "Movie: Song Name" (e.g. "Aashiqui 2: Tum Hi Ho")
  const colonMatch = cleaned.match(/^([^:|]+?)\s*:\s*(.+)$/);
  if (colonMatch && colonMatch[1] && colonMatch[2] && !colonMatch[1].includes(" - ")) {
    if (!album) album = colonMatch[1].trim();
    cleaned = colonMatch[2].trim();
  }

  const cleanPart = (str: string) =>
    str
      .replace(/\b(video\s*song|lyric(al)?\s*video|video|full\s*song|audio\s*song|audio|lyric(al)?)\b/gi, "")
      .replace(/^[-–—:\s|]+|[-–—:\s|]+$/g, "")
      .trim();

  // Split by pipe '|'
  const pipeParts = cleaned.split(/\s*\|\s*/).map((p) => p.trim()).filter(Boolean);

  if (pipeParts.length > 1 && pipeParts[0]) {
    const movieIndicatorRe = /^(.+?)\s+(?:telugu|hindi|tamil|malayalam|kannada)?\s*(?:movie|film|cinema|songs?)$/i;

    let candidateTitle = "";
    let candidateAlbum = album;

    const firstMovieMatch = pipeParts[0].match(movieIndicatorRe);
    const secondMovieMatch = pipeParts[1]?.match(movieIndicatorRe);

    if (firstMovieMatch && firstMovieMatch[1]) {
      candidateAlbum = firstMovieMatch[1].trim();
      candidateTitle = cleanPart(pipeParts[1] || "");
    } else if (secondMovieMatch && secondMovieMatch[1]) {
      candidateAlbum = secondMovieMatch[1].trim();
      candidateTitle = cleanPart(pipeParts[0] || "");
    } else {
      const dashInFirst = pipeParts[0].split(/\s+-\s+/);
      if (dashInFirst.length === 2 && dashInFirst[0] && dashInFirst[1]) {
        const part0 = dashInFirst[0].trim();
        const isPart0Movie =
          /\b(movie|film|cinema)\b/i.test(part0) ||
          /\((?:telugu|hindi|tamil|malayalam|kannada)\)/i.test(part0) ||
          (isLabelArtist && pipeParts.length > 2);
        if (isPart0Movie) {
          if (!candidateAlbum) {
            candidateAlbum = part0.replace(/\s+(?:telugu|hindi|tamil|malayalam|kannada)?\s*(?:movie|film|cinema)$/i, "").trim();
          }
        } else if (isLabelArtist) {
          artist = part0;
        }
        candidateTitle = cleanPart(dashInFirst[1]);
      } else {
        candidateTitle = cleanPart(pipeParts[0]);
        if (!candidateAlbum && pipeParts[1]) {
          candidateAlbum = cleanPart(pipeParts[1]);
        }
      }
    }

    title = candidateTitle || cleanPart(pipeParts[0]);
    if (candidateAlbum) album = candidateAlbum;

    if (isLabelArtist) {
      // Find artist among remaining parts
      const remaining = pipeParts.filter((p) => p !== pipeParts[0] && (!album || !p.includes(album)) && cleanPart(p) !== title);
      if (remaining.length > 0) {
        const singerPart = remaining.find((p) => /\b(shreya|arijit|anirudh|thaman|sid sriram|spb|raja|radhan|sagar|chaitra)\b/i.test(p));
        artist = singerPart || remaining[remaining.length - 1] || "";
      } else {
        artist = "";
      }
    }
  } else {
    // Single or no pipe, check dash 'Artist - Title' or 'Movie - Title'
    const dashParts = cleaned.split(/\s+-\s+/);
    if (dashParts.length === 2 && dashParts[0] && dashParts[1]) {
      const part0 = dashParts[0].trim();
      const part1 = cleanPart(dashParts[1]);
      const isPart0Movie = /\b(movie|film|cinema)\b/i.test(part0) || /\((?:telugu|hindi|tamil|malayalam|kannada)\)/i.test(part0);
      if (isPart0Movie) {
        album = part0.replace(/\s+(?:telugu|hindi|tamil|malayalam|kannada)?\s*(?:movie|film|cinema)$/i, "").trim();
        title = part1;
      } else {
        artist = part0;
        title = part1;
      }
    } else {
      title = cleanPart(cleaned);
    }
  }

  // Remove (From ...) from title once captured in album
  title = title.replace(/\s*\((?:From\s+["']?[^"')]+["']?)\)/gi, "").trim();

  // Clean trailing punctuation
  title = title.replace(/^[-–—:\s|]+|[-–—:\s|]+$/g, "").trim();
  artist = artist.replace(/^[-–—:\s|]+|[-–—:\s|]+$/g, "").trim();
  if (album) {
    album = album.replace(/^[-–—:\s|]+|[-–—:\s|]+$/g, "").trim();
  }

  // If artist still ends in VEVO or - Topic, strip it and split CamelCase if needed
  if (/VEVO$/i.test(artist)) {
    artist = artist.replace(/VEVO$/i, "").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  }
  artist = artist.replace(/\s*-\s*Topic$/i, "").trim();

  return {
    title: title || rawTitle,
    artist: (isLabelArtist && (isChannelOrLabelName(artist) || LABEL_PATTERNS.some((p) => p.test(artist)))) ? "" : (artist || rawArtist),
    ...(album ? { album } : {}),
  };
}

/**
 * Sanitises any track's title and artist for UI display.
 *
 * Beyond the YouTube-specific cleanup this also normalises catalog metadata:
 * plugin titles keep the `(From "Movie")` clause and JioSaavn mirrors that whole
 * polluted string into `album`, so the movie name was never shown and the junk
 * leaked into every card. The derived movie name now REPLACES a polluted album
 * (previously it was only set when the album was missing, so it was discarded).
 */
export function cleanTrackDisplayMetadata<T extends TrackLike>(track: T): T {
  if (!track || !track.title) return track;
  const { title, artist, album } = cleanYouTubeTrackMetadata(track.title, track.artist);
  const cleanTitle = cleanSongTitle(title) || title;
  const rawAlbum = album || (track as any).album;
  const movie = cleanMovieName(rawAlbum, cleanTitle) || (album ? album : undefined);
  const cleanArtist = isChannelOrLabelName(artist) ? "" : artist;
  const finalArtist = cleanArtist || (track.artist && !isChannelOrLabelName(track.artist) ? track.artist : "");
  return {
    ...track,
    title: cleanTitle,
    artist: finalArtist,
    ...(movie ? { album: movie } : {}),
  };
}
