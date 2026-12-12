import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { NavTab } from "@/components/music/layout/Sidebar";
import { contextEngine, thompsonSamplingPolicy, type SessionContext } from "@/lib/context-engine";
import { buildProxyDownloadUrl, fetchFullAudioBlob, isSaavnCdnUrl } from "@/lib/download-audio";
import { isPodcastTrack, parseDurationSeconds, type Track } from "@/lib/library";
import { listDownloads, removeDownload, saveDownload, type DownloadInfo } from "@/lib/offline";
import { getTrackSource } from "@/lib/rec-source";
import { safeStorage } from "@/lib/safe-storage";
import { consumeFirstActionRecommendationTip } from "@/lib/taste-nudge";
import { telemetry } from "@/lib/telemetry";

const PODCAST_POSITIONS_KEY = "melodymap.podcast_positions.v1";

/** Reads saved resume timestamp (seconds) for a podcast episode. */
export function getPodcastResumePosition(trackId: string): number {
  if (typeof window === "undefined" || !trackId) return 0;
  try {
    const raw = safeStorage.getItem(PODCAST_POSITIONS_KEY);
    if (!raw) return 0;
    const map = JSON.parse(raw) as Record<string, unknown>;
    return typeof map[trackId] === "number" ? map[trackId] : 0;
  } catch {
    return 0;
  }
}

/** Persists podcast resume position (>= 5s) across sessions. */
export function savePodcastResumePosition(trackId: string, pos: number): void {
  if (typeof window === "undefined" || !trackId || pos < 5) return;
  try {
    const raw = safeStorage.getItem(PODCAST_POSITIONS_KEY);
    const map = (raw ? JSON.parse(raw) : {}) as Record<string, number>;
    map[trackId] = Math.floor(pos);
    safeStorage.setItem(PODCAST_POSITIONS_KEY, JSON.stringify(map));
  } catch {}
}

export interface DownloadTasteBridge {
  getSessionContext: () => SessionContext;
  markTasteDirty: () => void;
  likesCount: number;
}

export interface UseOfflineDownloadsOptions {
  setTab: (tab: NavTab) => void;
  showToast: (msg: string, durationMs?: number) => void;
  bridgeRef: MutableRefObject<DownloadTasteBridge | null>;
}

interface SaveFileWritable {
  pipeFrom?: unknown;
}

interface PickerWindow {
  showSaveFilePicker?: (opts: {
    suggestedName: string;
    types: Array<{ description: string; accept: Record<string, string[]> }>;
  }) => Promise<{ createWritable: () => Promise<WritableStream<Uint8Array> & SaveFileWritable> }>;
}

async function saveLargeEpisodeToDisk(
  track: Track,
  setDownloadingIds: React.Dispatch<React.SetStateAction<Set<string>>>,
  showToast: (msg: string, durationMs?: number) => void,
): Promise<void> {
  const picker = typeof window !== "undefined" ? (window as unknown as PickerWindow).showSaveFilePicker : undefined;
  if (!picker) {
    showToast("Episodes over 20 minutes cannot be saved to browser storage", 3500);
    return;
  }

  try {
    setDownloadingIds((prev) => new Set([...prev, track.id]));
    showToast(`Saving "${track.title}" to disk...`, 3500);
    const handle = await picker({
      suggestedName: `${track.title.replace(/[/\\?%*:|"<>]/g, "_")}.m4a`,
      types: [{ description: "Audio File", accept: { "audio/mp4": [".m4a", ".mp4", ".aac"] } }],
    });
    const writable = await handle.createWritable();
    const res = await fetch(buildProxyDownloadUrl(track));
    if (!res.ok || !res.body) throw new Error("Download stream failed");
    await res.body.pipeTo(writable);
    showToast(`Saved "${track.title}" to disk`, 3500);
  } catch (err) {
    if ((err as { name?: string })?.name !== "AbortError") {
      showToast("Failed to save audio file to disk", 3500);
    }
  } finally {
    setDownloadingIds((prev) => {
      const next = new Set(prev);
      next.delete(track.id);
      return next;
    });
  }
}

function triggerDeviceFileSave(blob: Blob, track: Track): void {
  try {
    const safeTitle = (track.title || "Song").replace(/[/\\?%*:|"<>]/g, "_");
    const safeArtist = (track.artist || "MelodyMap").replace(/[/\\?%*:|"<>]/g, "_");
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = `${safeTitle} - ${safeArtist}.m4a`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
  } catch (err) {
    console.warn("[MelodyMap] Disk save failed, in-app offline saved successfully", err);
  }
}

/** Manages offline IndexedDB downloads, progress indicators, large-episode streaming, and delete confirmation. */
export function useOfflineDownloads({ setTab, showToast, bridgeRef }: UseOfflineDownloadsOptions) {
  const [downloadedIds, setDownloadedIds] = useState<Set<string>>(new Set());
  const [downloadedTracks, setDownloadedTracks] = useState<Track[]>([]);
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(new Set());
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [deleteConfirmTrack, setDeleteConfirmTrack] = useState<Track | null>(null);
  const [activeDownloadTrack, setActiveDownloadTrack] = useState<{ track: Track; isDone?: boolean } | null>(null);
  const hasSwitchedOfflineOnStartupRef = useRef(false);

  // Hydrate downloads on mount and switch offline users directly to Saved Downloads
  useEffect(() => {
    contextEngine.loadFromStorage();
    void listDownloads().then((items: DownloadInfo[]) => {
      const ids = new Set(items.map((t: DownloadInfo) => t.track.id));
      const tracks = items.map((t: DownloadInfo) => t.track);
      setDownloadedIds(ids);
      setDownloadedTracks(tracks);

      if (
        !hasSwitchedOfflineOnStartupRef.current &&
        typeof navigator !== "undefined" &&
        navigator.onLine === false
      ) {
        hasSwitchedOfflineOnStartupRef.current = true;
        if (tracks.length > 0) {
          setTab("downloads");
          showToast("Offline mode: showing your downloaded songs", 4000);
        } else {
          showToast("You are offline. Connect to internet to stream music.", 4000);
        }
      }
    });
  }, [setTab, showToast]);

  const handleDownload = useCallback(
    async (track: Track) => {
      const dur = parseDurationSeconds(track.duration);
      if (dur > 7200) {
        showToast("Files over 2 hours cannot be downloaded for offline use", 3500);
        return;
      }
      if (dur > 1200) {
        await saveLargeEpisodeToDisk(track, setDownloadingIds, showToast);
        return;
      }

      setDownloadingIds((prev) => new Set([...prev, track.id]));
      setDownloadProgress((prev) => ({ ...prev, [track.id]: 10 }));
      setActiveDownloadTrack({ track, isDone: false });

      try {
        const { blob, resolvedUrl } = await fetchFullAudioBlob(track, {
          onProgress: (pct) => {
            setDownloadProgress((prev) => ({ ...prev, [track.id]: pct }));
          },
        });

        const savedTrack: Track = isSaavnCdnUrl(resolvedUrl)
          ? { ...track, previewUrl: resolvedUrl }
          : track;

        let imgBlob: Blob | undefined;
        if (track.thumbnail && track.thumbnail.startsWith("http")) {
          try {
            const imgRes = await fetch(track.thumbnail);
            if (imgRes.ok) imgBlob = await imgRes.blob();
          } catch {}
        }

        await saveDownload(savedTrack, blob, imgBlob);
        setDownloadedIds((prev) => new Set([...prev, track.id]));
        setDownloadedTracks((prev) =>
          prev.some((t) => t.id === track.id) ? prev : [savedTrack, ...prev],
        );

        triggerDeviceFileSave(blob, track);

        setDownloadProgress((prev) => ({ ...prev, [track.id]: 100 }));
        setActiveDownloadTrack({ track, isDone: true });
        setTimeout(() => {
          setActiveDownloadTrack((curr) => (curr?.track.id === track.id ? null : curr));
        }, 3000);

        const bridge = bridgeRef.current;
        if (!isPodcastTrack(track) && bridge) {
          const ctx = bridge.getSessionContext();
          const event = telemetry.logEvent({
            trackId: track.id,
            artist: track.artist,
            title: track.title,
            eventType: "DOWNLOADED",
            positionSeconds: 0,
            durationSeconds: parseDurationSeconds(track.duration),
            fractionPlayed: 1.0,
            timestamp: Date.now(),
            context: {
              hourOfDay: ctx.hourOfDay,
              discoverySetting: ctx.discoveryPercent,
              source: getTrackSource(track.id),
            },
          });
          thompsonSamplingPolicy.recordFeedback(event, ctx);
          bridge.markTasteDirty();
        }

        const totalAffinityCount = (bridge?.likesCount ?? 0) + downloadedTracks.length + 1;
        const showRecTip = !isPodcastTrack(track) && consumeFirstActionRecommendationTip(totalAffinityCount);
        showToast(
          showRecTip
            ? `Downloaded "${track.title}" — favorites also boost future recommendations!`
            : `Downloaded "${track.title}" to storage & offline library`,
          3000,
        );
      } catch (err) {
        console.warn("[MelodyMap] handleDownload failed:", err);
        setActiveDownloadTrack(null);
        showToast(`Failed to download "${track.title || "song"}" — please check connection`, 3000);
      } finally {
        setDownloadingIds((prev) => {
          const next = new Set(prev);
          next.delete(track.id);
          return next;
        });
        setDownloadProgress((prev) => {
          const next = { ...prev };
          delete next[track.id];
          return next;
        });
      }
    },
    [bridgeRef, downloadedTracks.length, showToast],
  );

  const handleRemoveDownload = useCallback(
    async (track: Track) => {
      await removeDownload(track.id);
      setDownloadedIds((prev) => {
        const next = new Set(prev);
        next.delete(track.id);
        return next;
      });
      setDownloadedTracks((prev) => prev.filter((t) => t.id !== track.id));
      if (!isPodcastTrack(track)) {
        bridgeRef.current?.markTasteDirty();
      }
      showToast(`Removed offline copy of "${track.title}"`, 3000);
    },
    [bridgeRef, showToast],
  );

  return {
    downloadedIds,
    downloadedTracks,
    downloadingIds,
    downloadProgress,
    deleteConfirmTrack,
    setDeleteConfirmTrack,
    activeDownloadTrack,
    setActiveDownloadTrack,
    handleDownload,
    handleRemoveDownload,
  };
}
