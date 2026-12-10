import type { Track } from "@/lib/library";
import { hasFullLengthDirectSource } from "@/lib/track-stream-policy";

const SAAVN_BITRATE_PATTERN = /_(?:12|48|64|96|128|160|320)\.mp4/i;
const MIN_COMPLETE_AUDIO_BYTES = 50 * 1024;

export function isSaavnCdnUrl(urlStr: string | null | undefined): boolean {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr, "https://localhost");
    const host = parsed.hostname.toLowerCase();
    return host === "saavncdn.com" || host.endsWith(".saavncdn.com");
  } catch {
    return false;
  }
}

/**
 * Builds ordered direct CDN download candidates for a full-length track,
 * upgrading any JioSaavn lower-bitrate suffix (_48/_96/_160.mp4) to _320.mp4
 * first with a _160.mp4 fallback before dropping down to the proxy.
 */
export function buildDirectDownloadCandidates(track: {
  id: string;
  previewUrl?: string | undefined;
}): string[] {
  if (!track.previewUrl || !hasFullLengthDirectSource(track.id)) {
    return [];
  }
  const direct = track.previewUrl.trim();
  if (!direct) return [];

  if (isSaavnCdnUrl(direct) && SAAVN_BITRATE_PATTERN.test(direct)) {
    const url320 = direct.replace(SAAVN_BITRATE_PATTERN, "_320.mp4");
    const url160 = direct.replace(SAAVN_BITRATE_PATTERN, "_160.mp4");
    return Array.from(new Set([url320, url160]));
  }

  return [direct];
}

/**
 * Builds the /api/stream proxy URL locked to `quality=high` (320 kbps) with
 * title/artist metadata so non-Saavn or fallback tracks also resolve cleanly.
 */
export function buildProxyDownloadUrl(track: {
  id: string;
  title?: string | undefined;
  artist?: string | undefined;
}): string {
  const params = new URLSearchParams({ quality: "high" });
  if (track.title?.trim()) params.set("title", track.title.trim());
  if (track.artist?.trim()) params.set("artist", track.artist.trim());
  return `/api/stream/${encodeURIComponent(track.id)}?${params.toString()}`;
}

export function parseContentRange(header: string | null | undefined): {
  start: number;
  end: number;
  total: number;
} | null {
  if (!header) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === "*" ? NaN : Number(match[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(total)) {
    return null;
  }
  return { start, end, total };
}

function isAudioLikeResponse(res: Response): boolean {
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (!ct) return true;
  if (ct.includes("text/html") || ct.includes("application/json") || ct.includes("text/plain")) {
    return false;
  }
  return true;
}

async function readResponseBytes(
  res: Response,
  receivedSoFar: number,
  knownTotal: number,
  onProgress?: (percent: number) => void,
): Promise<{ chunks: Uint8Array[]; byteLength: number }> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    const combined = receivedSoFar + buf.byteLength;
    if (knownTotal > 0 && onProgress) {
      onProgress(Math.min(99, Math.round((combined / knownTotal) * 100)));
    }
    return { chunks: [buf], byteLength: buf.byteLength };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      byteLength += value.byteLength;
      if (onProgress) {
        const combined = receivedSoFar + byteLength;
        const pct =
          knownTotal > 0
            ? Math.min(99, Math.round((combined / knownTotal) * 100))
            : Math.min(95, 10 + Math.round((combined / (8 * 1024 * 1024)) * 85));
        onProgress(pct);
      }
    }
  }

  return { chunks, byteLength };
}

/**
 * Downloads the complete highest-available audio stream for `track` (always
 * targeting 320 kbps Master Quality regardless of Data Saver streaming mode, and
 * reassembling multi-chunk HTTP 206 proxy responses when files exceed 12 MB).
 */
export async function fetchFullAudioBlob(
  track: Pick<Track, "id" | "title" | "artist" | "previewUrl">,
  options?: {
    signal?: AbortSignal | undefined;
    onProgress?: ((percent: number) => void) | undefined;
  },
): Promise<{ blob: Blob; resolvedUrl: string }> {
  const candidates = [
    ...buildDirectDownloadCandidates(track),
    buildProxyDownloadUrl(track),
  ];

  let lastError: unknown = null;

  for (const url of candidates) {
    try {
      const fetchInit: RequestInit = options?.signal ? { signal: options.signal } : {};
      const firstRes = await fetch(url, fetchInit);
      if ((!firstRes.ok && firstRes.status !== 206) || !isAudioLikeResponse(firstRes)) {
        continue;
      }

      const contentType = firstRes.headers.get("content-type") || "audio/mp4";
      const rangeInfo = parseContentRange(firstRes.headers.get("content-range"));
      const contentLength = Number(firstRes.headers.get("content-length")) || 0;
      const totalBytes = rangeInfo ? rangeInfo.total : contentLength;

      const allChunks: Uint8Array[] = [];
      let totalReceived = 0;

      const firstPart = await readResponseBytes(
        firstRes,
        0,
        totalBytes,
        options?.onProgress,
      );
      allChunks.push(...firstPart.chunks);
      totalReceived += firstPart.byteLength;

      // If the proxy returned a bounded 206 chunk (e.g. >12 MB 320kbps track),
      // fetch the remaining byte ranges cleanly so the saved file is complete.
      let nextOffset = rangeInfo ? rangeInfo.end + 1 : totalReceived;
      while (rangeInfo && totalBytes > 0 && nextOffset < totalBytes) {
        const rangeInit: RequestInit = options?.signal
          ? { headers: { Range: `bytes=${nextOffset}-` }, signal: options.signal }
          : { headers: { Range: `bytes=${nextOffset}-` } };
        const nextRes = await fetch(url, rangeInit);
        if ((!nextRes.ok && nextRes.status !== 206) || !isAudioLikeResponse(nextRes)) {
          break;
        }
        const part = await readResponseBytes(
          nextRes,
          totalReceived,
          totalBytes,
          options?.onProgress,
        );
        if (part.byteLength === 0) break;
        allChunks.push(...part.chunks);
        totalReceived += part.byteLength;
        const nextRange = parseContentRange(nextRes.headers.get("content-range"));
        nextOffset = nextRange ? nextRange.end + 1 : totalReceived;
      }

      if (totalReceived < MIN_COMPLETE_AUDIO_BYTES) {
        continue;
      }

      const merged = new Uint8Array(totalReceived);
      let cursor = 0;
      for (const chunk of allChunks) {
        merged.set(chunk, cursor);
        cursor += chunk.byteLength;
      }

      return {
        blob: new Blob([merged], { type: contentType }),
        resolvedUrl: url,
      };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw err;
      }
      lastError = err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Download failed");
}
