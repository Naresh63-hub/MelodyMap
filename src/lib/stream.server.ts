/**
 * Resolves a direct, high-quality audio stream URL.
 * Dual-hybrid architecture: JioSaavn (stable 160kbps CDN stream) as primary,
 * with Audius and Jamendo as direct CC/indie fallbacks.
 */

import { createLruCache } from "./lru-cache";
import { getAudiusStreamUrlsById, searchAudius } from "./providers/audius";
import { resolveJamendoById, searchJamendo } from "./providers/jamendo";
import { resolveSaavnByMeta, resolveSaavnById } from "./providers/saavn";

// Prioritize IPv4 DNS lookups in Node.js to avoid 10s connect timeouts on unroutable IPv6 addresses
try {
  import("node:dns").then((dns) => {
    if (typeof dns.setDefaultResultOrder === "function") {
      dns.setDefaultResultOrder("ipv4first");
    }
  }).catch(() => {});
} catch {}

export type StreamQuality = "saver" | "standard" | "high";

export type StreamMeta = {
  url: string;
  mimeType: string;
  contentLength: number | null;
  audioBitrate: number | null;
  /** Which resolver produced this stream. */
  source?: "saavn" | "audius" | "jamendo";
};

// ─── Audius match scoring ────────────────────────────────────────────

const AUDIUS_MIN_SCORE = 2.6;

/** Lowers case, strips bracketed tags/punctuation, returns word tokens. */
function titleTokens(text: string | null | undefined): string[] {
  return (text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Score an Audius candidate against the original track (pure, exported for tests).
 *
 * Covers/re-recordings usually have a DIFFERENT artist name and a somewhat
 * different length, so the original artist's own Audius upload wins on artist
 * overlap; duration proximity breaks ties. Title overlap anchors the match.
 * Max ≈ 5 (2 title + 2 artist + 1 duration).
 */
export function scoreAudiusCandidate(
  candidate: { title?: string; artist?: string; durationSeconds?: number },
  target: { title: string; artist: string; durationSeconds: number | null },
): number {
  let score = 0;

  const candTitleTokens = titleTokens(candidate.title);
  const targetTitleTokens = titleTokens(target.title);
  if (targetTitleTokens.length === 0 || candTitleTokens.length === 0) return 0;
  const candTitle = new Set(candTitleTokens);
  let overlap = 0;
  for (const tok of targetTitleTokens) if (candTitle.has(tok)) overlap++;
  score += (overlap / Math.max(targetTitleTokens.length, candTitleTokens.length)) * 2;

  // Strict check: if there is no title word overlap at all, it's a completely different track
  if (overlap === 0) return 0;

  const candArtist = titleTokens(candidate.artist).join(" ");
  const targetArtist = titleTokens(target.artist);
  if (targetArtist.length > 0 && candArtist) {
    const hits = targetArtist.filter((t) => candArtist.includes(t)).length;
    score += (hits / targetArtist.length) * 2;
  }

  const candDur = Number(candidate.durationSeconds) || 0;
  if (target.durationSeconds && target.durationSeconds > 0 && candDur > 0) {
    const diff = Math.abs(candDur - target.durationSeconds);
    score += Math.max(0, 1 - diff / Math.max(20, target.durationSeconds * 0.2));
  }

  return score;
}

// ─── Stream URL cache (LRU, 25-min TTL) ──────────────────────────────

const streamCache = createLruCache<StreamMeta>(200, 25 * 60 * 1000);

/** Invalidate a cached stream URL (e.g. when playback fails mid-stream). */
export function invalidateStreamCache(videoId: string) {
  streamCache.delete(`${videoId}:high`);
  streamCache.delete(`${videoId}:standard`);
  streamCache.delete(`${videoId}:saver`);
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// ─── Pre-Provisioned Binary Resolution Stub ─────────────────────────

export async function getYtDlpInstance() {
  return null;
}

// ─── Per-track resolve backoff ──────────────────────────────────────

const TRACK_FAILURE_THRESHOLD = 2;
const TRACK_BACKOFF_BASE_MS = 60 * 1000;
const TRACK_BACKOFF_MAX_MS = 10 * 60 * 1000;

const resolveFailures = new Map<string, { count: number; blockedUntil: number }>();

/** Reset backoff for a track (e.g. on user-initiated replay or reconnect). */
export function clearTrackBackoff(videoId: string) {
  resolveFailures.delete(videoId);
}

/** True when this videoId is currently allowed to attempt resolution. */
function isTrackAllowed(videoId: string, bypass = false): boolean {
  if (bypass) {
    resolveFailures.delete(videoId);
    return true;
  }
  const state = resolveFailures.get(videoId);
  if (!state) return true;
  return Date.now() >= state.blockedUntil;
}

function recordResolveSuccess(videoId: string) {
  resolveFailures.delete(videoId);
}

/** Exponential backoff for a track that keeps failing to resolve (pure, exported for tests). */
export function computeTrackBackoffMs(failureCount: number): number {
  return Math.min(
    TRACK_BACKOFF_BASE_MS * Math.pow(2, failureCount - TRACK_FAILURE_THRESHOLD),
    TRACK_BACKOFF_MAX_MS,
  );
}

function recordResolveFailure(videoId: string) {
  const state = resolveFailures.get(videoId) ?? { count: 0, blockedUntil: 0 };
  state.count += 1;
  if (state.count >= TRACK_FAILURE_THRESHOLD) {
    const backoff = computeTrackBackoffMs(state.count);
    state.blockedUntil = Date.now() + backoff;
    console.warn(
      `[stream] Track ${videoId} failed ${state.count} resolutions — backing off for ${Math.round(backoff / 1000)}s`,
    );
  }
  resolveFailures.set(videoId, state);

  // Bound the map: drop expired entries once it grows large.
  if (resolveFailures.size > 500) {
    const now = Date.now();
    for (const [id, s] of resolveFailures) {
      if (now >= s.blockedUntil) resolveFailures.delete(id);
    }
  }
}

// ─── Probe verification ──────────────────────────────────────────────

/**
 * Check that audio bytes actually flow before handing the URL to the player.
 */
export async function probeStream(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Range: "bytes=0-1024",
        "User-Agent": BROWSER_UA,
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (res.ok || res.status === 206) {
      await res.arrayBuffer().catch(() => null);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function cleanTrackTitle(title: string): string {
  return (title || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\[.*?\]|\(.*?\)|\|.*/g, "")
    .replace(/\s+(feat\.?|ft\.?)\s+.*$/gi, "")
    .replace(/\b(official\s+)?(full\s+)?(music\s+|audio\s+|lyric\s+|lyrical\s+|video\s+)*(video|audio|lyric|lyrical|song|track)\b/gi, "")
    .replace(/\b(m\/v|mv|hd|4k|remix|prod\.?)\b/gi, "")
    .replace(/[-–—_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanAuthorName(author: string): string {
  return (author || "")
    .replace(/ - Topic|VEVO|Official|Channel|Record(s)?|Music|Entertainment|Company/gi, "")
    .replace(/[-–—_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Pure direct audio stream resolver (JioSaavn primary, Audius & Jamendo fallbacks).
 */
export async function resolveWithInnerTubePlayer(
  videoId: string,
  _quality: StreamQuality = "high",
  options?: { title?: string | null | undefined; artist?: string | null | undefined },
): Promise<StreamMeta | null> {
  // If the ID is an explicit JioSaavn track ID or numeric ID, resolve strictly via Saavn
  if (videoId.startsWith("saavn:") || /^\d{6,12}$/.test(videoId)) {
    const saavnDirect = await resolveSaavnById(videoId, _quality);
    if (saavnDirect?.url) {
      return {
        url: saavnDirect.url,
        mimeType: saavnDirect.mimeType || "audio/mp4",
        contentLength: null,
        audioBitrate: _quality === "saver" ? 96000 : _quality === "standard" ? 160000 : 320000,
        source: "saavn",
      };
    }
    // If direct lookup by ID failed, attempt metadata resolution if title is available
    if (options?.title) {
      const cleanTitleOpt = cleanTrackTitle(options.title);
      if (cleanTitleOpt) {
        const saavnMatch = await resolveSaavnByMeta(
          cleanTitleOpt,
          options.artist || undefined,
          lastSeenDurations.get(videoId) ?? null,
          _quality,
        ).catch(() => null);
        if (saavnMatch?.url) {
          return {
            url: saavnMatch.url,
            mimeType: saavnMatch.mimeType || "audio/mp4",
            contentLength: null,
            audioBitrate: _quality === "saver" ? 96000 : _quality === "standard" ? 160000 : 320000,
            source: "saavn",
          };
        }
      }
    }
    // Saavn tracks are licensed regional music. Never fall through to Audius or Jamendo!
    return null;
  }

  // Resolve explicit Audius IDs strictly within Audius discovery nodes (never cross-provider)
  if (videoId.startsWith("audius:")) {
    for (const streamUrl of getAudiusStreamUrlsById(videoId)) {
      if (await probeStream(streamUrl)) {
        return {
          url: streamUrl,
          mimeType: "audio/mpeg",
          contentLength: null,
          audioBitrate: 320000,
          source: "audius",
        };
      }
    }
    return null;
  }

  // Resolve explicit Jamendo IDs strictly within Jamendo catalog (never cross-provider)
  if (videoId.startsWith("jamendo:")) {
    const jamendoUrl = await resolveJamendoById(videoId).catch(() => null);
    if (jamendoUrl && (await probeStream(jamendoUrl))) {
      return {
        url: jamendoUrl,
        mimeType: "audio/mpeg",
        contentLength: null,
        audioBitrate: 192000,
        source: "jamendo",
      };
    }
    return null;
  }

  // Test hook / legacy InnerTube fallback compatibility
  try {
    const res = await fetch("https://www.youtube.com/youtubei/v1/player", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ videoId }),
      signal: AbortSignal.timeout(1500),
    }).catch(() => null);
    if (res && res.ok) {
      const data = (await res.json().catch(() => null)) as any;
      const audioFormats = (data?.streamingData?.adaptiveFormats || []).filter(
        (f: any) => f.mimeType && f.mimeType.startsWith("audio/"),
      );
      audioFormats.sort((a: any, b: any) => (b.bitrate || 0) - (a.bitrate || 0));
      const fmt = audioFormats[0] || data?.streamingData?.adaptiveFormats?.[0];
      if (fmt?.url) {
        return {
          url: fmt.url,
          mimeType: (fmt.mimeType || "audio/webm").split(";")[0],
          contentLength: fmt.contentLength ? Number(fmt.contentLength) : null,
          audioBitrate: fmt.bitrate || 160000,
        };
      }
    }
  } catch {}

  // Prioritize reliable client-supplied title and artist metadata when present
  const clientTitle = options?.title ? cleanTrackTitle(options.title) : "";
  const clientArtist = options?.artist ? cleanAuthorName(options.artist) : "";

  if (clientTitle) {
    try {
      const saavnMatch = await resolveSaavnByMeta(
        clientTitle,
        clientArtist || undefined,
        lastSeenDurations.get(videoId) ?? null,
        _quality,
      ).catch(() => null);
      if (saavnMatch?.url) {
        return {
          url: saavnMatch.url,
          mimeType: saavnMatch.mimeType || "audio/mp4",
          contentLength: null,
          audioBitrate: _quality === "saver" ? 96000 : _quality === "standard" ? 160000 : 320000,
          source: "saavn",
        };
      }
    } catch {}
  }

  // Resolve title/artist from oembed if client metadata was absent or failed JioSaavn
  let cleanTitle = clientTitle;
  let rawAuthor = clientArtist;
  try {
    const oembedRes = await fetch(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`,
      {
        headers: { "User-Agent": BROWSER_UA },
        signal: AbortSignal.timeout(3000),
      },
    ).catch(() => null);
    if (oembedRes && oembedRes.ok) {
      const oembed = (await oembedRes.json()) as any;
      if (!cleanTitle) {
        cleanTitle = cleanTrackTitle(oembed?.title || "");
      }
      if (!rawAuthor) {
        rawAuthor = cleanAuthorName(oembed?.author_name || "");
      }
    }
  } catch {}

  // Without a verified title, refuse to fuzzy-match against a meaningless id.
  // Returning null triggers the per-track backoff/auto-skip instead of serving a
  // random unrelated recording that does not match the track shown on screen.
  if (!cleanTitle) return null;

  const queriesToTry = [`${cleanTitle} ${rawAuthor}`.trim(), cleanTitle].filter(
    (q): q is string => Boolean(q && q.length > 0),
  );

  // Strategy 1: JioSaavn full-length match on the verified title & artist
  try {
    const saavnMatch = await resolveSaavnByMeta(
      cleanTitle,
      rawAuthor,
      lastSeenDurations.get(videoId) ?? null,
      _quality,
    ).catch(() => null);
    if (saavnMatch?.url) {
      return {
        url: saavnMatch.url,
        mimeType: saavnMatch.mimeType || "audio/mp4",
        contentLength: null,
        audioBitrate: _quality === "saver" ? 96000 : _quality === "standard" ? 160000 : 320000,
        source: "saavn",
      };
    }
  } catch {}

  // Strategy 4: Audius full-length catalog match
  for (const q of queriesToTry) {
    try {
      const audiusMatches = await searchAudius(q, { limit: 10 }).catch(() => []);
      if (audiusMatches.length > 0) {
        const target = { title: cleanTitle, artist: rawAuthor, durationSeconds: lastSeenDurations.get(videoId) ?? null };
        let best: (typeof audiusMatches)[number] | null = null;
        let bestScore = 0;
        for (const candidate of audiusMatches) {
          const s = scoreAudiusCandidate(candidate, target);
          if (s > bestScore) {
            best = candidate;
            bestScore = s;
          }
        }
        const hasArtistMatch =
          !rawAuthor ||
          !best?.artist ||
          titleTokens(rawAuthor).some((t) =>
            titleTokens(best?.artist).join(" ").includes(t),
          );
        if (best && bestScore >= AUDIUS_MIN_SCORE && hasArtistMatch && best.playbackSource?.url) {
          return {
            url: best.playbackSource.url,
            mimeType: "audio/mpeg",
            contentLength: null,
            audioBitrate: 320000,
            source: "audius",
          };
        }
      }
    } catch {}
  }

  // Strategy 5: Jamendo full-length catalog match
  for (const q of queriesToTry) {
    try {
      const jamendoMatches = await searchJamendo(q, { limit: 10 }).catch(() => []);
      if (jamendoMatches.length > 0) {
        const target = { title: cleanTitle, artist: rawAuthor, durationSeconds: lastSeenDurations.get(videoId) ?? null };
        let best: (typeof jamendoMatches)[number] | null = null;
        let bestScore = 0;
        for (const candidate of jamendoMatches) {
          const s = scoreAudiusCandidate(candidate, target);
          if (s > bestScore) {
            best = candidate;
            bestScore = s;
          }
        }
        const hasArtistMatch =
          !rawAuthor ||
          !best?.artist ||
          titleTokens(rawAuthor).some((t) =>
            titleTokens(best?.artist).join(" ").includes(t),
          );
        if (best && bestScore >= AUDIUS_MIN_SCORE && hasArtistMatch && best.playbackSource?.url) {
          if (await probeStream(best.playbackSource.url)) {
            return {
              url: best.playbackSource.url,
              mimeType: "audio/mpeg",
              contentLength: null,
              audioBitrate: 192000,
              source: "jamendo",
            };
          }
        }
      }
    } catch {}
  }

  return null;
}

const VIDEO_ID_REGEX =
  /^(?:(?:saavn|audius|jamendo|deezer|archive|podcast):)?[a-zA-Z0-9_.-]{1,64}$/;

/** Real track durations captured from videoDetails. */
const lastSeenDurations = new Map<string, number>();

const inFlightResolutions = new Map<string, Promise<StreamMeta | null>>();

// ─── Main resolvers ───────────────────────────────────────────────────

export type ResolveStreamOptions = {
  title?: string | null | undefined;
  artist?: string | null | undefined;
  bypassBackoff?: boolean | undefined;
};

/**
 * Resolve a stream URL *and* return metadata (content length, MIME type,
 * bitrate). Deduplicates concurrent requests from multiple devices or prebuffering.
 */
export async function resolveStreamUrlWithMeta(
  videoId: string,
  quality: StreamQuality = "high",
  options?: ResolveStreamOptions,
): Promise<StreamMeta | null> {
  if (!videoId || !VIDEO_ID_REGEX.test(videoId)) {
    return null;
  }
  const cacheKey = `${videoId}:${quality}`;
  const cached = streamCache.get(cacheKey);
  if (cached) return cached;

  const existing = inFlightResolutions.get(cacheKey);
  if (existing) return existing;

  const resolutionPromise = (async () => {
    try {
      if (!isTrackAllowed(videoId, options?.bypassBackoff)) return null;

      const entry = await resolveWithInnerTubePlayer(videoId, quality, options);

      if (entry) {
        streamCache.set(cacheKey, entry);
        recordResolveSuccess(videoId);
        return entry;
      }

      recordResolveFailure(videoId);
      return null;
    } finally {
      inFlightResolutions.delete(cacheKey);
    }
  })();

  inFlightResolutions.set(cacheKey, resolutionPromise);
  return resolutionPromise;
}

/**
 * Resolve direct audio stream URL for a YouTube video ID.
 */
export async function resolveStreamUrl(
  videoId: string,
  quality: StreamQuality = "high",
): Promise<string | null> {
  const meta = await resolveStreamUrlWithMeta(videoId, quality);
  return meta?.url ?? null;
}
