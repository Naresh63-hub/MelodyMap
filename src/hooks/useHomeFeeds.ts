import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type { useServerFn } from "@tanstack/react-start";
import type { MixId } from "@/components/music/MixesPanel";
import type { MoodItem } from "@/components/music/ui/MoodCardsSection";
import { contextEngine, applyDiscoveryDistribution, thompsonSamplingPolicy, type SessionContext } from "@/lib/context-engine";
import { filterFreshVoicesTracks } from "@/lib/collaboration-discovery";
import { getRecentlySeenIdentities, recordSeenTrackIdentities } from "@/lib/explore-history";
import {
  buildRefreshExclusionLists,
  excludeSectionDuplicates,
  filterFeedCandidates,
  hasPlayableDuration,
  isFuzzySameSong,
  partitionAndRankRefreshedMix,
  sameSong,
} from "@/lib/feed-freshness";
import { readHomeCache, safeUUID, writeHomeCache } from "@/lib/home-cache";
import {
  isLanguageConsistent,
  isOldEraTrack,
  isOriginalSong,
  readPlayback,
  recentTasteArtists,
  sequenceBrief,
  settingsToBrief,
  skippedLabels,
  topArtists,
  trackLabel,
  type Playlist,
  type Track,
  type useLibrary,
} from "@/lib/library";
import {
  countQuickFilterMatches,
  filterTracksByQuickFilters,
  findQuickFilter,
  QUICK_FILTERS,
  quickFilterRadioQueries,
  toggleQuickFilter,
} from "@/lib/mood-genre-filters";
import type {
  buildMix,
  freshVoices,
  getDailyMix,
  getOldSongsTracks,
  getRealTrendingTracks,
  getSongRadio,
  moodPicks,
  newSongs,
  recommendTracks,
} from "@/lib/music.functions";
import { buildOfflineMix } from "@/lib/offline-mix";
import { getRecFlag } from "@/lib/rec-flags";
import { explainPick } from "@/lib/rec-reasons";
import { tagTrackSource } from "@/lib/rec-source";
import { buildUserTasteProfile } from "@/lib/taste-profile";
import {
  cleanTrackDisplayMetadata,
  dedupeTracks,
  diversifyTrackList,
  extractTrackMovieOrAlbum,
  type TrackLike,
} from "@/lib/track-dedup";

type LibraryState = ReturnType<typeof useLibrary>;

export interface UseHomeFeedsOptions {
  runRecommend: ReturnType<typeof useServerFn<typeof recommendTracks>>;
  runTrending: ReturnType<typeof useServerFn<typeof getRealTrendingTracks>>;
  runMoodPicks: ReturnType<typeof useServerFn<typeof moodPicks>>;
  runOldSongs: ReturnType<typeof useServerFn<typeof getOldSongsTracks>>;
  runMix: ReturnType<typeof useServerFn<typeof buildMix>>;
  runDailyMix: ReturnType<typeof useServerFn<typeof getDailyMix>>;
  runNewSongs: ReturnType<typeof useServerFn<typeof newSongs>>;
  runFreshVoices: ReturnType<typeof useServerFn<typeof freshVoices>>;
  runSongRadio: ReturnType<typeof useServerFn<typeof getSongRadio>>;
  resumed: boolean;
  stats: LibraryState["stats"];
  likes: Track[];
  dislikes: Track[];
  history: Track[];
  playlists: Playlist[];
  settings: LibraryState["settings"];
  downloadedTracks: Track[];
  likedIds: Set<string>;
  downloadedIds: Set<string>;
  dislikedIds: Set<string>;
  dislikedIdsRef: MutableRefObject<Set<string>>;
  queueRef: MutableRefObject<Track[]>;
  currentRef: MutableRefObject<Track | undefined>;
  previousTrackRef: MutableRefObject<Track | null>;
  sessionCompletionsRef: MutableRefObject<number>;
  sessionSkipsRef: MutableRefObject<number>;
  isDeviceOffline: () => boolean;
  showToast: (msg: string, durationMs?: number) => void;
  setMessage: (msg: string | null) => void;
  startMoodQueueRef: MutableRefObject<((tracks: Track[], startIndex: number, source: string) => void) | null>;
}

/**
 * Manages Home & Explore discovery feeds (Daily Mix, Fresh Voices, Made For You,
 * Explore Trending/New Releases/Classics, Quick Filters, Mood Detail mixes),
 * including cross-section deduplication, session freshness, and incremental pagination.
 */
export function useHomeFeeds({
  runRecommend,
  runTrending,
  runMoodPicks,
  runOldSongs,
  runMix,
  runDailyMix,
  runNewSongs,
  runFreshVoices,
  runSongRadio,
  resumed,
  stats,
  likes,
  dislikes,
  history,
  playlists,
  settings,
  downloadedTracks,
  likedIds,
  downloadedIds,
  dislikedIds,
  dislikedIdsRef,
  queueRef,
  currentRef,
  previousTrackRef,
  sessionCompletionsRef,
  sessionSkipsRef,
  isDeviceOffline,
  showToast,
  setMessage,
  startMoodQueueRef,
}: UseHomeFeedsOptions) {
  const [recs, setRecs] = useState<Track[]>([]);
  const [offlineMix, setOfflineMix] = useState<Track[]>([]);
  const [trendingList, setTrendingList] = useState<Track[]>([]);
  const [oldSongsList, setOldSongsList] = useState<Track[]>([]);
  const [recLoading, setRecLoading] = useState(false);
  const [dailyMixDirty, setDailyMixDirty] = useState(false);
  const [madeForYouDirty, setMadeForYouDirty] = useState(false);
  const [exploreLoading, setExploreLoading] = useState(false);
  const [trendingLoading, setTrendingLoading] = useState(false);
  const [newReleasesLoading, setNewReleasesLoading] = useState(false);
  const [oldSongsLoading, setOldSongsLoading] = useState(false);
  const [activeMood, setActiveMood] = useState<string | null>(null);
  const [loadingMood, setLoadingMood] = useState<string | null>(null);
  const [selectedMood, setSelectedMood] = useState<MoodItem | null>(null);
  const [moodTracks, setMoodTracks] = useState<Track[]>([]);
  const [moodLoading, setMoodLoading] = useState(false);
  const [moodError, setMoodError] = useState<string | null>(null);
  const [mix, setMix] = useState<MixId>("discover");
  const [mixTracks, setMixTracks] = useState<
    Record<"discover" | "newrelease" | "explore", Track[]>
  >({ discover: [], newrelease: [], explore: [] });
  const [mixLoading, setMixLoading] = useState(false);
  const [dailyMixTracks, setDailyMixTracks] = useState<Track[]>([]);
  const [dailyMixLoading, setDailyMixLoading] = useState(false);
  const dailyRefreshPageRef = useRef(1);
  const [freshVoicesTracks, setFreshVoicesTracks] = useState<Track[]>(() => {
    const cached = readHomeCache();
    return (cached.freshVoicesTracks || []).filter(isOriginalSong).filter(hasPlayableDuration);
  });
  const [freshVoicesLoading, setFreshVoicesLoading] = useState(false);
  const freshVoicesTracksRef = useRef<Track[]>(freshVoicesTracks);
  freshVoicesTracksRef.current = freshVoicesTracks;

  const [quickFilters, setQuickFilters] = useState<string[]>([]);
  const [quickFilterTracks, setQuickFilterTracks] = useState<Track[]>([]);
  const [quickFilterLoading, setQuickFilterLoading] = useState(false);
  const [loadingMoreRecs, setLoadingMoreRecs] = useState(false);
  const [exploreExhausted, setExploreExhausted] = useState(false);
  const [loadingMoreExplore, setLoadingMoreExplore] = useState(false);
  const [exploreExhaustedTrending, setExploreExhaustedTrending] = useState(false);

  const moreTrendingPageRef = useRef(1);
  const isFetchingMoreTrendingRef = useRef(false);
  const exploreTrendingPageRef = useRef(1);
  const exploreNewReleasesPageRef = useRef(1);
  const exploreOldSongsPageRef = useRef(1);
  const homeRefreshPageRef = useRef(1);
  const exploreRequestIdRef = useRef(0);
  const exploreTrendingReqIdRef = useRef(0);
  const exploreNewReleasesReqIdRef = useRef(0);
  const exploreOldSongsReqIdRef = useRef(0);
  const moreRecsPageRef = useRef<number>(1);
  const isLoadingMoreRecsRef = useRef<boolean>(false);
  const recsGenerationRef = useRef<number>(0);

  const recsRef = useRef<Track[]>([]);
  recsRef.current = recs;
  const trendingRef = useRef<Track[]>([]);
  trendingRef.current = trendingList;
  const oldSongsRef = useRef<Track[]>([]);
  oldSongsRef.current = oldSongsList;
  const mixTracksRef = useRef<Record<"discover" | "newrelease" | "explore", Track[]>>(mixTracks);
  mixTracksRef.current = mixTracks;
  const dailyMixTracksRef = useRef<Track[]>(dailyMixTracks);
  dailyMixTracksRef.current = dailyMixTracks;

  const previouslyDisplayedIdsRef = useRef<Set<string>>(new Set());
  const displayedTracksRef = useRef<Track[]>([]);

  /** Mark tracks as displayed for this session so subsequent refreshes never repeat them. */
  const markFeedDisplayed = useCallback((tracks: readonly Track[]) => {
    if (!tracks || tracks.length === 0) return;
    const displayed = displayedTracksRef.current;
    const ids = previouslyDisplayedIdsRef.current;
    for (const t of tracks) {
      if (!t?.id) continue;
      ids.add(t.id);
      if (!displayed.some((d) => sameSong(d, t as TrackLike))) {
        displayed.push(t);
      }
    }
    if (displayed.length > 300) {
      displayedTracksRef.current = displayed.slice(-300);
    }
  }, []);

  /** Collects tracks displayed in sibling sections + active queue to prevent cross-section duplicates. */
  const getOtherSectionTracks = useCallback(
    (
      ownSection:
        | "dailyMix"
        | "madeForYou"
        | "freshVoices"
        | "trending"
        | "newReleases"
        | "oldSongs"
        | "queue",
    ): Track[] => {
      const cached = readHomeCache();
      const out: Track[] = [];
      if (ownSection !== "dailyMix") {
        out.push(...dailyMixTracksRef.current, ...(cached.dailyMixTracks || []));
      }
      if (ownSection !== "madeForYou") {
        out.push(...recsRef.current, ...(cached.recs || []));
      }
      if (ownSection !== "freshVoices") {
        out.push(...freshVoicesTracksRef.current, ...(cached.freshVoicesTracks || []));
      }
      if (ownSection !== "trending") {
        out.push(...trendingRef.current, ...(cached.trendingList || []));
      }
      if (ownSection !== "newReleases") {
        out.push(...(mixTracksRef.current?.newrelease || []), ...(cached.mixTracks?.newrelease || []));
      }
      if (ownSection !== "oldSongs") {
        out.push(...oldSongsRef.current, ...(cached.oldSongsList || []));
      }
      if (ownSection !== "queue") {
        const persistedQueue = readPlayback()?.queue ?? [];
        out.push(...queueRef.current, ...persistedQueue);
      }
      if (currentRef.current) {
        out.push(currentRef.current);
      }
      return out;
    },
    [queueRef, currentRef],
  );

  const applyFeedFilters = useCallback(
    (pool: Track[]) => {
      const sanitizedPool = pool.map((t) => (t ? cleanTrackDisplayMetadata(t) : t));
      const recentIds = new Set<string>();
      for (const h of history) {
        if (h?.id) recentIds.add(h.id);
      }
      const filtered = filterFeedCandidates(sanitizedPool, {
        previouslyDisplayedIds: previouslyDisplayedIdsRef.current,
        likedIds,
        downloadedIds,
        dislikedIds,
        recentlyPlayedIds: recentIds,
        currentTrackId: currentRef.current?.id ?? null,
        previouslyDisplayed: displayedTracksRef.current,
        liked: likes,
        downloaded: downloadedTracks,
        disliked: dislikes,
        recentlyPlayed: history,
        current: currentRef.current ?? null,
      });
      if (settings.languages && settings.languages.length > 0) {
        return filtered.filter((t) => isLanguageConsistent(t, settings.languages));
      }
      return filtered;
    },
    [likedIds, likes, downloadedIds, downloadedTracks, dislikedIds, dislikes, history, settings.languages, currentRef],
  );

  const applyExploreFilters = useCallback(
    (pool: Track[]) => {
      const sanitizedPool = pool.map((t) => (t ? cleanTrackDisplayMetadata(t) : t));
      const recentIds = new Set<string>();
      for (const h of history) {
        if (h?.id) recentIds.add(h.id);
      }
      const filtered = filterFeedCandidates(sanitizedPool, {
        previouslyDisplayedIds: new Set<string>(),
        likedIds: new Set<string>(),
        recentlyPlayedIds: recentIds,
        currentTrackId: currentRef.current?.id ?? null,
        previouslyDisplayed: [],
        liked: [],
        recentlyPlayed: [],
        current: currentRef.current ?? null,
      });
      if (settings.languages && settings.languages.length > 0) {
        return filtered.filter((t) => isLanguageConsistent(t, settings.languages));
      }
      return filtered;
    },
    [history, settings.languages, currentRef],
  );

  const initialRecordedRef = useRef(false);
  useEffect(() => {
    if (initialRecordedRef.current) return;
    initialRecordedRef.current = true;
    const initial = [
      ...recsRef.current,
      ...trendingRef.current,
      ...dailyMixTracksRef.current,
      ...Object.values(mixTracksRef.current).flat(),
    ];
    if (initial.length > 0) {
      markFeedDisplayed(initial);
    }
  }, [markFeedDisplayed]);

  const getSessionContext = useCallback((): SessionContext => {
    const currentHour = new Date().getHours();
    const tasteProfile = buildUserTasteProfile({
      likes,
      downloads: downloadedTracks,
      dislikes,
      stats,
      history,
      sessionCompletions: sessionCompletionsRef.current,
      sessionSkips: sessionSkipsRef.current,
      sessionPenalizedArtists: contextEngine.getSessionPenalizedArtists(),
      playlists,
      languages: settings.languages,
      currentHour,
    });

    return {
      currentTrack: currentRef.current,
      predecessorTrack: previousTrackRef.current,
      hourOfDay: currentHour,
      discoveryPercent: settings.discovery ?? 50,
      recentHistory: history.slice(0, 15),
      stats,
      sessionCompletions: sessionCompletionsRef.current,
      sessionSkips: sessionSkipsRef.current,
      familiarArtists: new Set(
        [
          ...likes.map((t) => (t.artist || "").toLowerCase().trim()),
          ...downloadedTracks.map((t) => (t.artist || "").toLowerCase().trim()),
        ].filter(Boolean),
      ),
      activeMood: activeMood || selectedMood?.key || null,
      downloadedTracks,
      downloadedIds,
      likedTracks: likes,
      likedIds,
      dislikedTracks: dislikes,
      dislikedIds,
      penalizedArtists: contextEngine.getAffinityWeights(stats, {
        likes,
        downloads: downloadedTracks,
        dislikes,
      }).penalizedArtists,
      preferredLanguages: settings.languages,
      primaryLanguage: settings.primaryLanguage,
      tasteProfile,
    };
  }, [
    settings.discovery,
    settings.languages,
    settings.primaryLanguage,
    history,
    stats,
    likes,
    downloadedTracks,
    downloadedIds,
    likedIds,
    dislikes,
    dislikedIds,
    activeMood,
    selectedMood,
    playlists,
    currentRef,
    previousTrackRef,
    sessionCompletionsRef,
    sessionSkipsRef,
  ]);

  const loadNewReleases = useCallback(
    async (_refreshNonce?: number | string) => {
      if (isDeviceOffline()) return;
      setMixLoading(true);
      try {
        const artistList = topArtists(stats, likes, 12, downloadedTracks);
        const res = await runNewSongs({
          data: {
            artists: artistList,
            languages: settings.languages,
            primaryLanguage:
              settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
            languageWeights: settings.languageWeights,
            languageQuotas: getRecFlag("languageQuotas"),
            count: 24,
          },
        });
        if (res.tracks && res.tracks.length > 0) {
          const pool = (res.tracks as Track[]).filter(
            (t) =>
              !isOldEraTrack(t) &&
              (settings.languages.length === 0 || isLanguageConsistent(t, settings.languages)),
          );
          let fresh = applyExploreFilters(pool);
          if (fresh.length === 0) fresh = pool;
          const ranked = thompsonSamplingPolicy.rankCandidates(fresh, getSessionContext());
          tagTrackSource(ranked, "new-releases");
          setMixTracks((prev) => {
            const next = { ...prev, newrelease: ranked };
            writeHomeCache({ mixTracks: next });
            return next;
          });
        }
      } catch (err) {
        console.warn("[loadNewReleases] error:", err);
      } finally {
        setMixLoading(false);
      }
    },
    [
      runNewSongs,
      stats,
      likes,
      downloadedTracks,
      settings.languages,
      settings.primaryLanguage,
      settings.languageWeights,
      getSessionContext,
      applyExploreFilters,
      isDeviceOffline,
    ],
  );

  const loadMix = useCallback(
    async (kind: "discover" | "newrelease" | "explore") => {
      if (isDeviceOffline()) return;
      if (kind === "newrelease") {
        await loadNewReleases();
        return;
      }
      setMixLoading(true);
      try {
        const res = await runMix({
          data: {
            kind,
            liked: likes.slice(0, 15).map(trackLabel),
            recent: history.slice(0, 15).map(trackLabel),
            sequence: sequenceBrief(history, stats),
            skipped: skippedLabels(stats),
            artists: topArtists(stats, likes, 12, downloadedTracks),
            downloadedArtists: downloadedTracks.map((d) => d.artist).filter(Boolean),
            languages: settings.languages,
            primaryLanguage:
              settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
            languageWeights: settings.languageWeights,
            languageQuotas: getRecFlag("languageQuotas"),
            brief: settingsToBrief(settings),
            count: 14,
          },
        });
        if (res.tracks) {
          const pureMusic = (res.tracks as Track[]).filter(
            (t) => settings.languages.length === 0 || isLanguageConsistent(t, settings.languages),
          );
          let fresh = applyFeedFilters(pureMusic);
          if (fresh.length < 6) {
            const res2 = await runMix({
              data: {
                kind,
                liked: likes.slice(0, 15).map(trackLabel),
                recent: history.slice(0, 15).map(trackLabel),
                sequence: sequenceBrief(history, stats),
                skipped: skippedLabels(stats),
                artists: topArtists(stats, likes, 12, downloadedTracks),
                downloadedArtists: downloadedTracks.map((d) => d.artist).filter(Boolean),
                languages: settings.languages,
                primaryLanguage:
                  settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                languageWeights: settings.languageWeights,
                languageQuotas: getRecFlag("languageQuotas"),
                brief: settingsToBrief(settings),
                count: 14,
                refreshNonce: `${Date.now()}-2`,
              },
            });
            if (res2.tracks) {
              for (const t of res2.tracks as Track[]) {
                if (settings.languages.length > 0 && !isLanguageConsistent(t, settings.languages)) continue;
                if (!pureMusic.some((existing) => sameSong(existing, t))) {
                  pureMusic.push(t);
                }
              }
              fresh = applyFeedFilters(pureMusic);
            }
          }
          const ranked = thompsonSamplingPolicy.rankCandidates(fresh, getSessionContext());
          tagTrackSource(ranked, "mix");
          setMixTracks((prev) => ({ ...prev, [kind]: ranked }));
          markFeedDisplayed(ranked);
        }
      } catch (err) {
        console.warn("[loadMix] error:", err);
      } finally {
        setMixLoading(false);
      }
    },
    [
      runMix,
      likes,
      history,
      stats,
      downloadedTracks,
      settings,
      getSessionContext,
      applyFeedFilters,
      markFeedDisplayed,
      loadNewReleases,
      isDeviceOffline,
    ],
  );

  const loadDailyMix = useCallback(
    async (refreshNonce?: number | string) => {
      if (isDeviceOffline()) {
        setDailyMixLoading(false);
        return dailyMixTracksRef.current;
      }
      const isExplicitRefresh = Boolean(refreshNonce);
      dailyRefreshPageRef.current = isExplicitRefresh ? (dailyRefreshPageRef.current % 5) + 1 : 1;
      const targetPage = isExplicitRefresh ? dailyRefreshPageRef.current : 1;
      const nonce = refreshNonce ?? Date.now();
      const isNewUser = likes.length === 0 && history.length === 0 && downloadedTracks.length === 0;
      const affinity = contextEngine.getAffinityWeights(stats, {
        likes,
        downloads: downloadedTracks,
        dislikes,
      });
      const dailySessionCtx = getSessionContext();
      const dailyTopComposers = dailySessionCtx.tasteProfile?.topComposers?.map((c) => c.name) ?? [];
      const dailyTopSoundtracks = dailySessionCtx.tasteProfile?.topSoundtracks?.map((s) => s.name) ?? [];
      const dailyRecentSeeds = recentTasteArtists(likes, downloadedTracks, 8);
      const dailyArtists = [...new Set([...dailyRecentSeeds, ...topArtists(stats, likes, 12, downloadedTracks)])];
      const dailyLikedLabels = likes.slice(0, 15).map(trackLabel);
      const dailyDownloadedLabels = downloadedTracks.slice(0, 15).map(trackLabel);
      const dailyDownloadedArtists = downloadedTracks.map((d) => d.artist).filter(Boolean);
      const dailyDislikedLabels = dislikes.slice(0, 15).map(trackLabel);
      const prevDailyMix = [...dailyMixTracksRef.current];
      const prevDailyMixIds = prevDailyMix.map((t) => t.id).filter(Boolean);

      const otherSectionTracks = getOtherSectionTracks("dailyMix");
      const { excludeLabels: safeExcludeLabels, recentSeenIds: safeRecentSeenIds } =
        buildRefreshExclusionLists({
          previousTracks: prevDailyMix,
          otherSectionTracks,
          recentSeenIds: getRecentlySeenIdentities(),
          formatLabel: (t) => trackLabel(t as Track),
          isExplicitRefresh,
        });

      const isDuplicateWithOtherSections = (t: Track) => {
        if (!t) return true;
        return otherSectionTracks.some((o) => o.id === t.id || isFuzzySameSong(o, t));
      };

      setDailyMixLoading(true);
      try {
        const dailyMixBasePayload = {
          isNewUser,
          languages: settings.languages,
          primaryLanguage:
            settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
          languageWeights: settings.languageWeights,
          languageQuotas: getRecFlag("languageQuotas"),
          artists: dailyArtists,
          recentSeedArtists: dailyRecentSeeds,
          liked: dailyLikedLabels,
          downloaded: dailyDownloadedLabels,
          downloadedArtists: dailyDownloadedArtists,
          disliked: dailyDislikedLabels,
          affinityArtists: affinity.affinityArtists,
          penalizedArtists: affinity.penalizedArtists,
          topComposers: dailyTopComposers,
          topSoundtracks: dailyTopSoundtracks,
          count: 40,
          exclude: safeExcludeLabels,
          recentSeenIds: safeRecentSeenIds,
        };

        const appendDistinctCandidates = (target: Track[], incoming: readonly Track[]) => {
          for (const t of incoming) {
            if (!t || !t.id) continue;
            if (!isOriginalSong(t) || !hasPlayableDuration(t)) continue;
            if (isNewUser && isOldEraTrack(t)) continue;
            if (settings.languages.length > 0 && !isLanguageConsistent(t, settings.languages)) continue;
            if (isDuplicateWithOtherSections(t)) continue;
            if (!target.some((existing) => existing.id === t.id || isFuzzySameSong(existing, t))) {
              target.push(t);
            }
          }
        };

        const res = await runDailyMix({
          data: {
            ...dailyMixBasePayload,
            page: targetPage,
            refreshNonce: nonce,
          },
        });
        if (res.tracks) {
          const pureMusic: Track[] = [];
          appendDistinctCandidates(pureMusic, res.tracks as Track[]);

          let fresh = applyFeedFilters(pureMusic);
          if (fresh.length < 15) {
            const altPage = (targetPage % 3) + 1;
            const { recentSeenIds: minimalRecentSeen } = buildRefreshExclusionLists({
              previousTracks: prevDailyMix,
              otherSectionTracks,
              recentSeenIds: [],
              formatLabel: (t) => trackLabel(t as Track),
              isExplicitRefresh,
            });
            const res2 = await runDailyMix({
              data: {
                ...dailyMixBasePayload,
                recentSeenIds: isExplicitRefresh ? minimalRecentSeen : safeRecentSeenIds,
                page: altPage,
                refreshNonce: `${nonce}-alt`,
              },
            });
            if (res2.tracks) {
              appendDistinctCandidates(pureMusic, res2.tracks as Track[]);
              fresh = applyFeedFilters(pureMusic);
            }
          }

          if (fresh.length < 10) {
            try {
              const altMoods = ["Melody", "Hits", "Chill", "Romantic", "Trending", "Party", "Late Night"];
              const moodIdx = (targetPage + Math.floor(Math.random() * altMoods.length)) % altMoods.length;
              const moodPick = await runMoodPicks({
                data: {
                  mood: altMoods[moodIdx] || "Melody",
                  languages: settings.languages,
                  language:
                    settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                  refreshNonce: `${nonce}-mood-${targetPage}`,
                  page: ((targetPage - 1) % 3) + 1,
                  exclude: safeExcludeLabels.slice(0, 120),
                },
              });
              if (moodPick.tracks) {
                appendDistinctCandidates(pureMusic, moodPick.tracks as Track[]);
                fresh = applyFeedFilters(pureMusic);
              }
            } catch {}
          }

          let candidateMix = fresh;
          if (candidateMix.length < 8) {
            const recentPlayedIds = new Set<string>();
            for (const h of history) {
              if (h?.id) recentPlayedIds.add(h.id);
            }
            const relaxedSessionHistory = filterFeedCandidates(
              excludeSectionDuplicates(pureMusic, otherSectionTracks),
              {
                likedIds,
                downloadedIds,
                dislikedIds,
                recentlyPlayedIds: recentPlayedIds,
                currentTrackId: currentRef.current?.id ?? null,
                liked: likes,
                downloaded: downloadedTracks,
                disliked: dislikes,
                recentlyPlayed: history,
                current: currentRef.current ?? null,
              },
            );
            candidateMix = dedupeTracks([...fresh, ...relaxedSessionHistory]);
          }
          const viablePool = dedupeTracks(candidateMix.length > 0 ? candidateMix : pureMusic);

          const sessionCtx = getSessionContext();
          const orderedMix = partitionAndRankRefreshedMix(
            viablePool,
            isExplicitRefresh ? prevDailyMix : [],
            (items) => thompsonSamplingPolicy.rankCandidates(items, sessionCtx),
            { minFreshBeforeBackfill: 8 },
          );
          const diversified = diversifyTrackList(orderedMix, {
            maxPerArtist: 2,
            maxPerAlbum: 1,
            minArtistSpacing: 2,
            minAlbumSpacing: 3,
          });
          const finalOrdered =
            isExplicitRefresh && prevDailyMix.length > 0
              ? partitionAndRankRefreshedMix(diversified, prevDailyMix, (items) => items, {
                  minFreshBeforeBackfill: Number.MAX_SAFE_INTEGER,
                })
              : diversified;
          const cleanMix = excludeSectionDuplicates(dedupeTracks(finalOrdered), otherSectionTracks);
          if (cleanMix.length > 0) {
            const prevIdSet = new Set(prevDailyMixIds);
            const hasNewTrack = cleanMix.some((t) => !prevIdSet.has(t.id));
            tagTrackSource(cleanMix, "daily-mix");
            dailyMixTracksRef.current = cleanMix;
            setDailyMixTracks(cleanMix);
            markFeedDisplayed(cleanMix);
            writeHomeCache({ dailyMixTracks: cleanMix });
            recordSeenTrackIdentities(cleanMix);
            if (isExplicitRefresh) {
              setDailyMixDirty(false);
              if (prevDailyMixIds.length > 0 && !hasNewTrack) {
                showToast("No newer Daily Mix tracks right now — tap a song heart to widen your mix.", 3000);
              }
            }
            return cleanMix;
          }
          if (isExplicitRefresh) {
            showToast("Couldn't find fresher Daily Mix picks right now.", 3000);
          }
          return dailyMixTracksRef.current;
        }
        return dailyMixTracksRef.current;
      } catch (err) {
        console.warn("[loadDailyMix] failed to load fresh daily mix:", err);
        return dailyMixTracksRef.current;
      } finally {
        setDailyMixLoading(false);
      }
    },
    [
      runDailyMix,
      runMoodPicks,
      settings.languages,
      settings.primaryLanguage,
      settings.languageWeights,
      stats,
      likes,
      downloadedTracks,
      dislikes,
      history,
      getSessionContext,
      getOtherSectionTracks,
      applyFeedFilters,
      markFeedDisplayed,
      isDeviceOffline,
      likedIds,
      downloadedIds,
      dislikedIds,
      currentRef,
      showToast,
    ],
  );

  const loadFreshVoices = useCallback(
    async (refreshNonce?: number | string) => {
      if (isDeviceOffline()) {
        setFreshVoicesLoading(false);
        return [];
      }
      setFreshVoicesLoading(true);
      try {
        const homeSessionContext = getSessionContext();
        const familiarArtists = new Set<string>();
        if (homeSessionContext.tasteProfile) {
          for (const s of homeSessionContext.tasteProfile.topSingers) {
            familiarArtists.add(s.name);
          }
          for (const c of homeSessionContext.tasteProfile.topComposers) {
            familiarArtists.add(c.name);
          }
        }
        likes.forEach((l) => {
          if (l.artist) familiarArtists.add(l.artist);
        });
        downloadedTracks.forEach((d) => {
          if (d.artist) familiarArtists.add(d.artist);
        });
        history.slice(0, 20).forEach((h) => {
          if (h.artist) familiarArtists.add(h.artist);
        });

        const prevFresh = [...freshVoicesTracksRef.current];
        const otherSectionTracks = getOtherSectionTracks("freshVoices");
        const excludeList = Array.from(familiarArtists).slice(0, 30);

        const filterVoicesPool = (raw: Track[]) => {
          const clean = raw.filter(
            (t) =>
              isOriginalSong(t) &&
              hasPlayableDuration(t) &&
              (settings.languages.length === 0 || isLanguageConsistent(t, settings.languages)),
          );
          const unfamiliar = filterFreshVoicesTracks(clean, familiarArtists);
          const sessionFresh = applyFeedFilters(unfamiliar);
          const pool = sessionFresh.length >= 4 ? sessionFresh : unfamiliar;
          return excludeSectionDuplicates(pool, [
            ...otherSectionTracks,
            ...(refreshNonce ? prevFresh : []),
          ]);
        };

        const res = await runFreshVoices({
          data: {
            languages: settings.languages,
            excludeArtists: excludeList,
            count: 25,
            refreshNonce,
          },
        });

        const dedupedFresh = res.tracks ? filterVoicesPool(res.tracks as Track[]) : [];
        if (dedupedFresh.length < 6) {
          try {
            const altRes = await runFreshVoices({
              data: {
                languages: settings.languages,
                excludeArtists: excludeList,
                count: 25,
                refreshNonce: `${refreshNonce ?? Date.now()}-alt`,
              },
            });
            if (altRes.tracks) {
              const altPool = filterVoicesPool(altRes.tracks as Track[]);
              for (const t of altPool) {
                if (!dedupedFresh.some((existing) => existing.id === t.id || isFuzzySameSong(existing, t))) {
                  dedupedFresh.push(t);
                }
              }
            }
          } catch {}
        }

        if (dedupedFresh.length > 0) {
          const tagged = dedupeTracks(dedupedFresh).map((t) => ({
            ...t,
            recommendationReason: "Discover a new singer",
          }));
          tagTrackSource(tagged, "discover");
          setFreshVoicesTracks(tagged);
          markFeedDisplayed(tagged);
          writeHomeCache({ freshVoicesTracks: tagged });
          recordSeenTrackIdentities(tagged);
          return tagged;
        }
        return [];
      } catch (err) {
        console.warn("[loadFreshVoices] error loading fresh voices:", err);
        return [];
      } finally {
        setFreshVoicesLoading(false);
      }
    },
    [
      runFreshVoices,
      settings.languages,
      likes,
      downloadedTracks,
      history,
      getSessionContext,
      getOtherSectionTracks,
      applyFeedFilters,
      markFeedDisplayed,
      isDeviceOffline,
    ],
  );

  const loadExploreFeeds = useCallback(
    async (
      refreshNonce?: number | string,
      sectionToRefresh: "all" | "trending" | "newReleases" | "oldSongs" = "all",
    ) => {
      if (isDeviceOffline()) {
        setExploreLoading(false);
        setTrendingLoading(false);
        setNewReleasesLoading(false);
        setOldSongsLoading(false);
        if (refreshNonce) {
          showToast("You're offline. Connect to internet to refresh Explore.", 3500);
        }
        return;
      }
      const isExplicitRefresh = Boolean(refreshNonce);
      const nonce = refreshNonce ?? `${Date.now()}-${safeUUID()}`;
      const clientHour = new Date().getHours();
      const recentSeenIds = getRecentlySeenIdentities();
      const safeRecentSeenIds = Array.from(new Set(recentSeenIds)).slice(0, 250);

      if (sectionToRefresh === "all") {
        setExploreLoading(true);
      }
      if (sectionToRefresh === "trending" || sectionToRefresh === "all") {
        setTrendingLoading(true);
        if (isExplicitRefresh) {
          moreTrendingPageRef.current = 1;
          setExploreExhaustedTrending(false);
          exploreTrendingPageRef.current = (exploreTrendingPageRef.current % 5) + 1;
        } else {
          exploreTrendingPageRef.current = 1;
        }
      }
      if (sectionToRefresh === "newReleases" || sectionToRefresh === "all") {
        setNewReleasesLoading(true);
        exploreNewReleasesPageRef.current = isExplicitRefresh ? (exploreNewReleasesPageRef.current % 5) + 1 : 1;
      }
      if (sectionToRefresh === "oldSongs" || sectionToRefresh === "all") {
        setOldSongsLoading(true);
        exploreOldSongsPageRef.current = isExplicitRefresh ? (exploreOldSongsPageRef.current % 5) + 1 : 1;
      }

      const currentTrendingReq = ++exploreTrendingReqIdRef.current;
      const currentNewReleasesReq = ++exploreNewReleasesReqIdRef.current;
      const currentOldSongsReq = ++exploreOldSongsReqIdRef.current;
      const currentReqId = ++exploreRequestIdRef.current;

      const trendingTargetPage = exploreTrendingPageRef.current;
      const newReleasesTargetPage = exploreNewReleasesPageRef.current;
      const oldSongsTargetPage = exploreOldSongsPageRef.current;

      const prevTrending = [...trendingRef.current];
      const prevNew = [...(mixTracksRef.current?.newrelease || [])];
      const prevOld = [...oldSongsRef.current];

      const exploreBatchCommitted: Track[] = [];
      const homeCrossSectionIds = [
        ...dailyMixTracksRef.current.map((t) => t.id),
        ...recsRef.current.map((t) => t.id),
        ...freshVoicesTracksRef.current.map((t) => t.id),
      ].filter(Boolean);
      const exploreSafeRecentIds = Array.from(new Set([...safeRecentSeenIds, ...homeCrossSectionIds])).slice(0, 250);

      const isExploreTrackEligible = (
        t: Track,
        ownRail: "trending" | "newReleases" | "oldSongs",
        prevOwn: readonly Track[],
      ) => {
        if (!t || !t.id) return false;
        if (!isOriginalSong(t)) return false;
        if (history.some((h) => h.id === t.id || isFuzzySameSong(h, t))) return false;
        if (dislikedIdsRef.current.has(t.id) || dislikes.some((d) => d.id === t.id || isFuzzySameSong(d, t)))
          return false;
        if (isExplicitRefresh && prevOwn.some((p) => p.id === t.id || isFuzzySameSong(p, t))) return false;
        if (exploreBatchCommitted.some((b) => b.id === t.id || isFuzzySameSong(b, t))) return false;
        const otherTracks = getOtherSectionTracks(ownRail);
        if (otherTracks.some((o) => o.id === t.id || isFuzzySameSong(o, t))) return false;
        return true;
      };

      const appendUniqueExplore = (
        target: Track[],
        incoming: readonly Track[],
        ownRail: "trending" | "newReleases" | "oldSongs",
        prevOwn: readonly Track[],
        predicate?: (t: Track) => boolean,
      ) => {
        for (const t of incoming) {
          if (predicate && !predicate(t)) continue;
          if (!isExploreTrackEligible(t, ownRail, prevOwn)) continue;
          if (!target.some((f) => f.id === t.id || isFuzzySameSong(f, t))) {
            target.push(t);
          }
        }
      };

      const tasks: Promise<unknown>[] = [];

      if (sectionToRefresh === "all" || sectionToRefresh === "trending") {
        tasks.push(
          (async () => {
            try {
              const res = await runTrending({
                data: {
                  languages: settings.languages,
                  primaryLanguage:
                    settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                  languageWeights: settings.languageWeights,
                  languageQuotas: getRecFlag("languageQuotas"),
                  count: 50,
                  refreshNonce: nonce,
                  clientHour,
                  page: trendingTargetPage,
                  recentSeenIds: exploreSafeRecentIds,
                },
              });
              if (currentTrendingReq !== exploreTrendingReqIdRef.current) return;
              const fresh: Track[] = [];
              if (res.tracks && res.tracks.length > 0) {
                appendUniqueExplore(fresh, res.tracks as Track[], "trending", prevTrending);
              }
              if (fresh.length < 10) {
                const altPage = (trendingTargetPage % 5) + 1;
                const altRes = await runTrending({
                  data: {
                    languages: settings.languages,
                    primaryLanguage:
                      settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                    languageWeights: settings.languageWeights,
                    languageQuotas: getRecFlag("languageQuotas"),
                    count: 50,
                    refreshNonce: `${nonce}-alt`,
                    clientHour,
                    page: altPage,
                    recentSeenIds: Array.from(
                      new Set([...exploreSafeRecentIds, ...prevTrending.map((p) => p.id)]),
                    ).slice(0, 250),
                  },
                });
                if (currentTrendingReq === exploreTrendingReqIdRef.current && altRes.tracks && altRes.tracks.length > 0) {
                  appendUniqueExplore(fresh, altRes.tracks as Track[], "trending", prevTrending);
                }
              }
              const settled = fresh.filter((t) => isExploreTrackEligible(t, "trending", prevTrending));
              if (settled.length > 0) {
                exploreBatchCommitted.push(...settled);
                tagTrackSource(settled, "trending");
                setTrendingList(settled);
                markFeedDisplayed(settled);
                writeHomeCache({ trendingList: settled });
                recordSeenTrackIdentities(settled);
              }
            } finally {
              if (currentTrendingReq === exploreTrendingReqIdRef.current) {
                setTrendingLoading(false);
              }
            }
          })(),
        );
      }

      if (sectionToRefresh === "all" || sectionToRefresh === "newReleases") {
        tasks.push(
          (async () => {
            try {
              const artistList = topArtists(stats, likes, 12, downloadedTracks);
              const res = await runNewSongs({
                data: {
                  artists: artistList,
                  languages: settings.languages,
                  primaryLanguage:
                    settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                  languageWeights: settings.languageWeights,
                  languageQuotas: getRecFlag("languageQuotas"),
                  count: 40,
                  refreshNonce: nonce,
                  page: newReleasesTargetPage,
                  recentSeenIds: exploreSafeRecentIds,
                },
              });
              if (currentNewReleasesReq !== exploreNewReleasesReqIdRef.current) return;
              const fresh: Track[] = [];
              if (res.tracks && res.tracks.length > 0) {
                appendUniqueExplore(fresh, res.tracks as Track[], "newReleases", prevNew, (t) => !isOldEraTrack(t));
              }
              if (fresh.length < 10) {
                const altPage = (newReleasesTargetPage % 5) + 1;
                const altRes = await runNewSongs({
                  data: {
                    artists: artistList,
                    languages: settings.languages,
                    primaryLanguage:
                      settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                    languageWeights: settings.languageWeights,
                    languageQuotas: getRecFlag("languageQuotas"),
                    count: 40,
                    refreshNonce: `${nonce}-alt`,
                    page: altPage,
                    recentSeenIds: Array.from(new Set([...exploreSafeRecentIds, ...prevNew.map((p) => p.id)])).slice(
                      0,
                      250,
                    ),
                  },
                });
                if (
                  currentNewReleasesReq === exploreNewReleasesReqIdRef.current &&
                  altRes.tracks &&
                  altRes.tracks.length > 0
                ) {
                  appendUniqueExplore(fresh, altRes.tracks as Track[], "newReleases", prevNew, (t) => !isOldEraTrack(t));
                }
              }
              const settled = fresh.filter((t) => isExploreTrackEligible(t, "newReleases", prevNew));
              if (settled.length > 0) {
                const diversified = diversifyTrackList(settled, {
                  maxPerArtist: 3,
                  maxPerAlbum: 1,
                  minArtistSpacing: 2,
                  minAlbumSpacing: 3,
                });
                exploreBatchCommitted.push(...diversified);
                tagTrackSource(diversified, "new-releases");
                setMixTracks((prev) => {
                  const next = { ...prev, newrelease: diversified };
                  writeHomeCache({ mixTracks: next });
                  return next;
                });
                markFeedDisplayed(diversified);
                recordSeenTrackIdentities(diversified);
              }
            } finally {
              if (currentNewReleasesReq === exploreNewReleasesReqIdRef.current) {
                setNewReleasesLoading(false);
              }
            }
          })(),
        );
      }

      if (sectionToRefresh === "all" || sectionToRefresh === "oldSongs") {
        tasks.push(
          (async () => {
            try {
              const res = await runOldSongs({
                data: {
                  languages: settings.languages,
                  primaryLanguage:
                    settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                  languageWeights: settings.languageWeights,
                  languageQuotas: getRecFlag("languageQuotas"),
                  count: 40,
                  refreshNonce: nonce,
                  artists: topArtists(stats, likes, 12, downloadedTracks),
                  downloadedArtists: downloadedTracks.map((d) => d.artist).filter(Boolean),
                  page: oldSongsTargetPage,
                  recentSeenIds: exploreSafeRecentIds,
                },
              });
              if (currentOldSongsReq !== exploreOldSongsReqIdRef.current) return;
              const fresh: Track[] = [];
              if (res.tracks && res.tracks.length > 0) {
                appendUniqueExplore(fresh, res.tracks as Track[], "oldSongs", prevOld, isOldEraTrack);
                if (fresh.length === 0) {
                  appendUniqueExplore(fresh, res.tracks as Track[], "oldSongs", prevOld);
                }
              }
              if (fresh.length < 10) {
                const altPage = (oldSongsTargetPage % 5) + 1;
                const altRes = await runOldSongs({
                  data: {
                    languages: settings.languages,
                    primaryLanguage:
                      settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                    languageWeights: settings.languageWeights,
                    languageQuotas: getRecFlag("languageQuotas"),
                    count: 40,
                    refreshNonce: `${nonce}-alt`,
                    artists: topArtists(stats, likes, 12, downloadedTracks),
                    downloadedArtists: downloadedTracks.map((d) => d.artist).filter(Boolean),
                    page: altPage,
                    recentSeenIds: Array.from(new Set([...exploreSafeRecentIds, ...prevOld.map((p) => p.id)])).slice(
                      0,
                      250,
                    ),
                  },
                });
                if (currentOldSongsReq === exploreOldSongsReqIdRef.current && altRes.tracks && altRes.tracks.length > 0) {
                  appendUniqueExplore(fresh, altRes.tracks as Track[], "oldSongs", prevOld, isOldEraTrack);
                  if (fresh.length < 6) {
                    appendUniqueExplore(fresh, altRes.tracks as Track[], "oldSongs", prevOld);
                  }
                }
              }
              const settled = fresh.filter((t) => isExploreTrackEligible(t, "oldSongs", prevOld));
              if (settled.length > 0) {
                const diversified = diversifyTrackList(settled, {
                  maxPerArtist: 3,
                  maxPerAlbum: 1,
                  minArtistSpacing: 2,
                  minAlbumSpacing: 3,
                });
                exploreBatchCommitted.push(...diversified);
                tagTrackSource(diversified, "old-songs");
                setOldSongsList(diversified);
                markFeedDisplayed(diversified);
                writeHomeCache({ oldSongsList: diversified });
                recordSeenTrackIdentities(diversified);
              }
            } finally {
              if (currentOldSongsReq === exploreOldSongsReqIdRef.current) {
                setOldSongsLoading(false);
              }
            }
          })(),
        );
      }

      try {
        await Promise.allSettled(tasks);
      } catch (e) {
        console.error("[loadExploreFeeds] Error:", e);
      } finally {
        if (currentReqId === exploreRequestIdRef.current) {
          setExploreLoading(false);
        }
      }
    },
    [
      runTrending,
      runNewSongs,
      runOldSongs,
      settings.languages,
      settings.primaryLanguage,
      settings.languageWeights,
      stats,
      likes,
      downloadedTracks,
      history,
      dislikes,
      dislikedIdsRef,
      getOtherSectionTracks,
      markFeedDisplayed,
      isDeviceOffline,
      showToast,
    ],
  );

  const loadHomeFeeds = useCallback(
    async (
      mood?: string,
      refreshNonce?: number | string,
      sectionToRefresh: "all" | "dailyMix" | "madeForYou" = "all",
    ) => {
      if (sectionToRefresh === "dailyMix") {
        await loadDailyMix(refreshNonce ?? Date.now());
        return;
      }

      moreRecsPageRef.current = 1;
      recsGenerationRef.current += 1;
      setExploreExhausted(false);
      setRecLoading(true);

      if (isDeviceOffline()) {
        try {
          const offlineResult = await buildOfflineMix({
            history,
            ctx: getSessionContext(),
          });
          setOfflineMix(offlineResult);
          if (refreshNonce) {
            showToast("You're offline. Showing cached & downloaded songs.", 3500);
          }
        } finally {
          setRecLoading(false);
        }
        return;
      }
      const isExplicitRefresh = Boolean(refreshNonce);
      if (isExplicitRefresh) {
        homeRefreshPageRef.current = (homeRefreshPageRef.current % 5) + 1;
      }
      const targetPage = isExplicitRefresh ? homeRefreshPageRef.current : 1;
      const prevRecs = [...recsRef.current];
      const nonce = refreshNonce ?? `${Date.now()}-${safeUUID()}`;
      const clientHour = new Date().getHours();
      const affinity = contextEngine.getAffinityWeights(stats, {
        likes,
        downloads: downloadedTracks,
        dislikes,
      });
      const isNewUser = likes.length === 0 && history.length === 0 && downloadedTracks.length === 0;
      const recentSeenIdentities = getRecentlySeenIdentities();
      const prevRecIds = prevRecs.map((t) => t.id).filter(Boolean);
      const prevRecLabels = prevRecs.map(trackLabel);
      const combinedExcludeIds = isExplicitRefresh
        ? [...new Set([...recentSeenIdentities, ...prevRecIds])]
        : recentSeenIdentities;
      const otherForServer = getOtherSectionTracks("madeForYou");
      const safeCombinedExcludeIds = Array.from(
        new Set([...combinedExcludeIds, ...otherForServer.map((t) => t.id).filter(Boolean)]),
      ).slice(0, 250);
      const safePrevRecLabels = Array.from(
        new Set([...(isExplicitRefresh ? prevRecLabels : []), ...otherForServer.map(trackLabel)]),
      ).slice(0, 150);
      const homeSessionContext = getSessionContext();
      const topComposerNames = homeSessionContext.tasteProfile?.topComposers?.map((c) => c.name) ?? [];
      const topSoundtrackNames = homeSessionContext.tasteProfile?.topSoundtracks?.map((s) => s.name) ?? [];
      const recentSeeds = recentTasteArtists(likes, downloadedTracks, 8);
      const downloadedLabels = downloadedTracks.slice(0, 15).map(trackLabel);
      const recommendPayload = {
        isNewUser,
        liked: likes.slice(0, 15).map(trackLabel),
        downloaded: downloadedLabels,
        recent: history.slice(0, 15).map(trackLabel),
        disliked: dislikes.slice(0, 15).map(trackLabel),
        sequence: sequenceBrief(history, stats),
        skipped: skippedLabels(stats),
        count: 45,
        page: targetPage,
        ...(mood ? { mood } : {}),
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
        exclude: safePrevRecLabels.length > 0 ? safePrevRecLabels : undefined,
        recentSeenIds: safeCombinedExcludeIds,
        topComposers: topComposerNames,
        topSoundtracks: topSoundtrackNames,
      };

      const fetchRecommendedBatch = async (): Promise<Track[]> => {
        try {
          const res = await runRecommend({ data: recommendPayload });
          return (res.tracks as Track[]) || [];
        } catch (err) {
          console.warn("[loadHomeFeeds] runRecommend error:", err);
          return [];
        }
      };

      try {
        let dailyTracks: Track[] = [];
        let freshVoicesResult: Track[] = [];
        let recTracks: Track[] = [];

        if (sectionToRefresh === "all") {
          await Promise.allSettled([
            (async () => {
              try {
                dailyTracks = await loadDailyMix(nonce);
              } catch (err) {
                console.warn("[loadHomeFeeds] loadDailyMix error:", err);
              }
            })(),
            (async () => {
              try {
                freshVoicesResult = await loadFreshVoices(nonce);
              } catch (err) {
                console.warn("[loadHomeFeeds] loadFreshVoices error:", err);
              }
            })(),
            (async () => {
              recTracks = await fetchRecommendedBatch();
            })(),
          ]);
        } else {
          recTracks = await fetchRecommendedBatch();
        }

        const allOtherSectionTracks = [
          ...(dailyTracks.length > 0 ? dailyTracks : dailyMixTracksRef.current),
          ...(freshVoicesResult.length > 0 ? freshVoicesResult : freshVoicesTracksRef.current),
          ...getOtherSectionTracks("madeForYou"),
        ];

        const isDuplicateWithOtherSections = (t: Track) => {
          if (!t || !t.id) return true;
          return allOtherSectionTracks.some((o) => o.id === t.id || isFuzzySameSong(o, t));
        };

        const appendDistinctMadeForYou = (target: Track[], incoming: readonly Track[], relaxOldForNew = false) => {
          for (const t of incoming) {
            if (!t || !t.id) continue;
            if (!isOriginalSong(t) || !hasPlayableDuration(t)) continue;
            if (!relaxOldForNew && isNewUser && isOldEraTrack(t)) continue;
            if (settings.languages.length > 0 && !isLanguageConsistent(t, settings.languages)) continue;
            if (isDuplicateWithOtherSections(t)) continue;
            if (!target.some((existing) => existing.id === t.id || isFuzzySameSong(existing, t))) {
              target.push(t);
            }
          }
        };

        const pureMusic: Track[] = [];
        appendDistinctMadeForYou(pureMusic, recTracks);

        const fresh = applyFeedFilters(pureMusic);
        const nonOtherCandidates = fresh.length >= 10 ? [...fresh] : [...pureMusic];

        if (nonOtherCandidates.length < 15 || (isExplicitRefresh && prevRecs.length > 0)) {
          const freshFromPrevCount = nonOtherCandidates.filter(
            (t) => !prevRecs.some((pr) => pr.id === t.id || isFuzzySameSong(pr, t)),
          ).length;
          if (nonOtherCandidates.length < 15 || freshFromPrevCount < 12) {
            const altPage = (targetPage % 5) + 1;
            try {
              const altRes = await runRecommend({
                data: {
                  ...recommendPayload,
                  count: 35,
                  page: altPage,
                  refreshNonce: `${nonce}-alt`,
                },
              });
              if (altRes.tracks) {
                const filteredAlt = applyFeedFilters(altRes.tracks as Track[]);
                appendDistinctMadeForYou(
                  nonOtherCandidates,
                  filteredAlt.length > 0 ? filteredAlt : (altRes.tracks as Track[]),
                );
              }
            } catch {}
          }
        }

        if (nonOtherCandidates.length < 12 && !isNewUser) {
          const seed = downloadedTracks[0] || likes[0] || history[0];
          if (seed?.id) {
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
                  limit: 25,
                  page: targetPage,
                },
              });
              if (radioRes.tracks) {
                const filteredRadio = applyFeedFilters(radioRes.tracks as Track[]);
                appendDistinctMadeForYou(
                  nonOtherCandidates,
                  filteredRadio.length > 0 ? filteredRadio : (radioRes.tracks as Track[]),
                );
              }
            } catch {}
          }
        }

        if (nonOtherCandidates.length < 12) {
          if (isNewUser) {
            const fallbackRes = await runNewSongs({
              data: {
                languages: settings.languages,
                primaryLanguage:
                  settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                languageWeights: settings.languageWeights,
                languageQuotas: getRecFlag("languageQuotas"),
                count: 35,
                page: targetPage,
                refreshNonce: nonce,
                recentSeenIds: safeCombinedExcludeIds,
              },
            });
            if (fallbackRes.tracks) {
              const filteredFallback = applyFeedFilters(fallbackRes.tracks as Track[]);
              appendDistinctMadeForYou(
                nonOtherCandidates,
                filteredFallback.length > 0 ? filteredFallback : (fallbackRes.tracks as Track[]),
              );
            }
          } else {
            const fallbackRes = await runMoodPicks({
              data: {
                mood: "Melody",
                languages: settings.languages,
                language:
                  settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
              },
            });
            if (fallbackRes.tracks) {
              const filteredFallback = applyFeedFilters(fallbackRes.tracks as Track[]);
              appendDistinctMadeForYou(
                nonOtherCandidates,
                filteredFallback.length > 0 ? filteredFallback : (fallbackRes.tracks as Track[]),
              );
            }
          }
        }

        const nonOtherDistinct = excludeSectionDuplicates(nonOtherCandidates, allOtherSectionTracks);
        let poolToRank: Track[];
        if (isExplicitRefresh && prevRecs.length > 0) {
          const freshFromPrev = nonOtherDistinct.filter(
            (t) => !prevRecs.some((pr) => pr.id === t.id || isFuzzySameSong(pr, t)),
          );
          const backfill = nonOtherDistinct.filter(
            (t) => !freshFromPrev.some((f) => f.id === t.id || isFuzzySameSong(f, t)),
          );
          poolToRank =
            freshFromPrev.length >= 8 ? freshFromPrev : dedupeTracks([...freshFromPrev, ...backfill]);
        } else {
          poolToRank = nonOtherDistinct;
        }

        const familiarArtists = [
          ...recentSeeds,
          ...affinity.affinityArtists,
          ...downloadedTracks.map((d) => d.artist),
          ...likes.map((l) => l.artist),
        ].filter(Boolean);
        const ranked = thompsonSamplingPolicy.rankCandidates(dedupeTracks(poolToRank), getSessionContext());
        const distributed = applyDiscoveryDistribution(ranked, familiarArtists, settings.discovery ?? 50);
        const cleanFinalRecs = dedupeTracks(
          diversifyTrackList(distributed, {
            maxPerArtist: 2,
            maxPerAlbum: 1,
            minArtistSpacing: 2,
            minAlbumSpacing: 3,
          }),
        );

        const settledRecs = excludeSectionDuplicates(cleanFinalRecs, allOtherSectionTracks);

        if (settledRecs.length > 0) {
          tagTrackSource(settledRecs, "made-for-you");
          const sessionCtx = getSessionContext();
          const recsWithReasons = settledRecs.map((t) => ({
            ...t,
            recommendationReason: explainPick(t, sessionCtx, "made-for-you"),
          }));
          setRecs(recsWithReasons);
          markFeedDisplayed(recsWithReasons);
          writeHomeCache({ recs: recsWithReasons });
          recordSeenTrackIdentities(recsWithReasons);
          if (isExplicitRefresh) {
            setMadeForYouDirty(false);
          }
        }
      } catch (err) {
        console.warn("[loadHomeFeeds] failed to load fresh recommendations:", err);
        try {
          const offlineResult = await buildOfflineMix({
            history,
            ctx: getSessionContext(),
          });
          if (offlineResult.length > 0) {
            setOfflineMix(offlineResult);
          }
        } catch {}
      } finally {
        setRecLoading(false);
      }
    },
    [
      runRecommend,
      runMoodPicks,
      runNewSongs,
      runSongRadio,
      loadDailyMix,
      loadFreshVoices,
      likes,
      downloadedTracks,
      history,
      dislikes,
      stats,
      settings,
      getSessionContext,
      getOtherSectionTracks,
      applyFeedFilters,
      markFeedDisplayed,
      isDeviceOffline,
      showToast,
    ],
  );

  const loadRecommendations = useCallback(
    async (mood?: string) => {
      await loadHomeFeeds(mood);
    },
    [loadHomeFeeds],
  );

  const handleRefreshDailyMix = useCallback(async () => {
    await loadDailyMix(Date.now());
  }, [loadDailyMix]);

  const handleRefreshFreshVoices = useCallback(async () => {
    await loadFreshVoices(Date.now());
  }, [loadFreshVoices]);

  const handleRefreshMadeForYou = useCallback(async () => {
    await loadHomeFeeds(activeMood ?? undefined, Date.now(), "madeForYou");
  }, [loadHomeFeeds, activeMood]);

  const handleRefreshTrending = useCallback(async () => {
    await loadExploreFeeds(Date.now(), "trending");
  }, [loadExploreFeeds]);

  const handleRefreshNewReleases = useCallback(async () => {
    await loadExploreFeeds(Date.now(), "newReleases");
  }, [loadExploreFeeds]);

  const handleRefreshOldSongs = useCallback(async () => {
    await loadExploreFeeds(Date.now(), "oldSongs");
  }, [loadExploreFeeds]);

  const quickFilterPool = useMemo(
    () => dedupeTracks([...quickFilterTracks, ...recs, ...dailyMixTracks]),
    [quickFilterTracks, recs, dailyMixTracks],
  );

  const quickFilteredFeed = useMemo(
    () => filterTracksByQuickFilters(quickFilterPool, quickFilters),
    [quickFilterPool, quickFilters],
  );

  const quickFilterCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const filter of QUICK_FILTERS) {
      counts[filter.id] = countQuickFilterMatches(quickFilterPool, filter);
    }
    return counts;
  }, [quickFilterPool]);

  const handleToggleQuickFilter = useCallback(
    (id: string) => {
      const next = toggleQuickFilter(quickFilters, id);
      setQuickFilters(next);

      const filter = findQuickFilter(id);
      if (filter?.kind === "mood" && next.includes(id) && !isDeviceOffline()) {
        void loadRecommendations(filter.label);
      }

      if (next.length === 0 || isDeviceOffline()) {
        if (next.length === 0) setQuickFilterTracks([]);
        setQuickFilterLoading(false);
        return;
      }

      const queries = quickFilterRadioQueries(next);
      if (queries.length === 0) return;

      setQuickFilterLoading(true);
      void (async () => {
        try {
          const moodResults = await Promise.allSettled(
            queries.map((q) =>
              runMoodPicks({
                data: {
                  mood: q,
                  languages: settings.languages,
                  language: settings.primaryLanguage,
                },
              }),
            ),
          );
          const fetched: Track[] = [];
          for (const result of moodResults) {
            if (result.status === "fulfilled") {
              for (const track of (result.value.tracks ?? []) as Track[]) fetched.push(track);
            }
          }
          setQuickFilterTracks(dedupeTracks(fetched));
        } finally {
          setQuickFilterLoading(false);
        }
      })();
    },
    [quickFilters, loadRecommendations, runMoodPicks, isDeviceOffline, settings.languages, settings.primaryLanguage],
  );

  const handleClearQuickFilters = useCallback(() => {
    setQuickFilters([]);
    setQuickFilterTracks([]);
    setQuickFilterLoading(false);
  }, []);

  const handleSelectMood = useCallback(
    async (item: MoodItem, autoPlay = true) => {
      setSelectedMood(item);
      setMoodError(null);
      setActiveMood(item.key);
      if (isDeviceOffline()) {
        setMoodTracks([]);
        setMoodLoading(false);
        setLoadingMood(null);
        setMoodError("You're offline. Connect to internet to load mood mixes.");
        return;
      }
      setLoadingMood(item.key);
      setMoodLoading(true);

      try {
        const userLanguages = settings.languages || [];
        const preferredLang = userLanguages[0];
        const res = await runMoodPicks({
          data: {
            mood: item.key,
            language: preferredLang,
            languages: userLanguages,
          },
        });

        let tracks = (res.tracks ?? []) as Track[];
        if (userLanguages.length > 0) {
          const consistentTracks = tracks.filter((t) => isLanguageConsistent(t, userLanguages));
          if (consistentTracks.length > 0) {
            tracks = consistentTracks;
          }
        }

        tagTrackSource(tracks, "mood");
        setMoodTracks(tracks);

        if (tracks.length > 0) {
          if (autoPlay) {
            startMoodQueueRef.current?.(tracks, 0, "mood");
            const langLabel = userLanguages.length > 0 ? ` (${userLanguages.join(", ")})` : "";
            setMessage(`Playing ${item.label} vibe${langLabel}`);
            setTimeout(() => setMessage(null), 3500);
          }
        } else {
          setMoodError(`Could not find ${item.label} songs in your selected languages right now. Please try again.`);
        }
      } catch (err) {
        console.error("Failed to load mood picks:", err);
        setMoodError(`Could not load ${item.label} songs. Check connection.`);
      } finally {
        setMoodLoading(false);
        setLoadingMood(null);
      }
    },
    [settings.languages, runMoodPicks, isDeviceOffline, startMoodQueueRef, setMessage],
  );

  const preferencesSignature = `${settings.languages.join(",")}|${settings.artists.join(",")}`;
  const firstPrefsRunRef = useRef(true);
  useEffect(() => {
    if (!resumed) return;
    if (firstPrefsRunRef.current) {
      firstPrefsRunRef.current = false;
      return;
    }
    void loadRecommendations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferencesSignature, resumed]);

  const getQueueAndPlaybackExclusionSets = useCallback(() => {
    const persistedQueue = readPlayback()?.queue ?? [];
    const currentQueue = queueRef.current;
    const allQueueTracks = [...currentQueue, ...persistedQueue];
    const currentTrack = currentRef.current;

    const isQueuedOrPlayedTrack = (t: Track | null | undefined): boolean => {
      if (!t || !t.id) return true;
      if (currentTrack && (t.id === currentTrack.id || isFuzzySameSong(t, currentTrack))) return true;
      if (allQueueTracks.some((q) => q.id === t.id || isFuzzySameSong(q, t))) return true;
      if (history.some((h) => h.id === t.id || isFuzzySameSong(h, t))) return true;
      if (dislikedIdsRef.current.has(t.id) || dislikes.some((d) => d.id === t.id || isFuzzySameSong(d, t)))
        return true;
      return false;
    };

    const excludeLabels = [
      ...allQueueTracks.map(trackLabel),
      ...history.slice(0, 60).map(trackLabel),
      ...dislikes.slice(0, 30).map(trackLabel),
      ...(currentTrack ? [trackLabel(currentTrack)] : []),
    ].filter(Boolean);

    const excludeIds = [
      ...getRecentlySeenIdentities(),
      ...allQueueTracks.map((t) => t.id),
      ...history.map((t) => t.id),
      ...(currentTrack ? [currentTrack.id] : []),
    ].filter(Boolean);

    return {
      allQueueTracks,
      currentTrack,
      isQueuedOrPlayedTrack,
      excludeLabels,
      excludeIds,
    };
  }, [history, dislikes, queueRef, currentRef, dislikedIdsRef]);

  const analyzeAndRankMoreTracks = useCallback(
    (pool: Track[], currentSectionTracks: Track[], affinityArtists: string[]): Track[] => {
      if (pool.length === 0) return [];
      const sortedByMetadata = [...pool].sort((a, b) => {
        const aMovie = Boolean(extractTrackMovieOrAlbum(a));
        const bMovie = Boolean(extractTrackMovieOrAlbum(b));
        if (aMovie && !bMovie) return -1;
        if (!aMovie && bMovie) return 1;
        return 0;
      });
      const ranked = thompsonSamplingPolicy.rankCandidates(sortedByMetadata, getSessionContext());
      const familiarPool = [
        ...affinityArtists,
        ...downloadedTracks.map((d) => d.artist),
        ...likes.map((l) => l.artist),
      ].filter(Boolean);
      const distributed = applyDiscoveryDistribution(ranked, familiarPool, settings.discovery ?? 50);
      const trulyNew = distributed.filter(
        (cand) => !currentSectionTracks.some((p) => p.id === cand.id || isFuzzySameSong(p, cand)),
      );
      let diversifiedBatch = diversifyTrackList(trulyNew, {
        maxPerArtist: 2,
        maxPerAlbum: 1,
        minArtistSpacing: 2,
        minAlbumSpacing: 3,
      });
      if (diversifiedBatch.length === 0 && trulyNew.length > 0) {
        diversifiedBatch = trulyNew.slice(0, 15);
      }
      return diversifiedBatch;
    },
    [getSessionContext, settings.discovery, downloadedTracks, likes],
  );

  const loadMoreRecommendations = useCallback(
    async (mood?: string) => {
      if (isLoadingMoreRecsRef.current || loadingMoreRecs) return;
      if (isDeviceOffline()) {
        showToast("You're offline. Connect to internet to load more songs.", 3500);
        return;
      }
      isLoadingMoreRecsRef.current = true;
      setLoadingMoreRecs(true);
      try {
        moreRecsPageRef.current += 1;
        const targetPage = moreRecsPageRef.current;
        const currentGen = recsGenerationRef.current;
        const clientHour = new Date().getHours();
        const affinity = contextEngine.getAffinityWeights(stats, {
          likes,
          downloads: downloadedTracks,
          dislikes,
        });
        const moreCandidates: Track[] = [];
        const baseNonce = Date.now();
        const currentRecs = recsRef.current;
        const isNewUser = likes.length === 0 && history.length === 0;
        const { isQueuedOrPlayedTrack, excludeLabels, excludeIds } = getQueueAndPlaybackExclusionSets();

        const fullExcludeLabels = [...new Set([...currentRecs.map(trackLabel), ...excludeLabels])].slice(0, 150);
        const fullExcludeIds = [
          ...new Set([...currentRecs.map((t) => t.id).filter(Boolean), ...excludeIds]),
        ].slice(0, 300);

        const isEligibleRecCandidate = (t: Track | null | undefined): t is Track => {
          if (!t || !t.id) return false;
          if (!isOriginalSong(t) || !hasPlayableDuration(t)) return false;
          if (isNewUser && isOldEraTrack(t)) return false;
          if (settings.languages.length > 0 && !isLanguageConsistent(t, settings.languages)) return false;
          if (isQueuedOrPlayedTrack(t)) return false;
          if (currentRecs.some((existing) => existing.id === t.id || isFuzzySameSong(existing, t))) return false;
          if (moreCandidates.some((existing) => existing.id === t.id || isFuzzySameSong(existing, t))) return false;
          return true;
        };

        for (let depth = 1; depth <= 3; depth++) {
          try {
            const res = await runRecommend({
              data: {
                isNewUser,
                liked: likes.slice(0, 15).map(trackLabel),
                recent: history.slice(0, 15).map(trackLabel),
                disliked: dislikes.slice(0, 15).map(trackLabel),
                sequence: sequenceBrief(history, stats),
                skipped: skippedLabels(stats),
                count: 20,
                page: targetPage + (depth - 1),
                ...(mood ? { mood } : {}),
                languages: settings.languages,
                primaryLanguage:
                  settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                languageWeights: settings.languageWeights,
                languageQuotas: getRecFlag("languageQuotas"),
                brief: settingsToBrief(settings),
                artists: topArtists(stats, likes, 12, downloadedTracks),
                downloadedArtists: downloadedTracks.map((d) => d.artist).filter(Boolean),
                refreshNonce: `${baseNonce}-more-p${targetPage}-d${depth}`,
                discovery: settings.discovery ?? 50,
                affinityArtists: affinity.affinityArtists,
                penalizedArtists: affinity.penalizedArtists,
                clientHour,
                exclude: fullExcludeLabels,
                recentSeenIds: fullExcludeIds,
              },
            });
            if (res.tracks && res.tracks.length > 0) {
              for (const t of res.tracks as Track[]) {
                if (isEligibleRecCandidate(t)) {
                  moreCandidates.push(t);
                }
              }
              if (moreCandidates.length >= 12) break;
            }
          } catch (err) {
            console.warn("[loadMoreRecommendations] runRecommend error:", err);
          }
        }

        if (moreCandidates.length < 8) {
          const seedCandidates: Track[] = [
            ...likes.slice(0, 6),
            ...currentRecs.slice(-6).reverse(),
            ...history.slice(0, 6),
          ].filter((s) => Boolean(s?.id) && !dislikedIdsRef.current.has(s.id));

          const pickedSeeds = seedCandidates.slice(0, 3);
          for (const seed of pickedSeeds) {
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
                  page: targetPage,
                },
              });
              if (radioRes.tracks && radioRes.tracks.length > 0) {
                for (const t of radioRes.tracks as Track[]) {
                  if (isEligibleRecCandidate(t)) {
                    moreCandidates.push(t);
                  }
                }
                if (moreCandidates.length >= 12) break;
              }
            } catch {}
          }
        }

        if (moreCandidates.length < 8) {
          const moodOptions = ["Melody", "Hits", "Chill", "Romantic", "Party", "Trending"];
          const pickedMood = mood || moodOptions[(targetPage - 1) % moodOptions.length];
          try {
            const moodRes = await runMoodPicks({
              data: {
                mood: pickedMood,
                languages: settings.languages,
                language:
                  settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
              },
            });
            if (moodRes.tracks && moodRes.tracks.length > 0) {
              for (const t of moodRes.tracks as Track[]) {
                if (isEligibleRecCandidate(t)) {
                  moreCandidates.push(t);
                }
              }
            }
          } catch {}
        }

        if (moreCandidates.length < 6) {
          try {
            const trendingRes = await runTrending({
              data: {
                languages: settings.languages,
                primaryLanguage:
                  settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                languageWeights: settings.languageWeights,
                languageQuotas: getRecFlag("languageQuotas"),
                count: 25,
                page: (targetPage % 5) + 1,
                clientHour,
                refreshNonce: `${baseNonce}-trending-more`,
                recentSeenIds: fullExcludeIds,
              },
            });
            if (trendingRes.tracks && trendingRes.tracks.length > 0) {
              for (const t of trendingRes.tracks as Track[]) {
                if (isEligibleRecCandidate(t)) {
                  moreCandidates.push(t);
                }
              }
            }
          } catch {}
        }

        const cleanPool = moreCandidates.filter(
          (t) =>
            hasPlayableDuration(t) &&
            isOriginalSong(t) &&
            !isQueuedOrPlayedTrack(t) &&
            !currentRecs.some((existing) => existing.id === t.id || isFuzzySameSong(existing, t)),
        );
        const nonOverlappingOther = excludeSectionDuplicates(cleanPool, getOtherSectionTracks("madeForYou"));

        if (nonOverlappingOther.length > 0) {
          if (currentGen !== recsGenerationRef.current) return;
          const diversifiedBatch = analyzeAndRankMoreTracks(
            nonOverlappingOther,
            currentRecs,
            affinity.affinityArtists,
          );

          if (diversifiedBatch.length > 0) {
            tagTrackSource(diversifiedBatch, "made-for-you");
            const sessionCtx = getSessionContext();
            const batchWithReasons = diversifiedBatch.map((t) => ({
              ...t,
              recommendationReason: explainPick(t, sessionCtx, "made-for-you"),
            }));
            setRecs((prev) => {
              const batchToAdd = batchWithReasons.filter(
                (cand) => !prev.some((p) => p.id === cand.id || isFuzzySameSong(p, cand)),
              );
              if (batchToAdd.length === 0) return prev;
              const updated = [...prev, ...batchToAdd];
              writeHomeCache({ recs: updated });
              return updated;
            });
            markFeedDisplayed(batchWithReasons);
            recordSeenTrackIdentities(batchWithReasons);
            setExploreExhausted(false);
          } else if (targetPage >= 8) {
            setExploreExhausted(true);
          }
        } else if (targetPage >= 8) {
          setExploreExhausted(true);
        }
      } finally {
        isLoadingMoreRecsRef.current = false;
        setLoadingMoreRecs(false);
      }
    },
    [
      loadingMoreRecs,
      runRecommend,
      runSongRadio,
      runMoodPicks,
      runTrending,
      likes,
      downloadedTracks,
      history,
      dislikes,
      dislikedIdsRef,
      stats,
      settings,
      getQueueAndPlaybackExclusionSets,
      getOtherSectionTracks,
      getSessionContext,
      analyzeAndRankMoreTracks,
      markFeedDisplayed,
      isDeviceOffline,
      showToast,
    ],
  );

  const loadMoreExploreSongs = useCallback(async () => {
    if (loadingMoreExplore || exploreExhaustedTrending || isFetchingMoreTrendingRef.current) return;
    if (isDeviceOffline()) {
      showToast("You're offline. Connect to internet to load more songs.", 3500);
      return;
    }
    isFetchingMoreTrendingRef.current = true;
    setLoadingMoreExplore(true);
    try {
      moreTrendingPageRef.current += 1;
      const targetPage = moreTrendingPageRef.current;
      const clientHour = new Date().getHours();
      const currentTrending = trendingRef.current;
      const currentIds = currentTrending.map((t) => t.id).filter(Boolean);
      const baseNonce = `${Date.now()}-explore-${targetPage}`;
      const isNewUser = likes.length === 0 && history.length === 0;

      const affinity = contextEngine.getAffinityWeights(stats, {
        likes,
        downloads: downloadedTracks,
        dislikes,
      });
      const { isQueuedOrPlayedTrack, excludeLabels, excludeIds } = getQueueAndPlaybackExclusionSets();

      const fullExcludeLabels = [...new Set([...currentTrending.map(trackLabel), ...excludeLabels])].slice(0, 150);
      const fullExcludeIds = [...new Set([...currentIds, ...excludeIds])].slice(0, 300);

      const incomingCandidates: Track[] = [];
      const isEligibleExploreCandidate = (t: Track | null | undefined): t is Track => {
        if (!t || !t.id) return false;
        if (!isOriginalSong(t) || !hasPlayableDuration(t)) return false;
        if (isNewUser && isOldEraTrack(t)) return false;
        if (settings.languages.length > 0 && !isLanguageConsistent(t, settings.languages)) return false;
        if (isQueuedOrPlayedTrack(t)) return false;
        if (currentTrending.some((p) => p.id === t.id || isFuzzySameSong(p, t))) return false;
        if (incomingCandidates.some((p) => p.id === t.id || isFuzzySameSong(p, t))) return false;
        return true;
      };

      await Promise.allSettled([
        (async () => {
          try {
            const recRes = await runRecommend({
              data: {
                isNewUser,
                liked: likes.slice(0, 15).map(trackLabel),
                recent: history.slice(0, 15).map(trackLabel),
                disliked: dislikes.slice(0, 15).map(trackLabel),
                sequence: sequenceBrief(history, stats),
                skipped: skippedLabels(stats),
                count: 20,
                page: targetPage,
                languages: settings.languages,
                primaryLanguage:
                  settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                languageWeights: settings.languageWeights,
                languageQuotas: getRecFlag("languageQuotas"),
                brief: settingsToBrief(settings),
                artists: topArtists(stats, likes, 12, downloadedTracks),
                downloadedArtists: downloadedTracks.map((d) => d.artist).filter(Boolean),
                refreshNonce: `${baseNonce}-rec`,
                discovery: settings.discovery ?? 50,
                affinityArtists: affinity.affinityArtists,
                penalizedArtists: affinity.penalizedArtists,
                clientHour,
                exclude: fullExcludeLabels,
                recentSeenIds: fullExcludeIds,
              },
            });
            if (recRes.tracks && recRes.tracks.length > 0) {
              for (const t of recRes.tracks as Track[]) {
                if (isEligibleExploreCandidate(t)) {
                  incomingCandidates.push(t);
                }
              }
            }
          } catch (err) {
            console.warn("[loadMoreExploreSongs] runRecommend analysis error:", err);
          }
        })(),
        (async () => {
          try {
            const res = await runTrending({
              data: {
                languages: settings.languages,
                primaryLanguage:
                  settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
                languageWeights: settings.languageWeights,
                languageQuotas: getRecFlag("languageQuotas"),
                count: 25,
                page: targetPage,
                recentSeenIds: fullExcludeIds,
                clientHour,
                refreshNonce: baseNonce,
              },
            });
            if (res.tracks && res.tracks.length > 0) {
              for (const t of res.tracks as Track[]) {
                if (isEligibleExploreCandidate(t)) {
                  incomingCandidates.push(t);
                }
              }
            }
          } catch (err) {
            console.warn("[loadMoreExploreSongs] runTrending error:", err);
          }
        })(),
      ]);

      if (incomingCandidates.length < 12) {
        try {
          const artistList = topArtists(stats, likes, 8, downloadedTracks);
          const newSongsRes = await runNewSongs({
            data: {
              artists: artistList,
              languages: settings.languages,
              count: 25,
              page: targetPage,
              refreshNonce: `${baseNonce}-new`,
              primaryLanguage:
                settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
              languageWeights: settings.languageWeights,
              languageQuotas: getRecFlag("languageQuotas"),
            },
          });
          if (newSongsRes.tracks && newSongsRes.tracks.length > 0) {
            for (const t of newSongsRes.tracks as Track[]) {
              if (isEligibleExploreCandidate(t)) {
                incomingCandidates.push(t);
              }
            }
          }
        } catch (err) {
          console.warn("[loadMoreExploreSongs] runNewSongs fallback error:", err);
        }
      }

      if (incomingCandidates.length < 12) {
        const exploreMoods = ["Hits", "Trending", "Party", "Melody", "Viral"];
        const pickedMood = exploreMoods[(targetPage - 1) % exploreMoods.length] || "Hits";
        try {
          const moodRes = await runMoodPicks({
            data: {
              mood: pickedMood,
              languages: settings.languages,
              language:
                settings.primaryLanguage || (settings.languages.length > 0 ? settings.languages[0] : undefined),
            },
          });
          if (moodRes.tracks && moodRes.tracks.length > 0) {
            for (const t of moodRes.tracks as Track[]) {
              if (isEligibleExploreCandidate(t)) {
                incomingCandidates.push(t);
              }
            }
          }
        } catch {}
      }

      if (incomingCandidates.length < 10) {
        const seedPool = [...likes.slice(0, 5), ...currentTrending].filter(
          (s) => Boolean(s?.id) && !dislikedIdsRef.current.has(s.id),
        );
        const seed = seedPool[(targetPage - 1) % Math.max(1, seedPool.length)];
        if (seed?.id) {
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
                limit: 15,
                page: targetPage,
              },
            });
            if (radioRes.tracks && radioRes.tracks.length > 0) {
              for (const t of radioRes.tracks as Track[]) {
                if (isEligibleExploreCandidate(t)) {
                  incomingCandidates.push(t);
                }
              }
            }
          } catch {}
        }
      }

      const nonCrossSection = incomingCandidates.filter(
        (t) =>
          !dailyMixTracksRef.current.some((d) => d.id === t.id || isFuzzySameSong(d, t)) &&
          !recsRef.current.some((r) => r.id === t.id || isFuzzySameSong(r, t)),
      );
      const poolToAnalyze = nonCrossSection.length >= 10 ? nonCrossSection : incomingCandidates;
      const analyzedBatch = analyzeAndRankMoreTracks(poolToAnalyze, currentTrending, affinity.affinityArtists).slice(
        0,
        20,
      );

      if (analyzedBatch.length > 0) {
        tagTrackSource(analyzedBatch, "trending");
        setTrendingList((prev) => {
          const visibleFloor = Math.min(prev.length, Math.max(15, (targetPage - 1) * 15));
          const visibleHead = prev.slice(0, visibleFloor);
          const cleanUnrevealedTail = prev.slice(visibleFloor).filter((t) => {
            if (!t || !t.id) return false;
            if (isQueuedOrPlayedTrack(t)) return false;
            return !visibleHead.some((v) => v.id === t.id || isFuzzySameSong(v, t));
          });
          const trulyNew = analyzedBatch.filter(
            (cand) => !visibleHead.some((p) => p.id === cand.id || isFuzzySameSong(p, cand)),
          );
          if (trulyNew.length === 0) return prev;
          const remainingTail = cleanUnrevealedTail.filter(
            (t) => !trulyNew.some((n) => n.id === t.id || isFuzzySameSong(n, t)),
          );
          const combined = dedupeTracks([...visibleHead, ...trulyNew, ...remainingTail]);
          writeHomeCache({ trendingList: combined });
          markFeedDisplayed(trulyNew);
          recordSeenTrackIdentities(trulyNew);
          return combined;
        });
        setExploreExhaustedTrending(false);
      } else if (targetPage >= 8) {
        setExploreExhaustedTrending(true);
      }
    } catch (e) {
      console.error("[loadMoreExploreSongs] error:", e);
    } finally {
      setLoadingMoreExplore(false);
      isFetchingMoreTrendingRef.current = false;
    }
  }, [
    loadingMoreExplore,
    exploreExhaustedTrending,
    runRecommend,
    runTrending,
    runNewSongs,
    runMoodPicks,
    runSongRadio,
    stats,
    likes,
    downloadedTracks,
    history,
    dislikes,
    dislikedIdsRef,
    settings,
    getQueueAndPlaybackExclusionSets,
    analyzeAndRankMoreTracks,
    markFeedDisplayed,
    isDeviceOffline,
    showToast,
  ]);

  const resetFeedsForLanguageChange = useCallback(() => {
    recsRef.current = [];
    dailyMixTracksRef.current = [];
    freshVoicesTracksRef.current = [];
    trendingRef.current = [];
    oldSongsRef.current = [];
    mixTracksRef.current = { explore: [], discover: [], newrelease: [] };
    moreRecsPageRef.current = 1;
    recsGenerationRef.current += 1;
    homeRefreshPageRef.current = 1;
    dailyRefreshPageRef.current = 1;
    setExploreExhausted(false);
    setRecs([]);
    setDailyMixTracks([]);
    setFreshVoicesTracks([]);
    setTrendingList([]);
    setOldSongsList([]);
    setMixTracks({ explore: [], discover: [], newrelease: [] });
    displayedTracksRef.current = [];
    previouslyDisplayedIdsRef.current.clear();
  }, []);

  return {
    recs,
    setRecs,
    recsRef,
    offlineMix,
    setOfflineMix,
    trendingList,
    setTrendingList,
    trendingRef,
    oldSongsList,
    setOldSongsList,
    oldSongsRef,
    recLoading,
    dailyMixDirty,
    setDailyMixDirty,
    madeForYouDirty,
    setMadeForYouDirty,
    exploreLoading,
    trendingLoading,
    newReleasesLoading,
    oldSongsLoading,
    activeMood,
    setActiveMood,
    loadingMood,
    selectedMood,
    setSelectedMood,
    moodTracks,
    moodLoading,
    moodError,
    mix,
    setMix,
    mixTracks,
    setMixTracks,
    mixTracksRef,
    mixLoading,
    dailyMixTracks,
    setDailyMixTracks,
    dailyMixTracksRef,
    dailyMixLoading,
    freshVoicesTracks,
    setFreshVoicesTracks,
    freshVoicesTracksRef,
    freshVoicesLoading,
    quickFilters,
    quickFilterLoading,
    quickFilteredFeed,
    quickFilterCounts,
    loadingMoreRecs,
    exploreExhausted,
    loadingMoreExplore,
    exploreExhaustedTrending,
    previouslyDisplayedIdsRef,
    displayedTracksRef,
    markFeedDisplayed,
    getOtherSectionTracks,
    applyFeedFilters,
    applyExploreFilters,
    getSessionContext,
    loadNewReleases,
    loadMix,
    loadDailyMix,
    loadFreshVoices,
    loadExploreFeeds,
    loadHomeFeeds,
    loadRecommendations,
    handleRefreshDailyMix,
    handleRefreshFreshVoices,
    handleRefreshMadeForYou,
    handleRefreshTrending,
    handleRefreshNewReleases,
    handleRefreshOldSongs,
    handleToggleQuickFilter,
    handleClearQuickFilters,
    handleSelectMood,
    loadMoreRecommendations,
    loadMoreExploreSongs,
    resetFeedsForLanguageChange,
  };
}
