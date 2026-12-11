/**
 * Session-level feed freshness for recommendation candidates.
 *
 * Guarantees for every Home refresh / feed build:
 *  - Previously displayed track IDs are excluded (session-scoped, NOT permanent).
 *  - Liked track IDs are excluded from fresh candidates (they stay in the Library).
 *  - Recently played track IDs are excluded where available.
 *  - The currently playing track is excluded.
 *  - ONE ENTRY PER ACTUAL SONG, not per upload ID: the same song re-uploaded by
 *    another user/channel (different track ID) is collapsed via fuzzy matching —
 *    areSameTrack() (title similarity + duration tolerance) PLUS an artist
 *    similarity gate. Artist/movie names alone NEVER merge two songs ("Love" by
 *    Artist A and "Love" by Artist B stay distinct).
 *  - Only tracks with a KNOWN duration in (0, 600] seconds pass the duration gate.
 *    Unknown / null / invalid durations are NEVER assumed short — they are excluded.
 *
 * Ordering contract: these hard filters run BEFORE Thompson Sampling ranking,
 * queue creation, AutoDJ extension, recommendation display, playSong(), and
 * next-track selection.
 */

import { areSameTrack, cleanSongTitle, norm, normalizeArtistAlias, stringSimilarity, type TrackLike } from "./track-dedup";
import { isChannelOrLabelName } from "./track-metadata";
import { MAX_TRACK_DURATION_SECONDS, parseDurationSeconds, isOriginalSong } from "./track-filters";
import type { Track } from "./types";

export { MAX_TRACK_DURATION_SECONDS } from "./track-filters";

export interface FeedExclusions {
  /** Track IDs already shown in this session's recommendation feeds. */
  previouslyDisplayedIds?: ReadonlySet<string> | undefined;
  /** Track IDs the user has liked. Excluded from fresh picks; Library is unaffected. */
  likedIds?: ReadonlySet<string> | undefined;
  /** Track IDs the user has already downloaded. Excluded from fresh discovery picks so refresh delivers new songs. */
  downloadedIds?: ReadonlySet<string> | undefined;
  /** Track IDs the user has disliked. Always excluded. */
  dislikedIds?: ReadonlySet<string> | undefined;
  /** Track IDs played recently (session history). Excluded where available. */
  recentlyPlayedIds?: ReadonlySet<string> | undefined;
  /** ID of the track currently loaded/playing. Always excluded. */
  currentTrackId?: string | null | undefined;
  /** Real track objects already displayed — enables fuzzy same-song matching across upload IDs. */
  previouslyDisplayed?: readonly TrackLike[] | undefined;
  /** Real liked track objects — a re-upload of a liked song is also excluded. */
  liked?: readonly TrackLike[] | undefined;
  /** Real downloaded track objects — fuzzy exclusion across upload IDs. */
  downloaded?: readonly TrackLike[] | undefined;
  /** Real disliked track objects — fuzzy exclusion across upload IDs. */
  disliked?: readonly TrackLike[] | undefined;
  /** Real recently-played track objects — fuzzy exclusion across upload IDs. */
  recentlyPlayed?: readonly TrackLike[] | undefined;
  /** The currently loaded track object — fuzzy exclusion across upload IDs. */
  current?: TrackLike | null | undefined;
}

/**
 * Same LOGICAL song check: delegates to the unified areSameTrack() multi-factor
 * identity matcher (incorporating title similarity, version gating, generic title
 * protection, movie/album grouping, and artist alias/label containment).
 */
export function sameSong(a: TrackLike, b: TrackLike): boolean {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  return areSameTrack(a, b);
}

/**
 * Robust cross-section and queue deduplication check:
 * Matches identical songs across different providers or upload versions
 * (e.g. YouTube video with intro/dialogue vs JioSaavn studio track),
 * even when durations differ slightly or artist names differ between
 * singer/composer/movie credits.
 */
export function isFuzzySameSong(a: TrackLike, b: TrackLike): boolean {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  if (sameSong(a, b)) return true;
  if (areSameTrack(a, b)) return true;
  const titleA = norm(cleanSongTitle(a.title) || a.title);
  const titleB = norm(cleanSongTitle(b.title) || b.title);
  if (!titleA || !titleB) return false;
  if (titleA === titleB || stringSimilarity(titleA, titleB) >= 0.85) {
    const artA = normalizeArtistAlias(a.artist);
    const artB = normalizeArtistAlias(b.artist);
    if (!artA || !artB) return true;
    if (
      artA === artB ||
      stringSimilarity(artA, artB) >= 0.75 ||
      artA.includes(artB) ||
      artB.includes(artA) ||
      isChannelOrLabelName(a.artist) ||
      isChannelOrLabelName(b.artist)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Track ID for any candidate shape (defensive against non-object entries).
 * Returns null for entries without a usable ID — callers should drop those.
 */
export function trackIdOf(candidate: unknown): string | null {
  if (!candidate || typeof candidate !== "object") return null;
  const id = (candidate as { id?: unknown }).id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * Duration gate: a track is playable/recommendable only when its duration is
 * known and satisfies 0 < durationSeconds <= 600 (10 minutes).
 * 10:00 exactly is ALLOWED; 10:01 is REJECTED; unknown duration is REJECTED.
 */
export type PlayableDurationTrack =
  | {
      duration?: string | number | null | undefined;
      durationSeconds?: number | null | undefined;
    }
  | Partial<TrackLike>;

export function hasPlayableDuration(
  track: PlayableDurationTrack | null | undefined,
): boolean {
  if (!track) return false;
  let secs = 0;
  if (typeof track.durationSeconds === "number" && Number.isFinite(track.durationSeconds) && track.durationSeconds > 0) {
    secs = track.durationSeconds >= 10000
      ? Math.floor(track.durationSeconds / 1000)
      : Math.floor(track.durationSeconds);
  } else {
    secs = parseDurationSeconds(track.duration ?? undefined);
  }
  return secs > 0 && secs <= MAX_TRACK_DURATION_SECONDS;
}

/**
 * Remove duplicate track IDs, preserving first-seen order.
 * Entries without a usable ID are dropped entirely.
 */
export function uniqueByTrackId<T>(tracks: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const t of tracks) {
    const id = trackIdOf(t);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(t);
  }
  return out;
}

/**
 * Apply ALL hard freshness + duration filters to a candidate pool.
 * Run this BEFORE Thompson Sampling ranking.
 * Strict pipeline order:
 *   1. duration filter (0 < secs <= 600, unknown rejected)
 *   2. in-pool logical duplicate removal (first occurrence wins)
 *   3. previously-displayed exclusion (exact ID or logical same song)
 *   4. liked exclusion (exact ID or logical same song)
 *   5. recently-played exclusion (exact ID or logical same song)
 *   6. current-track exclusion (exact ID or logical same song)
 */
export function filterFeedCandidates<T extends TrackLike>(
  tracks: readonly T[],
  exclusions: FeedExclusions,
): T[] {
  const currentId = exclusions.currentTrackId ?? null;
  const currentTrack = exclusions.current ?? null;
  const exclusionPairs: Array<{ ids?: ReadonlySet<string> | undefined; list: readonly TrackLike[] }> = [
    { ids: exclusions.previouslyDisplayedIds, list: exclusions.previouslyDisplayed ?? [] },
    { ids: exclusions.likedIds, list: exclusions.liked ?? [] },
    { ids: exclusions.downloadedIds, list: exclusions.downloaded ?? [] },
    { ids: exclusions.dislikedIds, list: exclusions.disliked ?? [] },
    { ids: exclusions.recentlyPlayedIds, list: exclusions.recentlyPlayed ?? [] },
  ];

  const out: T[] = [];
  for (const t of tracks) {
    const id = trackIdOf(t);
    if (!id) continue;

    // 1. Duration & original-song quality gate
    if (!hasPlayableDuration(t)) continue;
    if (!isOriginalSong(t)) continue;

    // 2. In-pool logical duplicate removal: first valid occurrence wins
    if (out.some((existing) => sameSong(existing, t))) continue;

    // 3. Exclude previously displayed, liked, downloaded, disliked, and recently played tracks
    const isExcluded = exclusionPairs.some(
      ({ ids, list }) => ids?.has(id) || list.some((r) => sameSong(r, t)),
    );
    if (isExcluded) continue;

    // 4. Exclude current track
    if (currentId && id === currentId) continue;
    if (currentTrack && sameSong(currentTrack, t)) continue;

    out.push(t);
  }
  return out;
}

/**
 * Filters out any candidate that matches a track already displayed in other sections
 * or queues using both exact ID matching and fuzzy same-song identity detection.
 */
export function excludeSectionDuplicates<T extends TrackLike>(
  candidates: readonly T[],
  otherSectionTracks: readonly TrackLike[],
): T[] {
  if (otherSectionTracks.length === 0) return [...candidates];
  const excludedIds = new Set<string>();
  for (const ot of otherSectionTracks) {
    if (ot?.id) excludedIds.add(ot.id);
  }
  return candidates.filter(
    (c) =>
      Boolean(c?.id) &&
      !excludedIds.has(c.id) &&
      !otherSectionTracks.some((ot) => isFuzzySameSong(c, ot)),
  );
}

/**
 * Deep candidate search: iterates through candidate batches (pages/providers)
 * until enough fresh, un-displayed songs are collected or sources are exhausted.
 */
export async function collectFreshCandidates<T extends TrackLike>(
  fetchBatch: (depth: number) => Promise<readonly T[] | null | undefined> | readonly T[] | null | undefined,
  exclusions: FeedExclusions,
  options?: {
    targetCount?: number;
    maxDepth?: number;
  },
): Promise<T[]> {
  const targetCount = options?.targetCount ?? 16;
  const maxDepth = options?.maxDepth ?? 5;
  const candidates: T[] = [];
  let depth = 1;

  while (depth <= maxDepth) {
    const batch = await fetchBatch(depth);
    if (!batch || batch.length === 0) break;

    const prevCount = candidates.length;
    for (const t of batch) {
      if (t && !candidates.some((existing) => sameSong(existing, t))) {
        candidates.push(t);
      }
    }

    const fresh = filterFeedCandidates(candidates, exclusions);
    if (fresh.length >= targetCount) {
      return fresh;
    }

    // Stop if batch added no new candidates (source exhausted)
    if (candidates.length === prevCount) {
      break;
    }

    depth++;
  }

  return filterFeedCandidates(candidates, exclusions);
}

/**
 * Record the given tracks as displayed for this session. Mutates the provided
 * session set in place. Session-scoped only: never persisted, never stored in
 * the library or cloud, and never used as a permanent dislike signal.
 */
export function recordDisplayedTracks(targetSet: Set<string>, tracks: readonly unknown[]): void {
  for (const t of tracks) {
    const id = trackIdOf(t);
    if (id) targetSet.add(id);
  }
}

export interface SessionFeedState {
  /** Live view of displayed IDs for this session. */
  readonly previouslyDisplayedIds: ReadonlySet<string>;
  /** Mark tracks as displayed for the remainder of this session. */
  record(tracks: readonly unknown[]): void;
  /** Build exclusions for a feed build, merging the given recently-played IDs. */
  snapshot(
    recentlyPlayed?: readonly unknown[],
    likedIds?: ReadonlySet<string>,
    currentTrackId?: string | null,
  ): FeedExclusions;
}

/** Create a session-scoped feed freshness state (lives only for this page session). */
export function createSessionFeedState(): SessionFeedState {
  const displayed = new Set<string>();
  const recent = new Set<string>();
  return {
    previouslyDisplayedIds: displayed,
    record(tracks) {
      recordDisplayedTracks(displayed, tracks);
    },
    snapshot(recentlyPlayed, likedIds, currentTrackId) {
      if (recentlyPlayed) recordDisplayedTracks(recent, recentlyPlayed);
      return {
        previouslyDisplayedIds: displayed,
        recentlyPlayedIds: recent,
        likedIds,
        currentTrackId: currentTrackId ?? null,
      };
    },
  };
}

/**
 * Ensures explicit Daily Mix / section refreshes strictly place unseen songs ahead
 * of any needed backfill, so downstream ranking (e.g. Thompson Sampling) never
 * promotes previously displayed songs back into top slots.
 */
export function partitionAndRankRefreshedMix<T extends TrackLike>(
  candidates: readonly T[],
  previousMix: readonly T[],
  rankFn: (items: T[]) => T[],
  options?: { minFreshBeforeBackfill?: number },
): T[] {
  const minFresh = options?.minFreshBeforeBackfill ?? 8;
  if (previousMix.length === 0) {
    return rankFn([...candidates]);
  }

  const freshFromPrev = candidates.filter(
    (t) => !previousMix.some((pr) => pr.id === t.id || sameSong(pr, t)),
  );
  const rankedFresh = rankFn(freshFromPrev);
  if (rankedFresh.length >= minFresh) {
    return rankedFresh;
  }

  const backfill = candidates.filter(
    (t) => !freshFromPrev.some((f) => f.id === t.id || sameSong(f, t)),
  );
  const rankedBackfill = rankFn(backfill);
  return [...rankedFresh, ...rankedBackfill];
}

/**
 * Builds bounded exclusion lists for explicit section refreshes (`exclude` + `recentSeenIds`).
 * Prioritizes the section's own previous tracks ahead of sibling sections and global seen
 * history so high-cardinality caches never truncate the previous batch past the cap.
 */
export function buildRefreshExclusionLists(options: {
  previousTracks?: readonly TrackLike[] | undefined;
  otherSectionTracks?: readonly TrackLike[] | undefined;
  recentSeenIds?: readonly string[] | undefined;
  formatLabel: (t: TrackLike) => string;
  isExplicitRefresh: boolean;
  maxExclude?: number | undefined;
  maxRecentSeen?: number | undefined;
}): { excludeLabels: string[]; recentSeenIds: string[] } {
  const maxExclude = options.maxExclude ?? 250;
  const maxRecentSeen = options.maxRecentSeen ?? 250;
  const prevTracks = options.isExplicitRefresh ? (options.previousTracks ?? []) : [];
  const otherTracks = options.otherSectionTracks ?? [];

  const prevIds = prevTracks.map((t) => t?.id).filter((id): id is string => Boolean(id));
  const prevLabels = prevTracks.map(options.formatLabel).filter(Boolean);
  const otherIds = otherTracks.map((t) => t?.id).filter((id): id is string => Boolean(id));
  const otherLabels = otherTracks.map(options.formatLabel).filter(Boolean);

  const excludeLabels = Array.from(
    new Set([...prevIds, ...prevLabels, ...otherIds, ...otherLabels]),
  ).slice(0, maxExclude);

  const recentSeenIds = Array.from(
    new Set([...prevIds, ...otherIds, ...(options.recentSeenIds ?? [])].filter(Boolean)),
  ).slice(0, maxRecentSeen);

  return { excludeLabels, recentSeenIds };
}
