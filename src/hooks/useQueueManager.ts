import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { useServerFn } from "@tanstack/react-start";
import type { MoodItem } from "@/components/music/ui/MoodCardsSection";
import { extractTasteArtists, interleaveTasteTracks } from "@/lib/autodj-taste-mix";
import { sortByScoreWithMovieTieBreaker } from "@/lib/bandit-policy";
import { enforceAutoDjRuleOfThree } from "@/lib/collaboration-discovery";
import { contextEngine, thompsonSamplingPolicy, type SessionContext } from "@/lib/context-engine";
import { recordSeenTrackIdentities } from "@/lib/explore-history";
import { isFuzzySameSong, sameSong } from "@/lib/feed-freshness";
import { safeUUID } from "@/lib/home-cache";
import {
  isLanguageConsistent,
  isOriginalSong,
  settingsToBrief,
  skippedLabels,
  sequenceBrief,
  topArtists,
  recentTasteArtists,
  trackLabel,
  type Track,
  type useLibrary,
} from "@/lib/library";
import type { getSongRadio, recommendTracks } from "@/lib/music.functions";
import { getRecFlag } from "@/lib/rec-flags";
import { computeBatchLanguageStd, recordLanguageFeatureStd } from "@/lib/rec-metrics";
import { tagTrackSource } from "@/lib/rec-source";
import { safeStorage } from "@/lib/safe-storage";
import {
  dedupeTracks,
  diversifyTrackList,
  extractPrimaryArtist,
  extractTrackMovieOrAlbum,
  trackExistsIn,
  type TrackLike,
} from "@/lib/track-dedup";

type LibraryState = ReturnType<typeof useLibrary>;

export type QueueFeedBridge = {
  getOtherSectionTracks: (
    ownSection: "dailyMix" | "madeForYou" | "freshVoices" | "trending" | "newReleases" | "oldSongs" | "queue",
  ) => Track[];
  getSessionContext: () => SessionContext;
  applyFeedFilters: (pool: Track[]) => Track[];
  markFeedDisplayed: (tracks: readonly Track[]) => void;
  previouslyDisplayedIdsRef: MutableRefObject<Set<string>>;
  displayedTracksRef: MutableRefObject<Track[]>;
  activeMood: string | null;
  selectedMood: MoodItem | null;
};

export interface UseQueueManagerOptions {
  runRecommend: ReturnType<typeof useServerFn<typeof recommendTracks>>;
  runSongRadio: ReturnType<typeof useServerFn<typeof getSongRadio>>;
  stats: LibraryState["stats"];
  likes: Track[];
  downloadedTracks: Track[];
  dislikes: Track[];
  history: Track[];
  settings: LibraryState["settings"];
  dislikedIdsRef: MutableRefObject<Set<string>>;
  isDeviceOffline: () => boolean;
  showToast: (msg: string, durationMs?: number) => void;
  setMessage: (msg: string | null) => void;
  feedBridgeRef: MutableRefObject<QueueFeedBridge>;
}

/**
 * Manages active playback queue, index, shuffle/repeat modes, AutoDJ queue
 * extension, reordering, and manual queue refresh without duplicating UI concerns.
 */
export function useQueueManager({
  runRecommend,
  runSongRadio,
  stats,
  likes,
  downloadedTracks,
  dislikes,
  history,
  settings,
  dislikedIdsRef,
  isDeviceOffline,
  showToast,
  setMessage,
  feedBridgeRef,
}: UseQueueManagerOptions) {
  const [queue, setQueue] = useState<Track[]>([]);
  const [index, setIndex] = useState(0);
  const [continuous, setContinuous] = useState(true);
  const [extending, setExtending] = useState(false);
  const [resumed, setResumed] = useState(false);
  const [queueDirty, setQueueDirty] = useState(false);
  const [refreshingQueue, setRefreshingQueue] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<"off" | "all" | "one">("off");

  const current = queue[index];
  const currentRef = useRef<Track | undefined>(undefined);
  currentRef.current = current;
  const previousTrackRef = useRef<Track | null>(null);
  const queueRef = useRef<Track[]>([]);
  queueRef.current = queue;
  const indexRef = useRef(index);
  indexRef.current = index;
  const continuousRef = useRef(continuous);
  continuousRef.current = continuous;
  const repeatModeRef = useRef(repeatMode);
  repeatModeRef.current = repeatMode;
  const unshuffledQueueRef = useRef<Track[]>([]);
  const radioContinuationRef = useRef<string | undefined>(undefined);
  const autoDjPageRef = useRef<number>(1);
  const isExtendingRef = useRef<boolean>(false);
  const extendQueueRef = useRef<
    ((options?: { discardedTracks?: Track[]; isManualRefresh?: boolean }) => Promise<Track[]>) | null
  >(null);

  useEffect(() => {
    try {
      safeStorage.setItem("melodymap.continuous.v1", String(continuous));
    } catch {
      /* quota exceeded — ignore */
    }
  }, [continuous]);

  const toggleShuffle = useCallback(() => {
    setShuffle((prev) => {
      const nextShuffle = !prev;
      const currentTrack = currentRef.current;
      if (nextShuffle) {
        unshuffledQueueRef.current = [...queueRef.current];
        const others = queueRef.current.filter((t) => !currentTrack || t.id !== currentTrack.id);
        if (others.length > 0) {
          const shuffledOthers = [...others];
          for (let i = shuffledOthers.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffledOthers[i], shuffledOthers[j]] = [shuffledOthers[j]!, shuffledOthers[i]!];
          }
          const newQueue = currentTrack ? [currentTrack, ...shuffledOthers] : shuffledOthers;
          setQueue(newQueue);
          setIndex(0);
        }
      } else if (unshuffledQueueRef.current.length > 0) {
        const restored = unshuffledQueueRef.current;
        setQueue(restored);
        const restoredIdx = currentTrack ? restored.findIndex((t) => t.id === currentTrack.id) : 0;
        setIndex(restoredIdx !== -1 ? restoredIdx : 0);
      }
      return nextShuffle;
    });
  }, []);

  const toggleRepeat = useCallback(() => {
    setRepeatMode((prev) => {
      if (prev === "off") return "all";
      if (prev === "all") return "one";
      return "off";
    });
  }, []);

  /** Find the next playable track index in queue, skipping any disliked tracks. */
  const findNextValidTrackIndex = useCallback(
    (q: Track[], currentIndex: number, continuousMode: boolean): number => {
      if (q.length === 0) return -1;
      for (let idx = currentIndex + 1; idx < q.length; idx++) {
        const candidate = q[idx];
        if (candidate && !dislikedIdsRef.current.has(candidate.id)) {
          return idx;
        }
      }
      if (continuousMode) {
        for (let idx = 0; idx <= currentIndex && idx < q.length; idx++) {
          const candidate = q[idx];
          if (candidate && !dislikedIdsRef.current.has(candidate.id)) {
            return idx;
          }
        }
      }
      return -1;
    },
    [dislikedIdsRef],
  );

  const handleReorderQueue = useCallback((from: number, to: number) => {
    if (from === to) return;
    setQueue((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      if (!moved) return prev;
      next.splice(to, 0, moved);
      return next;
    });
    setIndex((prevIndex) => {
      if (prevIndex === from) return to;
      if (from < prevIndex && to >= prevIndex) return prevIndex - 1;
      if (from > prevIndex && to <= prevIndex) return prevIndex + 1;
      return prevIndex;
    });
  }, []);

  const enqueue = useCallback(
    (tracks: Track[], source?: string) => {
      if (source) {
        tagTrackSource(tracks, source);
      }
      setQueue((prev) => {
        const batch = dedupeTracks(tracks);
        const newTracks = batch.filter((t) => !trackExistsIn(prev, t as TrackLike));
        if (newTracks.length === 0 && tracks.length > 0) {
          setMessage("Already in queue");
          setTimeout(() => setMessage(null), 2000);
          return prev;
        }
        if (newTracks.length < tracks.length) {
          setMessage(`Added ${newTracks.length} track${newTracks.length === 1 ? "" : "s"} to queue`);
          setTimeout(() => setMessage(null), 2000);
        }
        return [...prev, ...newTracks];
      });
    },
    [setMessage],
  );

  const extendQueue = useCallback(
    async (options?: { discardedTracks?: Track[]; isManualRefresh?: boolean }): Promise<Track[]> => {
      if (isExtendingRef.current || isDeviceOffline()) return [];
      isExtendingRef.current = true;
      setExtending(true);
      const {
        getOtherSectionTracks,
        getSessionContext,
        applyFeedFilters,
        markFeedDisplayed,
        previouslyDisplayedIdsRef,
        displayedTracksRef,
        activeMood,
        selectedMood,
      } = feedBridgeRef.current;

      try {
        const currentTrack = currentRef.current;
        const currentQueue = queueRef.current;
        const startingTrackId = currentTrack?.id;
        const discardedTracks = options?.discardedTracks ?? [];
        const isManualRefresh = Boolean(options?.isManualRefresh);
        let candidateTracks: Track[] = [];

        const seedTracks: Track[] = [];
        if (currentTrack?.id) seedTracks.push(currentTrack);
        for (const t of [...currentQueue].reverse()) {
          if (t.id && !seedTracks.some((s) => s.id === t.id)) {
            seedTracks.push(t);
          }
          if (seedTracks.length >= 3) break;
        }

        const curPage = autoDjPageRef.current;
        const affinity = contextEngine.getAffinityWeights(stats, {
          likes,
          downloads: downloadedTracks,
          dislikes,
        });
        const sessionPenalizedSet = new Set(
          contextEngine.getSessionPenalizedArtists().map((a) => a.toLowerCase().trim()),
        );
        const penalizedArtistSet = new Set([
          ...affinity.penalizedArtists.map((a) => a.toLowerCase().trim()),
          ...sessionPenalizedSet,
        ]);

        const otherSectionTracks = getOtherSectionTracks("queue");
        const excludedQueueContext = [...otherSectionTracks, ...discardedTracks];

        const isCandidateAcceptable = (t: TrackLike, existing: TrackLike[] = []) => {
          if (!t?.id) return false;
          if (trackExistsIn(currentQueue, t)) return false;
          if (trackExistsIn(existing, t)) return false;
          if (trackExistsIn(history, t)) return false;
          if (trackExistsIn(discardedTracks, t)) return false;
          if (!isOriginalSong(t)) return false;
          if (dislikedIdsRef.current.has(t.id)) return false;
          if (previouslyDisplayedIdsRef.current.has(t.id)) return false;
          if (displayedTracksRef.current.some((d) => sameSong(d, t as Track))) return false;
          if (excludedQueueContext.some((o) => o.id === t.id || isFuzzySameSong(o, t))) return false;
          const art = (t.artist || "").toLowerCase().trim();
          if (penalizedArtistSet.has(art)) return false;
          if (settings.languages && settings.languages.length > 0) {
            if (!isLanguageConsistent(t as Track, settings.languages)) return false;
          }
          return true;
        };

        let queueSource = "autodj-radio";
        const singlePassRanking = getRecFlag("singlePassRanking");
        const recentSeeds = recentTasteArtists(likes, downloadedTracks, 8);
        const queueIsNewUser = likes.length === 0 && history.length === 0 && downloadedTracks.length === 0;
        const homeSessionContext = getSessionContext();
        const topComposerNames = homeSessionContext.tasteProfile?.topComposers?.map((c) => c.name) ?? [];
        const topSoundtrackNames = homeSessionContext.tasteProfile?.topSoundtracks?.map((s) => s.name) ?? [];
        const excludeLabelsForQueue = Array.from(
          new Set(
            [
              ...discardedTracks.map(trackLabel),
              ...otherSectionTracks.map(trackLabel),
              ...currentQueue.map(trackLabel),
            ].filter(Boolean),
          ),
        ).slice(0, 150);
        const excludeIdsForQueue = Array.from(
          new Set(
            [
              ...discardedTracks.map((t) => t.id),
              ...otherSectionTracks.map((t) => t.id),
              ...currentQueue.map((t) => t.id),
            ].filter(Boolean),
          ),
        ).slice(0, 200);

        const fetchTasteQueueRecs = async () => {
          queueSource = "autodj-recommend";
          const nonce = `${Date.now()}-${safeUUID()}`;
          const clientHour = new Date().getHours();
          const res = await runRecommend({
            data: {
              isNewUser: queueIsNewUser,
              liked: likes.slice(0, 20).map(trackLabel),
              downloaded: downloadedTracks.slice(0, 15).map(trackLabel),
              recent: history.slice(0, 20).map(trackLabel),
              disliked: dislikes.slice(0, 20).map(trackLabel),
              sequence: sequenceBrief(history, stats),
              skipped: skippedLabels(stats),
              count: 24,
              page: (curPage % 5) + 1,
              languages: settings.languages,
              primaryLanguage:
                settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
              languageWeights: settings.languageWeights,
              languageQuotas: getRecFlag("languageQuotas"),
              brief: settingsToBrief(settings),
              artists: topArtists(stats, likes, 12, downloadedTracks),
              recentSeedArtists: recentSeeds,
              downloadedArtists: downloadedTracks.map((d) => d.artist).filter(Boolean),
              refreshNonce: nonce,
              discovery: settings.discovery ?? 50,
              affinityArtists: affinity.affinityArtists,
              penalizedArtists: affinity.penalizedArtists,
              clientHour,
              mood: activeMood || selectedMood?.key || undefined,
              exclude: excludeLabelsForQueue.length > 0 ? excludeLabelsForQueue : undefined,
              recentSeenIds: excludeIdsForQueue.length > 0 ? excludeIdsForQueue : undefined,
              topComposers: topComposerNames,
              topSoundtracks: topSoundtrackNames,
            },
          });
          if (res.tracks && res.tracks.length > 0) {
            const fresh = applyFeedFilters(res.tracks as Track[]);
            if (fresh.length > 0) {
              recordLanguageFeatureStd(computeBatchLanguageStd(fresh, getSessionContext(), thompsonSamplingPolicy));
            }
            const ranked = thompsonSamplingPolicy.rankCandidates(fresh, getSessionContext());
            candidateTracks.push(...ranked.filter((t) => isCandidateAcceptable(t as TrackLike, candidateTracks)));
          }
        };

        if (isManualRefresh) {
          try {
            await fetchTasteQueueRecs();
          } catch {}
        }

        if (candidateTracks.length < 10) {
          for (const seed of seedTracks) {
            if (!seed.id) continue;
            for (const pageOffset of [curPage, curPage + 1]) {
              try {
                const radioRes = await runSongRadio({
                  data: {
                    videoId: seed.id,
                    title: seed.title,
                    artist: seed.artist,
                    album: seed.album,
                    languages: settings.languages,
                    primaryLanguage:
                      settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                    languageWeights: settings.languageWeights,
                    languageQuotas: getRecFlag("languageQuotas"),
                    limit: 15,
                    page: pageOffset,
                    continuation: isManualRefresh ? undefined : radioContinuationRef.current,
                  },
                });
                if (radioRes.continuation) {
                  radioContinuationRef.current = radioRes.continuation;
                }
                if (radioRes.tracks && radioRes.tracks.length > 0) {
                  const fresh = applyFeedFilters(radioRes.tracks as Track[]);
                  if (!singlePassRanking && fresh.length > 0) {
                    recordLanguageFeatureStd(
                      computeBatchLanguageStd(fresh, getSessionContext(), thompsonSamplingPolicy),
                    );
                  }
                  const candidatesForPage = singlePassRanking
                    ? fresh.filter((t) => isCandidateAcceptable(t as TrackLike, candidateTracks))
                    : thompsonSamplingPolicy
                        .rankCandidates(fresh, getSessionContext())
                        .filter((t) => isCandidateAcceptable(t as TrackLike, candidateTracks));
                  candidateTracks.push(...candidatesForPage);
                  if (candidateTracks.length >= 12) break;
                }
              } catch {
                // fall through to next seed or AI recommendation
              }
            }
            if (candidateTracks.length >= 12) break;
          }
        }

        if (singlePassRanking && candidateTracks.length > 0) {
          recordLanguageFeatureStd(computeBatchLanguageStd(candidateTracks, getSessionContext(), thompsonSamplingPolicy));
          candidateTracks = thompsonSamplingPolicy.rankCandidates(candidateTracks, getSessionContext());
        }

        if (currentRef.current?.id !== startingTrackId) {
          return [];
        }

        if (candidateTracks.length === 0) {
          await fetchTasteQueueRecs();
        }

        if (currentRef.current?.id !== startingTrackId) {
          return [];
        }

        if (candidateTracks.length === 0 && seedTracks[0]?.artist) {
          queueSource = "autodj-discography";
          try {
            const deepRadioRes = await runSongRadio({
              data: {
                artist: seedTracks[0].artist,
                languages: settings.languages,
                primaryLanguage:
                  settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                languageWeights: settings.languageWeights,
                languageQuotas: getRecFlag("languageQuotas"),
                limit: 15,
                page: (curPage % 5) + 2,
              },
            });
            if (deepRadioRes.tracks && deepRadioRes.tracks.length > 0) {
              const fresh = applyFeedFilters(deepRadioRes.tracks as Track[]);
              if (fresh.length > 0) {
                recordLanguageFeatureStd(computeBatchLanguageStd(fresh, getSessionContext(), thompsonSamplingPolicy));
              }
              const ranked = thompsonSamplingPolicy.rankCandidates(fresh, getSessionContext());
              candidateTracks = ranked.filter((t) => isCandidateAcceptable(t as TrackLike));
            }
          } catch {
            // No fresh tracks available
          }
        }

        if (candidateTracks.length > 0) {
          autoDjPageRef.current = (curPage % 5) + 1;

          const tasteTrackIds = new Set<string>();
          if (getRecFlag("tasteArtistMix")) {
            const tasteArtists = extractTasteArtists(downloadedTracks, likes, affinity.affinityArtists);
            if (tasteArtists.length > 0) {
              const tasteArtistIndex = (autoDjPageRef.current - 1) % tasteArtists.length;
              const targetArtist = tasteArtists[tasteArtistIndex];
              if (targetArtist) {
                try {
                  const tasteRes = await runSongRadio({
                    data: {
                      artist: targetArtist,
                      languages: settings.languages,
                      primaryLanguage:
                        settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                      languageWeights: settings.languageWeights,
                      languageQuotas: getRecFlag("languageQuotas"),
                      limit: 15,
                      page: (curPage % 5) + 1,
                    },
                  });
                  if (tasteRes.tracks && tasteRes.tracks.length > 0) {
                    const freshTaste = applyFeedFilters(tasteRes.tracks as Track[]);
                    const acceptableTaste = freshTaste.filter((t) =>
                      isCandidateAcceptable(t as TrackLike, candidateTracks),
                    );
                    if (acceptableTaste.length > 0) {
                      for (const t of acceptableTaste) {
                        tasteTrackIds.add(t.id);
                      }
                      const combinedPool = [...candidateTracks, ...acceptableTaste];
                      const scoredCombined = thompsonSamplingPolicy.rankCandidatesWithScores(
                        combinedPool,
                        getSessionContext(),
                      );
                      const scoreMap = new Map<string, number>();
                      for (const sc of scoredCombined) {
                        scoreMap.set(sc.track.id, sc.score);
                      }
                      candidateTracks.sort((a, b) => (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0));
                      acceptableTaste.sort((a, b) => (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0));

                      candidateTracks = interleaveTasteTracks(
                        candidateTracks,
                        acceptableTaste,
                        settings.discovery ?? 50,
                        15,
                      );
                    }
                  }
                } catch {
                  // Silently fall back
                }
              }
            }
          }

          let deduped = dedupeTracks(candidateTracks);
          if (getRecFlag("movieTieBreaker")) {
            const scored = thompsonSamplingPolicy.rankCandidatesWithScores(deduped, getSessionContext());
            deduped = sortByScoreWithMovieTieBreaker(scored, (t) => Boolean(extractTrackMovieOrAlbum(t)));
          } else {
            deduped.sort((a, b) => {
              const aMovie = Boolean(extractTrackMovieOrAlbum(a));
              const bMovie = Boolean(extractTrackMovieOrAlbum(b));
              if (aMovie && !bMovie) return -1;
              if (!aMovie && bMovie) return 1;
              return 0;
            });
          }
          const diversifiedBatch = diversifyTrackList(deduped, {
            maxPerArtist: 2,
            maxPerAlbum: 1,
            minArtistSpacing: 2,
            minAlbumSpacing: 3,
          });

          const familiarArtistsSet = new Set(
            [
              ...likes.map((l) => (l.artist || "").toLowerCase().trim()),
              ...downloadedTracks.map((d) => (d.artist || "").toLowerCase().trim()),
            ].filter(Boolean),
          );

          const batchPool = enforceAutoDjRuleOfThree(
            diversifiedBatch,
            [...(currentTrack ? [currentTrack] : []), ...currentQueue.slice(-6)],
            familiarArtistsSet,
          );

          if (currentTrack && batchPool.length > 1) {
            const currArtist = extractPrimaryArtist(currentTrack.artist);
            const currMovie = extractTrackMovieOrAlbum(currentTrack);
            const firstNext = batchPool[0];
            const firstArtist = firstNext ? extractPrimaryArtist(firstNext.artist) : "";
            const firstMovie = firstNext ? extractTrackMovieOrAlbum(firstNext) : "";

            if ((currArtist && firstArtist === currArtist) || (currMovie && firstMovie === currMovie)) {
              const alternateIndex = batchPool.findIndex((t) => {
                const a = extractPrimaryArtist(t.artist);
                const m = extractTrackMovieOrAlbum(t);
                return (!currArtist || a !== currArtist) && (!currMovie || m !== currMovie);
              });
              if (alternateIndex > 0) {
                const [alt] = batchPool.splice(alternateIndex, 1);
                if (alt) {
                  batchPool.unshift(alt);
                }
              }
            }
          }

          const finalBatch = batchPool.slice(0, 15);
          for (const t of finalBatch) {
            tagTrackSource([t], tasteTrackIds.has(t.id) ? "autodj-taste" : queueSource);
          }
          markFeedDisplayed(finalBatch);
          setQueue((prev) => {
            const MAX_HISTORY_IN_QUEUE = 30;
            const curIdx = indexRef.current;
            const trimCount = curIdx > MAX_HISTORY_IN_QUEUE ? curIdx - MAX_HISTORY_IN_QUEUE : 0;
            if (trimCount > 0) {
              const nextIdx = curIdx - trimCount;
              indexRef.current = nextIdx;
              setIndex(nextIdx);
              return [...prev.slice(trimCount), ...finalBatch];
            }
            return [...prev, ...finalBatch];
          });
          return finalBatch;
        }
        return [];
      } finally {
        isExtendingRef.current = false;
        setExtending(false);
      }
    },
    [
      runRecommend,
      runSongRadio,
      stats,
      likes,
      downloadedTracks,
      dislikes,
      history,
      settings,
      dislikedIdsRef,
      isDeviceOffline,
      feedBridgeRef,
    ],
  );
  extendQueueRef.current = extendQueue;

  /**
   * Manually refreshes the upcoming queue (`index + 1` onward) without interrupting
   * the currently playing track, pulling updated recommendations from latest likes/downloads.
   */
  const handleRefreshQueue = useCallback(async () => {
    if (refreshingQueue || isExtendingRef.current || isDeviceOffline()) return;
    const prevQueue = queueRef.current;
    const curIdx = indexRef.current;
    if (prevQueue.length === 0) return;

    const keptQueue = prevQueue.slice(0, Math.min(prevQueue.length, curIdx + 1));
    const discardedUpcoming = prevQueue.slice(curIdx + 1);
    if (discardedUpcoming.length > 0) {
      feedBridgeRef.current.markFeedDisplayed(discardedUpcoming);
      recordSeenTrackIdentities(discardedUpcoming);
    }

    setRefreshingQueue(true);
    queueRef.current = keptQueue;
    setQueue(keptQueue);
    radioContinuationRef.current = undefined;
    autoDjPageRef.current = (autoDjPageRef.current % 5) + 1;

    try {
      const added = await extendQueue({
        discardedTracks: discardedUpcoming,
        isManualRefresh: true,
      });
      if (added.length > 0) {
        setQueueDirty(false);
        showToast("Updated upcoming queue with fresh picks", 2500);
      } else if (discardedUpcoming.length > 0) {
        queueRef.current = prevQueue;
        setQueue(prevQueue);
        showToast("Couldn't fetch fresh queue right now", 2500);
      }
    } finally {
      setRefreshingQueue(false);
    }
  }, [refreshingQueue, extendQueue, isDeviceOffline, showToast, feedBridgeRef]);

  return {
    queue,
    setQueue,
    queueRef,
    index,
    setIndex,
    indexRef,
    current,
    currentRef,
    previousTrackRef,
    continuous,
    setContinuous,
    continuousRef,
    extending,
    resumed,
    setResumed,
    queueDirty,
    setQueueDirty,
    refreshingQueue,
    shuffle,
    repeatMode,
    repeatModeRef,
    toggleShuffle,
    toggleRepeat,
    findNextValidTrackIndex,
    handleReorderQueue,
    enqueue,
    extendQueue,
    extendQueueRef,
    autoDjPageRef,
    isExtendingRef,
    radioContinuationRef,
    handleRefreshQueue,
  };
}
