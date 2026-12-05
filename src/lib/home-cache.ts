import type { Track } from "@/lib/library";
import { safeStorage } from "@/lib/safe-storage";

export interface HomeCacheData {
  recs: Track[];
  trendingList: Track[];
  oldSongsList?: Track[] | undefined;
  dailyMixTracks: Track[];
  freshVoicesTracks?: Track[] | undefined;
  mixTracks: Record<"discover" | "newrelease" | "explore", Track[]>;
  timestamp: number;
}

export const HOME_CACHE_KEY = "melodymap.home_cache.v2";

export function readHomeCache(): Partial<HomeCacheData> {
  if (typeof window === "undefined") return {};
  try {
    const raw = safeStorage.getItem(HOME_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function writeHomeCache(patch: Partial<HomeCacheData>): void {
  if (typeof window === "undefined") return;
  try {
    const current = readHomeCache();
    const updated = { ...current, ...patch, timestamp: Date.now() };
    safeStorage.setItem(HOME_CACHE_KEY, JSON.stringify(updated));
  } catch {
    // quota exceeded — ignore
  }
}

export function safeUUID(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}
