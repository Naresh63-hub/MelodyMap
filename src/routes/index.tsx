import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import {
  Compass,
  Download,
  Loader2,
  Menu,
  Music2,
  RefreshCw,
  RotateCw,
  Search,
  Sparkles,
  WifiOff,
  X,
} from "lucide-react";
import { Sidebar, type NavTab } from "@/components/music/layout/Sidebar";
import { MobileNav } from "@/components/music/layout/MobileNav";
import { MobileDrawer } from "@/components/music/layout/MobileDrawer";
import { MiniPlayer } from "@/components/music/layout/MiniPlayer";
import { MobileHeader } from "@/components/music/layout/MobileHeader";
import { MobileHomeSections } from "@/components/music/ui/MobileHomeSections";
import { MoodCardsSection, type MoodItem } from "@/components/music/ui/MoodCardsSection";
import { MoodDetailView } from "@/components/music/ui/MoodDetailView";
import { MobileLibrary } from "@/components/music/ui/MobileLibrary";
import { MobileQueue } from "@/components/music/ui/MobileQueue";
import { LanguagesPanel } from "@/components/music/ui/LanguagesPanel";
import { SearchResults } from "@/components/music/ui/SearchResults";
import { VoiceSearchButton } from "@/components/music/ui/VoiceSearchButton";
import { saveRecentSearch } from "@/lib/search-history";
import { type JioSaavnArtist } from "@/lib/artists-data";
import { ErrorBoundary } from "@/components/music/ErrorBoundary";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { useQueueManager, type QueueFeedBridge } from "@/hooks/useQueueManager";
import { useHomeFeeds } from "@/hooks/useHomeFeeds";
import { useSearchController } from "@/hooks/useSearchController";
import { readHomeCache, safeUUID, writeHomeCache } from "@/lib/home-cache";
import { sleepTimerService } from "@/lib/sleep-timer";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { DownloadFloatingPill } from "@/components/music/ui/DownloadAnimation";
import { FullScreenPlayer } from "@/components/music/ui/FullScreenPlayer";
import { SongOptionsModal } from "@/components/music/ui/SongOptionsModal";
import { SleepTimerModal } from "@/components/music/ui/SleepTimerModal";
import { ShareModal } from "@/components/music/ui/ShareModal";
import { ConfirmDeleteModal } from "@/components/music/ui/ConfirmDeleteModal";
import { LyricsPanel } from "@/components/music/ui/LyricsPanel";
import { EqualizerModal } from "@/components/music/ui/EqualizerModal";
import { SettingsModal } from "@/components/music/ui/SettingsModal";
import { FloatingMiniPlayer } from "@/components/music/ui/FloatingMiniPlayer";

/**
 * Wraps optional online-oriented lazy chunks so an offline dynamic import failure
 * never triggers ErrorBoundary or a destructive window.location.reload().
 */
function safeLazy<T extends ComponentType<any>>(loader: () => Promise<{ default: T }>) {
  return lazy(() =>
    loader().catch((err) => {
      console.warn("[MelodyMap] Optional chunk unavailable offline:", err);
      return { default: (() => null) as unknown as T };
    }),
  );
}

const KeyboardShortcutsModal = safeLazy(() =>
  import("@/components/music/ui/KeyboardShortcutsModal").then((m) => ({ default: m.KeyboardShortcutsModal }))
);
const OnboardingModal = safeLazy(() =>
  import("@/components/music/ui/OnboardingModal").then((m) => ({ default: m.OnboardingModal }))
);
const JamSessionModal = safeLazy(() =>
  import("@/components/music/ui/JamSessionModal").then((m) => ({ default: m.JamSessionModal }))
);
import { MixesPanel, type MixId } from "@/components/music/MixesPanel";
import { PlaylistsPanel } from "@/components/music/PlaylistsPanel";
import { PodcastsPanel } from "@/components/music/ui/PodcastsPanel";
import { StoriesSection } from "@/components/music/ui/StoriesSection";
import { chapterToTrack, type StoryChapter, type StorySeries } from "@/lib/stories/story.types";
import { AddToPlaylistModal } from "@/components/music/ui/AddToPlaylistModal";
import { ExploreSections } from "@/components/music/ui/ExploreSections";
import { episodeToTrack, type PodcastEpisode } from "@/lib/podcast.types";
import { TrackList } from "@/components/music/TrackList";
import { Button } from "@/components/ui/button";
import { AuthModal } from "@/components/common/AuthModal";
import { AccountSheet } from "@/components/common/AccountSheet";
import { AppUpdateModal } from "@/components/music/ui/AppUpdateModal";
import {
  checkForAppUpdate,
  compareSemver,
  getCurrentAppVersion,
  type AppRelease,
  CURRENT_APP_VERSION,
  getDirectApkRelease,
} from "@/lib/app-update";

import { useAuth, hasStoredSession } from "@/lib/auth";
import { useJamSession } from "@/lib/use-jam-session";
import {
  useLibrary,
  trackLabel,
  settingsToBrief,
  readPlayback,
  writePlayback,
  replayMix,
  topArtists,
  recentTasteArtists,
  skippedLabels,
  sequenceBrief,
  isPodcastTrack,
  isOriginalSong,
  isOldEraTrack,
  isLanguageConsistent,
  parseDurationSeconds,
  LANGUAGES,
  type Track,
} from "@/lib/library";
import {
  buildMix,
  getRealTrendingTracks,
  getOldSongsTracks,
  getSongRadio,
  prewarmStreams,
  recommendTracks,
  searchTracks,
  getDailyMix,
  newSongs,
  moodPicks,
  freshVoices,
  generateMelodyDjQueue,
} from "@/lib/music.functions";
import { getRecentlySeenIdentities, recordSeenTrackIdentities } from "@/lib/explore-history";
import {
  countQuickFilterMatches,
  filterTracksByQuickFilters,
  findQuickFilter,
  QUICK_FILTERS,
  quickFilterRadioQueries,
  toggleQuickFilter,
} from "@/lib/mood-genre-filters";
import { useAudioPlayer } from "@/lib/use-audio-player";
import { useMediaSession } from "@/lib/use-media-session";
import { listDownloads, removeDownload, saveDownload, hasDownload, type DownloadInfo } from "@/lib/offline";
import { hasFullLengthDirectSource } from "@/lib/track-stream-policy";
import { cn } from "@/lib/utils";
import {
  trackExistsIn,
  areSameTrack,
  dedupeTracks,
  cleanTrackDisplayMetadata,
  extractPrimaryArtist,
  extractTrackMovieOrAlbum,
  diversifyTrackList,
  isTrackLiked,
  type TrackLike,
} from "@/lib/track-dedup";
import { resolveRestorablePlayback, resolveRestoreStartSeconds } from "@/lib/playback-restore";
import {
  installMediaCommandHandler,
  isNativeCallActive,
  isNativePlaybackEnv,
  notifyPlaybackPosition,
  notifyPlaybackState,
  notifyLikedState,
  requestBatteryOptimizationExemption,
} from "@/lib/native-playback";
import { createNativeLikeGuard } from "@/lib/native-like";
import {
  excludeSectionDuplicates,
  filterFeedCandidates,
  hasPlayableDuration,
  isFuzzySameSong,
  MAX_TRACK_DURATION_SECONDS,
  partitionAndRankRefreshedMix,
  sameSong,
} from "@/lib/feed-freshness";
import {
  contextEngine,
  applyDiscoveryDistribution,
  thompsonSamplingPolicy,
  type SessionContext,
} from "@/lib/context-engine";
import { telemetry, TrackProgressTracker } from "@/lib/telemetry";
import { tagTrackSource, getTrackSource, formatPlaybackSource } from "@/lib/rec-source";
import { initRecMetrics, recordLanguageFeatureStd, computeBatchLanguageStd } from "@/lib/rec-metrics";
import { sortByScoreWithMovieTieBreaker } from "@/lib/bandit-policy";
import { extractTasteArtists, interleaveTasteTracks } from "@/lib/autodj-taste-mix";
import { explainPick } from "@/lib/rec-reasons";
import { buildUserTasteProfile } from "@/lib/taste-profile";
import {
  enforceAutoDjRuleOfThree,
  filterFreshVoicesTracks,
  pickSurpriseTrack,
} from "@/lib/collaboration-discovery";
import { buildOfflineMix } from "@/lib/offline-mix";
import { getRecFlag } from "@/lib/rec-flags";
import { runStartupMigrations } from "@/lib/startup-migration";
import { TasteNudgeCoachmark } from "@/components/music/ui/TasteNudgeCoachmark";
import {
  consumeFirstActionRecommendationTip,
  evaluateTasteNudge,
  markTasteNudgeActed,
  markTasteNudgeDismissed,
  markTasteNudgeShown,
  type TasteNudgeTriggerReason,
} from "@/lib/taste-nudge";
import { safeStorage } from "@/lib/safe-storage";
import { GuestSignInPromptModal } from "@/components/music/ui/GuestSignInPromptModal";
import { ProfilePanel } from "@/components/music/ui/ProfilePanel";
import { FeedbackBottomSheet } from "@/components/music/ui/FeedbackBottomSheet";
import { WebFeedbackPrompt } from "@/components/music/ui/WebFeedbackPrompt";
import { shouldPromptFeedback } from "@/lib/feedback";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "MelodyMap — Your Music. Your Mood. Your Map." },
      {
        name: "description",
        content: "Stream any song for free with AI-powered recommendations that learn your taste.",
      },
    ],
  }),
  component: MusicApp,
});

function MusicApp() {
  const navigate = useNavigate();
  const runSearch = useServerFn(searchTracks);
  const runRecommend = useServerFn(recommendTracks);
  const runSongRadio = useServerFn(getSongRadio);
  const runTrending = useServerFn(getRealTrendingTracks);
  const runMoodPicks = useServerFn(moodPicks);
  const runOldSongs = useServerFn(getOldSongsTracks);
  const runMix = useServerFn(buildMix);
  const runPrewarm = useServerFn(prewarmStreams);
  const runDailyMix = useServerFn(getDailyMix);
  const runNewSongs = useServerFn(newSongs);
  const runFreshVoices = useServerFn(freshVoices);
  const runMelodyDj = useServerFn(generateMelodyDjQueue);


  const auth = useAuth();

  useEffect(() => {
    initRecMetrics();
  }, []);

  // Require login first: redirect to /auth if not signed in and not explicitly in guest mode
  useEffect(() => {
    if (!auth.ready) return;
    if (typeof window !== "undefined") {
      // Never redirect an offline user to /auth
      const isDeviceOffline = typeof navigator !== "undefined" && navigator.onLine === false;
      if (isDeviceOffline) return;

      const hash = window.location.hash;
      const search = window.location.search;
      if (hash.includes("access_token") || search.includes("code=") || search.includes("token_hash=") || search.includes("error=") || hash.includes("error=")) {
        // OAuth tokens present in URL, let auth listener process them
        return;
      }
      const isGuest = safeStorage.getItem("melodymap.guest_mode") === "true";
      const hasStored = hasStoredSession();
      if (!auth.userId && !isGuest && !hasStored) {
        void navigate({ to: "/auth", replace: true });
      }
    }
  }, [auth.ready, auth.userId, navigate]);
  const {
    hydrated,
    likes,
    dislikes,
    history,
    podcastHistory,
    playlists,
    settings,
    stats,
    logSkip,
    logComplete,
    toggleLike,
    toggleDislike,
    logPlay,
    clearHistory,
    clearPodcastHistory,
    createPlaylist,
    renamePlaylist,
    deletePlaylist,
    addToPlaylist,
    removeFromPlaylist,
    removeManyFromPlaylist,
    moveTracksToPlaylist,
    reorderPlaylist,
    updateSettings,
    resetSettings,
  } = useLibrary(auth.userId);

  // Initial feed & settings states — always empty/default on SSR to prevent hydration mismatches
  const [tab, setTab] = useState<NavTab>("foryou");
  const tabRef = useRef<NavTab>(tab);
  tabRef.current = tab;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const prevTabRef = useRef<NavTab>("foryou");
  const [tabDirection, setTabDirection] = useState<'left' | 'right'>('right');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [isOffline, setIsOffline] = useState(() => typeof navigator !== "undefined" && !navigator.onLine);
  const isOfflineRef = useRef(isOffline);
  isOfflineRef.current = isOffline;
  const exploreAutoAttemptedRef = useRef(false);

  const isDeviceOffline = useCallback(() => {
    return isOfflineRef.current || (typeof navigator !== "undefined" && navigator.onLine === false);
  }, []);

  const [message, setMessage] = useState<string | null>(null);
  const messageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [volume, setVolume] = useState(80);
  const [showSettings, setShowSettings] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showAccountSheet, setShowAccountSheet] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<"signin" | "signup" | "profile">("signin");
  const [appVersion, setAppVersion] = useState(CURRENT_APP_VERSION);
  const [updateRelease, setUpdateRelease] = useState<AppRelease | null>(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [dismissedUpdateBannerVersion, setDismissedUpdateBannerVersion] = useState<string | null>(null);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [surpriseLoading, setSurpriseLoading] = useState(false);
  const [djLoading, setDjLoading] = useState(false);
  const [showFullScreen, setShowFullScreen] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const [showEqualizer, setShowEqualizer] = useState(false);
  const [showJamModal, setShowJamModal] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const sessionStartTimeRef = useRef(Date.now());
  const hasAutoPromptedFeedbackThisSessionRef = useRef(false);
  const [showFeedbackSheet, setShowFeedbackSheet] = useState(false);
  const [feedbackManualMode, setFeedbackManualMode] = useState(false);
  const [showWebFeedbackPrompt, setShowWebFeedbackPrompt] = useState(false);
  const [tasteNudge, setTasteNudge] = useState<{ track: Track; reason: TasteNudgeTriggerReason } | null>(null);
  const tasteNudgeShownThisSessionRef = useRef(false);
  const sessionTrackCountsRef = useRef<Map<string, number>>(new Map());
  const lastRecordedPlayRef = useRef<{ id: string; at: number } | null>(null);
  const [showFloatingMini, setShowFloatingMini] = useState(false);
  const [optionsTrack, setOptionsTrack] = useState<Track | null>(null);
  const [showSleepTimer, setShowSleepTimer] = useState(false);
  const [shareTrack, setShareTrack] = useState<Track | null>(null);
  const [shareLyricSnippet, setShareLyricSnippet] = useState<string | undefined>(undefined);
  const [downloadedIds, setDownloadedIds] = useState<Set<string>>(new Set());
  const [downloadedTracks, setDownloadedTracks] = useState<Track[]>([]);
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(new Set());
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [deleteConfirmTrack, setDeleteConfirmTrack] = useState<Track | null>(null);
  const [activeDownloadTrack, setActiveDownloadTrack] = useState<{ track: Track; isDone?: boolean } | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [prevVolume, setPrevVolume] = useState(80);
  // Playlist creation dialog state
  const [createPlaylistTrack, setCreatePlaylistTrack] = useState<Track | null>(null);
  const [guestPromptOpen, setGuestPromptOpen] = useState(false);
  const [guestPromptDetails, setGuestPromptDetails] = useState<{ title?: string; description?: string }>({});
  const [podcastTargetShow, setPodcastTargetShow] = useState<{ id?: string | undefined; title?: string | undefined } | null>(null);
  // Undo support for playlist track removal
  const undoRef = useRef<{ timeout: ReturnType<typeof setTimeout>; restore: () => void } | null>(null);
  const [undoLabel, setUndoLabel] = useState<string | null>(null);

  const showToast = useCallback(
    (
      msg: string,
      durationMs = 3500,
      action?: { label: string; onAction: () => void },
    ) => {
      if (messageTimerRef.current) {
        clearTimeout(messageTimerRef.current);
        messageTimerRef.current = null;
      }
      if (undoRef.current) {
        clearTimeout(undoRef.current.timeout);
        undoRef.current = null;
      }
      setMessage(msg);
      if (action) {
        setUndoLabel(action.label);
        undoRef.current = {
          timeout: setTimeout(() => {
            setUndoLabel(null);
            setMessage(null);
            undoRef.current = null;
          }, durationMs),
          restore: action.onAction,
        };
      } else {
        setUndoLabel(null);
        messageTimerRef.current = setTimeout(() => {
          setMessage(null);
          messageTimerRef.current = null;
        }, durationMs);
      }
    },
    [],
  );

  const likedIds = useMemo(() => new Set(likes.map((t) => t.id)), [likes]);
  const dislikedIds = useMemo(() => new Set(dislikes.map((t) => t.id)), [dislikes]);
  const dislikedIdsRef = useRef(dislikedIds);
  dislikedIdsRef.current = dislikedIds;
  const likedIdsRef = useRef(likedIds);
  likedIdsRef.current = likedIds;
  const likesRef = useRef(likes);
  likesRef.current = likes;
  const downloadedIdsRef = useRef(downloadedIds);
  downloadedIdsRef.current = downloadedIds;

  const progressTrackerRef = useRef(new TrackProgressTracker());
  const sessionCompletionsRef = useRef<number>(0);
  const sessionSkipsRef = useRef<number>(0);

  const startMoodQueueRef = useRef<((tracks: Track[], startIndex: number, source: string) => void) | null>(null);
  const queueFeedBridgeRef = useRef<QueueFeedBridge>({
    getOtherSectionTracks: () => [],
    getSessionContext: () => ({
      hourOfDay: new Date().getHours(),
      discoveryPercent: 50,
      recentHistory: [],
      stats: {},
      sessionCompletions: 0,
      sessionSkips: 0,
      familiarArtists: new Set<string>(),
      activeMood: null,
      downloadedTracks: [],
      downloadedIds: new Set<string>(),
      likedTracks: [],
      likedIds: new Set<string>(),
      dislikedTracks: [],
      dislikedIds: new Set<string>(),
      penalizedArtists: [],
      preferredLanguages: [],
    }),
    applyFeedFilters: (pool) => pool,
    markFeedDisplayed: () => {},
    previouslyDisplayedIdsRef: { current: new Set<string>() },
    displayedTracksRef: { current: [] },
    activeMood: null,
    selectedMood: null,
  });

  const {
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
    handleRefreshQueue,
  } = useQueueManager({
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
    feedBridgeRef: queueFeedBridgeRef,
  });

  const {
    recs,
    setRecs,
    offlineMix,
    trendingList,
    setTrendingList,
    oldSongsList,
    setOldSongsList,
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
    getSessionContext,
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
  } = useHomeFeeds({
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
  });

  const recsRef = useRef<Track[]>([]);
  recsRef.current = recs;

  queueFeedBridgeRef.current = {
    getOtherSectionTracks,
    getSessionContext,
    applyFeedFilters,
    markFeedDisplayed,
    previouslyDisplayedIdsRef,
    displayedTracksRef,
    activeMood,
    selectedMood,
  };

  const markTasteDirty = useCallback(() => {
    setDailyMixDirty(true);
    setMadeForYouDirty(true);
    setQueueDirty(true);
  }, [setDailyMixDirty, setMadeForYouDirty, setQueueDirty]);

  const { pullToRefreshProps, isPulling } = usePullToRefresh({
    onRefresh: async () => {
      try {
        if (tab === "explore") {
          await loadExploreFeeds(Date.now());
        } else {
          await loadHomeFeeds(undefined, Date.now());
        }
      } catch (e) {
        console.error("Error refreshing:", e);
      }
    },
  });

  const replayTracks = useMemo(() => replayMix(stats), [stats]);
  const visibleMix = useMemo(
    () => (mix === "replay" ? replayTracks : mixTracks[mix] ?? []),
    [mix, replayTracks, mixTracks],
  );
  const [currentPlaybackSource, setCurrentPlaybackSource] = useState<string | undefined>();
  const activePlaybackSource = useMemo(() => {
    const source = (current ? getTrackSource(current.id) : undefined) || currentPlaybackSource;
    return formatPlaybackSource(source, current, tab);
  }, [current, currentPlaybackSource, tab]);
  const canPrev = queue.length > 0;
  const canNext = queue.length > 0 || recs.length > 0 || trendingList.length > 0 || oldSongsList.length > 0;

  const hasSwitchedOfflineOnStartupRef = useRef(false);

  // Consolidated network online/offline event detection
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleOnline = () => {
      isOfflineRef.current = false;
      setIsOffline(false);
      exploreAutoAttemptedRef.current = false;
      showToast("Back online — live recommendations restored", 3500);
    };

    const handleOffline = () => {
      isOfflineRef.current = true;
      setIsOffline(true);
      showToast("You are offline — downloaded songs are available", 4000);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [showToast]);

  // Background In-App APK update check (Option B): runs on startup and whenever app returns to foreground
  useEffect(() => {
    let active = true;
    let appStateHandle: { remove: () => void } | null = null;

    void getCurrentAppVersion().then((v) => {
      if (active) setAppVersion(v);
    });

    const triggerBackgroundUpdateCheck = () => {
      if (!active || isDeviceOffline()) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      void checkForAppUpdate({ force: false }).then((res) => {
        if (active && res.isUpdateAvailable && res.latestRelease) {
          setUpdateRelease(res.latestRelease);
          setDismissedUpdateBannerVersion((prev) =>
            prev === res.latestRelease?.version ? prev : null,
          );
          setShowUpdateModal(true);
        }
      });
    };

    const timer = setTimeout(triggerBackgroundUpdateCheck, 1500);

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        triggerBackgroundUpdateCheck();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }

    if (Capacitor.isNativePlatform()) {
      App.addListener("appStateChange", ({ isActive }) => {
        if (isActive) {
          triggerBackgroundUpdateCheck();
        }
      })
        .then((handle) => {
          appStateHandle = handle;
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      clearTimeout(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      appStateHandle?.remove();
    };
  }, [isDeviceOffline]);

  const handleOpenInstallApp = useCallback(() => {
    const rel = updateRelease || getDirectApkRelease();
    setUpdateRelease(rel);
    setShowUpdateModal(true);
  }, [updateRelease]);

  // Refresh downloads on mount & hydrate context engine
  useEffect(() => {
    contextEngine.loadFromStorage();
    void listDownloads().then((items: DownloadInfo[]) => {
      const ids = new Set(items.map((t: DownloadInfo) => t.track.id));
      setDownloadedIds(ids);
      const tracks = items.map((t: DownloadInfo) => t.track);
      setDownloadedTracks(tracks);

      // On offline startup, show downloaded songs if any are available
      if (
        !hasSwitchedOfflineOnStartupRef.current &&
        typeof navigator !== "undefined" &&
        navigator.onLine === false
      ) {
        hasSwitchedOfflineOnStartupRef.current = true;
        if (tracks.length > 0) {
          setTab("downloads");
          setMessage("Offline mode: showing your downloaded songs");
          setTimeout(() => setMessage(null), 4000);
        } else {
          setMessage("You are offline. Connect to internet to stream music.");
          setTimeout(() => setMessage(null), 4000);
        }
      }
    });
  }, []);

  // Show language & artist onboarding for new users / accounts without song language preferences
  useEffect(() => {
    if (!hydrated) return;
    const onboarded = safeStorage.getItem("melodymap.onboarded.v1");
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!onboarded && settings.languages.length === 0) {
      timer = setTimeout(() => {
        setShowOnboarding(true);
      }, 600);
    }
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [hydrated, settings.languages.length]);

function getPodcastResumePosition(trackId: string): number {
  if (typeof window === "undefined" || !trackId) return 0;
  try {
    const raw = safeStorage.getItem("melodymap.podcast_positions.v1");
    if (!raw) return 0;
    const map = JSON.parse(raw);
    return typeof map[trackId] === "number" ? map[trackId] : 0;
  } catch {
    return 0;
  }
}

function savePodcastResumePosition(trackId: string, pos: number) {
  if (typeof window === "undefined" || !trackId || pos < 5) return;
  try {
    const raw = safeStorage.getItem("melodymap.podcast_positions.v1");
    const map = raw ? JSON.parse(raw) : {};
    map[trackId] = Math.floor(pos);
    safeStorage.setItem("melodymap.podcast_positions.v1", JSON.stringify(map));
  } catch {}
}

  const handleDownload = async (track: Track) => {
    const dur = parseDurationSeconds(track.duration);

    // 1. Refuse tracks > 2 hours
    if (dur > 7200) {
      setMessage("Files over 2 hours cannot be downloaded for offline use");
      setTimeout(() => setMessage(null), 3500);
      return;
    }

    // 2. For episodes between 20 min and 2 hours, stream directly to disk if supported
    if (dur > 1200) {
      if (typeof window !== "undefined" && "showSaveFilePicker" in window) {
        try {
          setDownloadingIds((prev) => new Set([...prev, track.id]));
          setMessage(`Saving "${track.title}" to disk...`);
          const handle = await (window as any).showSaveFilePicker({
            suggestedName: `${track.title.replace(/[/\\?%*:|"<>]/g, "_")}.m4a`,
            types: [
              {
                description: "Audio File",
                accept: { "audio/mp4": [".m4a", ".mp4", ".aac"] },
              },
            ],
          });
          const writable = await handle.createWritable();
          const res = await fetch(`/api/stream/${encodeURIComponent(track.id)}`);
          if (!res.ok || !res.body) throw new Error("Download stream failed");
          await res.body.pipeTo(writable);
          setMessage(`Saved "${track.title}" to disk`);
        } catch (err: any) {
          if (err?.name !== "AbortError") {
            setMessage("Failed to save audio file to disk");
          }
        } finally {
          setDownloadingIds((prev) => {
            const next = new Set(prev);
            next.delete(track.id);
            return next;
          });
          setTimeout(() => setMessage(null), 3500);
        }
        return;
      } else {
        setMessage("Episodes over 20 minutes cannot be saved to browser storage");
        setTimeout(() => setMessage(null), 3500);
        return;
      }
    }

    // Standard download -> saved to IndexedDB for in-app offline play AND triggered to save to phone/disk
    setDownloadingIds((prev) => new Set([...prev, track.id]));
    setDownloadProgress((prev) => ({ ...prev, [track.id]: 10 }));
    setActiveDownloadTrack({ track, isDone: false });
    try {
      let res: Response | null = null;

      // 1. Fast Direct Path: If the track has a direct full-length CDN source (JioSaavn, Audius, Jamendo, Archive, Podcast),
      // fetch directly from CDN — connects in 50ms without server proxy bottleneck.
      if (track.previewUrl && hasFullLengthDirectSource(track.id)) {
        try {
          const directRes = await fetch(track.previewUrl);
          if (directRes.ok) {
            res = directRes;
          }
        } catch (directErr) {
          console.warn("[MelodyMap] Direct previewUrl download attempt failed, falling back to proxy", directErr);
        }
      }

      // 2. Stream proxy path: Used when direct URL is absent or failed (guarantees full resolution and fallback chain)
      if (!res) {
        try {
          const proxyRes = await fetch(`/api/stream/${encodeURIComponent(track.id)}`);
          if (proxyRes.ok) {
            res = proxyRes;
          }
        } catch (proxyErr) {
          console.warn("[MelodyMap] Stream proxy download attempt failed", proxyErr);
        }
      }

      // 3. Last fallback: Check direct previewUrl if not already tried
      if (!res && track.previewUrl && hasFullLengthDirectSource(track.id)) {
        try {
          const directRes = await fetch(track.previewUrl);
          if (directRes.ok) {
            res = directRes;
          }
        } catch {}
      }

      if (!res || !res.ok) throw new Error("Download failed");

      let blob: Blob;
      const contentLength = res.headers.get("content-length");
      const totalBytes = contentLength ? parseInt(contentLength, 10) : 0;

      if (res.body) {
        const reader = res.body.getReader();
        const chunks: BlobPart[] = [];
        let receivedBytes = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value as unknown as BlobPart);
            receivedBytes += value.length;
            const pct =
              totalBytes > 0
                ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100))
                : Math.min(95, 10 + Math.round((receivedBytes / (4 * 1024 * 1024)) * 85));
            setDownloadProgress((prev) => ({ ...prev, [track.id]: pct }));
          }
        }
        blob = new Blob(chunks, { type: res.headers.get("content-type") || "audio/mp4" });
      } else {
        blob = await res.blob();
      }

      if (blob.size < 50 * 1024) {
        throw new Error("Downloaded audio file is incomplete");
      }

      let imgBlob: Blob | undefined;
      if (track.thumbnail && track.thumbnail.startsWith("http")) {
        try {
          const imgRes = await fetch(track.thumbnail);
          if (imgRes.ok) imgBlob = await imgRes.blob();
        } catch {}
      }

      // 1. Save to in-app offline storage (IndexedDB)
      await saveDownload(track, blob, imgBlob);
      setDownloadedIds((prev) => new Set([...prev, track.id]));
      setDownloadedTracks((prev) => {
        if (prev.some((t) => t.id === track.id)) return prev;
        return [track, ...prev];
      });

      // 2. Trigger direct file download to device storage (.m4a/.mp3)
      try {
        const safeFileName = `${(track.title || "Song").replace(/[/\\?%*:|"<>]/g, "_")} - ${(track.artist || "MelodyMap").replace(/[/\\?%*:|"<>]/g, "_")}.m4a`;
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = safeFileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
      } catch (saveErr) {
        console.warn("[MelodyMap] Disk save failed, in-app offline saved successfully", saveErr);
      }

      setDownloadProgress((prev) => ({ ...prev, [track.id]: 100 }));
      setActiveDownloadTrack({ track, isDone: true });
      setTimeout(() => {
        setActiveDownloadTrack((curr) => (curr?.track.id === track.id ? null : curr));
      }, 3000);

      if (!isPodcastTrack(track)) {
        const ctx = getSessionContext();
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
        markTasteDirty();
      }

      const showRecTip =
        !isPodcastTrack(track) &&
        consumeFirstActionRecommendationTip(likes.length + downloadedTracks.length + 1);
      setMessage(
        showRecTip
          ? `Downloaded "${track.title}" — favorites also boost future recommendations!`
          : `Downloaded "${track.title}" to storage & offline library`,
      );
    } catch (err) {
      console.warn("[MelodyMap] handleDownload failed:", err);
      setActiveDownloadTrack(null);
      setMessage(`Failed to download "${track.title || "song"}" — please check connection`);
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
      setTimeout(() => setMessage(null), 3000);
    }
  };

  const handleRemoveDownload = async (track: Track) => {
    await removeDownload(track.id);
    setDownloadedIds((prev) => {
      const next = new Set(prev);
      next.delete(track.id);
      return next;
    });
    setDownloadedTracks((prev) => prev.filter((t) => t.id !== track.id));
    if (!isPodcastTrack(track)) {
      markTasteDirty();
    }
    setMessage(`Removed offline copy of "${track.title}"`);
    setTimeout(() => setMessage(null), 3000);
  };

  const consecutiveErrorsRef = useRef<number>(0);
  const lastErrorTimeRef = useRef<number>(0);
  const triedAlternativesRef = useRef<Map<string, number>>(new Map());
  const sleepTimerHaltedRef = useRef<boolean>(false);
  const jamRef = useRef<ReturnType<typeof useJamSession> | null>(null);

  // --- Player ---
  const player = useAudioPlayer({
    onSponsorBlockSkipped: (category) => {
      const label = category === "sponsor" ? "Sponsor pitch" : category === "intro" ? "Intro" : category === "outro" ? "Outro" : category;
      setMessage(`SponsorBlock: Skipped ${label}`);
      setTimeout(() => setMessage(null), 3000);
    },
    getNextTrack: () => {
      if (sleepTimerService.isExpired() || sleepTimerHaltedRef.current || sleepTimerService.isStopAtTrackEnd()) {
        return undefined;
      }

      if (repeatModeRef.current === "one") {
        const cur = currentRef.current;
        if (cur) return { id: cur.id, previewUrl: cur.previewUrl, title: cur.title, artist: cur.artist };
      }
      const q = queueRef.current;
      const i = indexRef.current;
      const loopMode = repeatModeRef.current === "all";
      const nextIdx = findNextValidTrackIndex(q, i, loopMode);
      if (nextIdx !== -1) {
        const next = q[nextIdx];
        if (next) {
          return { id: next.id, previewUrl: next.previewUrl, title: next.title, artist: next.artist };
        }
      }
      return undefined;
    },
    onEnded: (autoAdvanced = false) => {
      if (sleepTimerService.isStopAtTrackEnd()) {
        sleepTimerHaltedRef.current = true;
        sleepTimerService.triggerExpire();
        player.pause();
        return;
      }
      if (sleepTimerService.isExpired() || sleepTimerHaltedRef.current) {
        player.pause();
        return;
      }

      const track = currentRef.current;
      if (track) {
        logComplete(track);
        if (!isPodcastTrack(track)) {
          contextEngine.recordCompletion(track, previousTrackRef.current);
          previousTrackRef.current = track;
          sessionCompletionsRef.current += 1;
          const ctx = getSessionContext();
          const event = telemetry.logEvent({
            trackId: track.id,
            artist: track.artist,
            title: track.title,
            eventType: "COMPLETED",
            positionSeconds: player.duration || player.position,
            durationSeconds: player.duration || player.position,
            fractionPlayed: 1.0,
            timestamp: Date.now(),
            context: {
            hourOfDay: ctx.hourOfDay,
            discoverySetting: ctx.discoveryPercent,
            source: getTrackSource(track.id),
          },
          });
          thompsonSamplingPolicy.recordFeedback(event, ctx);
        }
      }

      // Repeat One Mode: replay current song
      if (repeatModeRef.current === "one" && track) {
        if (!isPodcastTrack(track)) {
          const ctx = getSessionContext();
          const replayEv = telemetry.logEvent({
            trackId: track.id,
            artist: track.artist,
            title: track.title,
            eventType: "REPLAYED",
            positionSeconds: 0,
            durationSeconds: player.duration,
            fractionPlayed: 0,
            timestamp: Date.now(),
            context: {
            hourOfDay: ctx.hourOfDay,
            discoverySetting: ctx.discoveryPercent,
            source: getTrackSource(track.id),
          },
          });
          thompsonSamplingPolicy.recordFeedback(replayEv, ctx);
        }
        if (!autoAdvanced) {
          player.seek(0);
          player.play();
        }
        return;
      }

      const q = queueRef.current;
      const i = indexRef.current;
      const loopMode = repeatModeRef.current === "all";
      const nextIdx = findNextValidTrackIndex(q, i, loopMode);

      if (nextIdx !== -1) {
        indexRef.current = nextIdx;
        setIndex(nextIdx);
        const nextTrack = q[nextIdx];
        if (nextTrack) {
          progressTrackerRef.current.reset(nextTrack.id);
          loadedTrackIdRef.current = nextTrack.id;
          if (!autoAdvanced) {
            player.seek(0);
            void load(nextTrack.id, nextTrack.previewUrl, 0, nextTrack.title, nextTrack.artist);
          }
        }
        // Proactively extend upcoming songs before reaching the end
        if (continuousRef.current && nextIdx + 3 >= q.length) {
          void extendQueue();
        }
        return;
      }

      if (continuousRef.current) {
        void extendQueue().then((added) => {
          if (added && added.length > 0) {
            const firstTrack = added[0];
            if (firstTrack) {
              setQueue((prev) => {
                const targetIdx = prev.findIndex((t) => t.id === firstTrack.id);
                if (targetIdx !== -1) {
                  indexRef.current = targetIdx;
                  setIndex(targetIdx);
                  progressTrackerRef.current.reset(firstTrack.id);
                  loadedTrackIdRef.current = firstTrack.id;
                  void load(firstTrack.id, firstTrack.previewUrl, 0, firstTrack.title, firstTrack.artist);
                }
                return prev;
              });
              return;
            }
          }
          if (repeatModeRef.current === "all") {
            const updated = queueRef.current;
            const loopIdx = findNextValidTrackIndex(updated, -1, false);
            if (loopIdx !== -1) {
              indexRef.current = loopIdx;
              setIndex(loopIdx);
              const loopTrack = updated[loopIdx];
              if (loopTrack) {
                player.seek(0);
                progressTrackerRef.current.reset(loopTrack.id);
                loadedTrackIdRef.current = loopTrack.id;
                void load(loopTrack.id, loopTrack.previewUrl, 0, loopTrack.title, loopTrack.artist);
              }
            } else {
              player.pause();
            }
          } else {
            // Queue genuinely exhausted and repeat is disabled: stop cleanly
            player.pause();
          }
        });
        return;
      }

      player.pause();
    },
    onError: async (msg, details) => {
      if (sleepTimerService.isExpired() || sleepTimerHaltedRef.current) {
        player.pause();
        return;
      }

      console.warn("[Player] Stream notice:", msg, details);
      const track = currentRef.current;

      // 1. Safe offline fallback: if this exact track is downloaded in offline storage, play its local Blob!
      if (track) {
        const isDownloaded = await hasDownload(track.id);
        if (isDownloaded) {
          void load(track.id, undefined, 0, track.title, track.artist);
          setMessage(`Playing "${track.title}" from downloads`);
          setTimeout(() => setMessage(null), 3500);
          return;
        }
      }

      // 2. Check if the problem is OFFLINE / network disconnection
      const isOfflineNow =
        details?.isOffline === true ||
        details?.code === "OFFLINE" ||
        isDeviceOffline();

      if (isOfflineNow) {
        if (!isOfflineRef.current) {
          isOfflineRef.current = true;
          setIsOffline(true);
        }
        player.pause();
        // NEVER skip to the next song when offline! Keep the current song active.
        if (downloadedTracks.length > 0) {
          showToast(
            "You're offline. Tap Downloads to listen to your saved songs.",
            6000,
            { label: "Downloads", onAction: () => setTab("downloads") },
          );
        } else {
          showToast(
            "You're offline. Check your internet connection.",
            6000,
            {
              label: "Retry",
              onAction: () => {
                if (track) playSong(track, queueRef.current, getTrackSource(track.id));
              },
            },
          );
        }
        return;
      }

      // 3. Multi-Provider Fallback (only when online):
      // If the current provider audio source fails, try an available alternative source
      // for the SAME logical song before skipping to a different track.
      if (track && track.availableAlternatives && track.availableAlternatives.length > 0) {
        const triedCount = triedAlternativesRef.current.get(track.id) || 0;
        if (triedCount < track.availableAlternatives.length) {
          const altSource = track.availableAlternatives[triedCount];
          triedAlternativesRef.current.set(track.id, triedCount + 1);
          if (altSource && altSource.url && altSource.type !== "preview") {
            setMessage(`Switching source (${altSource.provider})...`);
            setTimeout(() => setMessage(null), 2500);
            void load(track.id, altSource.url, player.position || 0, track.title, track.artist);
            return;
          }
        }
      }

      // 4. Rate-limiting or transient connection backoff
      if (
        details?.code === "TIMEOUT" ||
        details?.code === "RECONNECT_FAILED" ||
        (msg && (msg.toLowerCase().includes("retry") || msg.toLowerCase().includes("tap play")))
      ) {
        player.pause();
        setMessage(msg || "Stream connection timed out. Tap play to retry.");
        setTimeout(() => setMessage(null), 4000);
        return;
      }

      // 5. Track consecutive track failures to prevent infinite skip loops
      const now = Date.now();
      if (now - lastErrorTimeRef.current < 60_000) {
        consecutiveErrorsRef.current += 1;
      } else {
        consecutiveErrorsRef.current = 1;
      }
      lastErrorTimeRef.current = now;

      if (consecutiveErrorsRef.current >= 4) {
        player.pause();
        setMessage("Playback stopped — several tracks failed to stream");
        setTimeout(() => setMessage(null), 5000);
        return;
      }

      // 6. Display EXACT problem for genuine track errors (never a generic catch-all)
      const exactProblem =
        details?.code === "DECODE_ERROR"
          ? "Audio format decode error. Skipping to next track..."
          : details?.code === "SRC_NOT_SUPPORTED"
          ? "Audio source unavailable for this track. Skipping to next track..."
          : details?.code === "NETWORK_ERROR"
          ? "Network error during stream. Skipping to next track..."
          : msg || "Audio playback error. Skipping to next track...";

      showToast(exactProblem, 3500);
      setTimeout(() => {
        // Only advance to next track if device is confirmed online
        if (!isDeviceOffline()) {
          goNext();
        }
      }, 1500);
    },
  });

  const { load, cue, setVolume: applyVolume, play, pause } = player;

  // Granular playback telemetry milestones (PLAY_START, PLAY_10S, PLAY_25S, PLAY_50_PERCENT, PLAY_85_PERCENT)
  useEffect(() => {
    const track = current;
    if (!track || !player.isPlaying) return;

    const milestones = progressTrackerRef.current.checkProgress(track, player.position, player.duration);
    if (milestones.length > 0 && !isPodcastTrack(track)) {
      const ctx = getSessionContext();
      for (const milestone of milestones) {
        const frac = player.duration > 0 ? player.position / player.duration : 0;
        const event = telemetry.logEvent({
          trackId: track.id,
          artist: track.artist,
          title: track.title,
          eventType: milestone,
          positionSeconds: player.position,
          durationSeconds: player.duration,
          fractionPlayed: frac,
          timestamp: Date.now(),
          context: {
            hourOfDay: ctx.hourOfDay,
            discoverySetting: ctx.discoveryPercent,
            source: getTrackSource(track.id),
          },
        });
        thompsonSamplingPolicy.recordFeedback(event, ctx);
      }
    }
  }, [current, player.isPlaying, player.position, player.duration, getSessionContext]);

  const hasTasteNudgeBlockingOverlay = Boolean(
    showOnboarding ||
      guestPromptOpen ||
      showFullScreen ||
      showSettings ||
      showAuthModal ||
      showFeedbackSheet ||
      showWebFeedbackPrompt ||
      showQueue ||
      showLyrics ||
      showEqualizer ||
      showJamModal ||
      showUpdateModal ||
      showAccountSheet ||
      showSleepTimer ||
      showShortcuts,
  );

  // Track unique & repeated song plays for Taste Nudge eligibility
  useEffect(() => {
    if (!current?.id || !player.isPlaying) return;
    if (lastRecordedPlayRef.current?.id === current.id) return;
    const prevCount = sessionTrackCountsRef.current.get(current.id) ?? 0;
    sessionTrackCountsRef.current.set(current.id, prevCount + 1);
    lastRecordedPlayRef.current = { id: current.id, at: Date.now() };
  }, [current?.id, player.isPlaying]);

  // Dismiss coachmark immediately if blocking overlay opens, track changes, or track is saved
  useEffect(() => {
    if (!tasteNudge) return;
    const stillSameTrack = current?.id === tasteNudge.track.id;
    const alreadySavedBoth =
      isTrackLiked(tasteNudge.track, likedIds, likes) && downloadedIds.has(tasteNudge.track.id);
    if (hasTasteNudgeBlockingOverlay || !stillSameTrack || alreadySavedBoth) {
      setTasteNudge(null);
    }
  }, [tasteNudge, hasTasteNudgeBlockingOverlay, current?.id, likedIds, likes, downloadedIds]);

  // Evaluate Option A Taste Nudge eligibility during playback
  useEffect(() => {
    if (!current || !player.isPlaying || tasteNudge || tasteNudgeShownThisSessionRef.current) return;

    const decision = evaluateTasteNudge({
      trackId: current.id,
      isPodcast: isPodcastTrack(current),
      isPlaying: player.isPlaying,
      isTrackLiked: isTrackLiked(current, likedIds, likes),
      isTrackDownloaded: downloadedIds.has(current.id),
      positionSeconds: player.position,
      durationSeconds: player.duration,
      trackPlayCount: sessionTrackCountsRef.current.get(current.id) ?? 1,
      sessionTracksPlayed: sessionTrackCountsRef.current.size,
      likesCount: likes.length,
      downloadsCount: downloadedTracks.length,
      shownThisSession: tasteNudgeShownThisSessionRef.current,
      hasBlockingOverlay: hasTasteNudgeBlockingOverlay,
    });

    if (decision.shouldShow && decision.reason) {
      tasteNudgeShownThisSessionRef.current = true;
      markTasteNudgeShown();
      setTasteNudge({ track: current, reason: decision.reason });
    }
  }, [
    current,
    player.isPlaying,
    player.position,
    player.duration,
    tasteNudge,
    likedIds,
    likes,
    downloadedIds,
    downloadedTracks.length,
    hasTasteNudgeBlockingOverlay,
  ]);

  // Listen to sleep timer expiry to stop playback and display toast message
  useEffect(() => {
    const unsub = sleepTimerService.onExpire(() => {
      sleepTimerHaltedRef.current = true;
      player.pause();
      setMessage("Sleep timer ended — playback stopped.");
      setTimeout(() => setMessage(null), 5000);
    });
    return unsub;
  }, [player]);

  const togglePlay = useCallback(() => {
    if (!current) return;
    if (player.isPlaying) {
      jamRef.current?.notifyPause(player.position);
      pause();
    } else {
      sleepTimerHaltedRef.current = false;
      sleepTimerService.resetExpired();
      jamRef.current?.notifyPlay(player.position);
      play();
    }
  }, [current, player.isPlaying, player.position, pause, play]);

  const toggleMute = useCallback(() => {
    if (isMuted) {
      setVolume(prevVolume);
      applyVolume(prevVolume);
      setIsMuted(false);
    } else {
      setPrevVolume(volume);
      setVolume(0);
      applyVolume(0);
      setIsMuted(true);
    }
  }, [isMuted, volume, prevVolume, applyVolume]);

  const loadedTrackIdRef = useRef<string | null>(null);

  const commitAndPlayTrack = useCallback(
    (track: Track, surroundingQueue?: Track[], source?: string) => {
      if (!track?.id) return;
      sleepTimerHaltedRef.current = false;
      sleepTimerService.resetExpired();

      if (source) {
        setCurrentPlaybackSource(source);
        tagTrackSource([track], source);
        if (surroundingQueue && surroundingQueue.length > 0) {
          tagTrackSource(surroundingQueue, source);
        }
      } else if (!getTrackSource(track.id)) {
        const curTab = tabRef.current;
        const fallbackSource =
          curTab === "search"
            ? "search"
            : curTab === "library" || curTab === "likes" || curTab === "downloads"
              ? (curTab === "likes" ? "likes" : curTab === "downloads" ? "downloads" : "library")
              : curTab === "history"
                ? "history"
                : curTab === "playlists"
                  ? "playlist"
                  : curTab === "languages"
                    ? "languages"
                    : undefined;
        if (fallbackSource) {
          setCurrentPlaybackSource(fallbackSource);
          tagTrackSource([track], fallbackSource);
          if (surroundingQueue && surroundingQueue.length > 0) {
            tagTrackSource(surroundingQueue, fallbackSource);
          }
        }
      } else {
        const existingSource = getTrackSource(track.id);
        if (existingSource) setCurrentPlaybackSource(existingSource);
      }

      // Hard rule: music tracks known to exceed 10 minutes (600s) cannot enter single-track playback.
      // Unknown durations (0 / empty / loading) are permitted so streaming can resolve metadata on load.
      if (!isPodcastTrack(track)) {
        const durSecs =
          typeof track.durationSeconds === "number" && Number.isFinite(track.durationSeconds) && track.durationSeconds > 0
            ? (track.durationSeconds >= 10000
                ? Math.floor(track.durationSeconds / 1000)
                : Math.floor(track.durationSeconds))
            : parseDurationSeconds(track.duration ?? undefined);
        if (durSecs > MAX_TRACK_DURATION_SECONDS) {
          showToast("Track duration exceeds 10 minutes", 3000);
          return;
        }
      }

      // 1. Reset progress and seek position for clean single-track start
      player.seek(0);
      progressTrackerRef.current.reset(track.id);
      currentRef.current = track;
      autoDjPageRef.current = 1;
      const prevPlayCount = sessionTrackCountsRef.current.get(track.id) ?? 0;
      sessionTrackCountsRef.current.set(track.id, prevPlayCount + 1);
      lastRecordedPlayRef.current = { id: track.id, at: Date.now() };

      // 2. Set up queue of independent tracks
      if (surroundingQueue && surroundingQueue.length > 0) {
        const cleanSurrounding = dedupeTracks(surroundingQueue);
        const targetIdx = cleanSurrounding.findIndex((t) => t.id === track.id || sameSong(t, track));
        if (targetIdx !== -1) {
          setQueue(cleanSurrounding);
          setIndex(targetIdx);
          indexRef.current = targetIdx;
        } else {
          const newQueue = [track, ...cleanSurrounding.filter((t) => t.id !== track.id && !sameSong(t, track))];
          setQueue(newQueue);
          setIndex(0);
          indexRef.current = 0;
        }
      } else {
        const curQ = queueRef.current;
        const existingIdx = curQ.findIndex((t) => t.id === track.id || sameSong(t, track));
        if (existingIdx !== -1) {
          setIndex(existingIdx);
          indexRef.current = existingIdx;
        } else {
          // Keep only subsequent unplayed tracks, deduplicated against track
          const unplayedUpcoming = curQ.slice(indexRef.current + 1).filter((t) => t.id !== track.id && !sameSong(t, track));
          setQueue([track, ...unplayedUpcoming]);
          setIndex(0);
          indexRef.current = 0;
        }
      }

      // 3. Mark active track and synchronously load & play ONLY this track
      loadedTrackIdRef.current = track.id;
      void load(track.id, track.previewUrl, 0, track.title, track.artist);
      jamRef.current?.notifyPlay(0, track);

      // 4. Auto-populate upcoming queue with similar songs when online
      if (continuousRef.current && !isDeviceOffline()) {
        setTimeout(() => {
          if (!isDeviceOffline() && queueRef.current.length <= 2) {
            void extendQueueRef.current?.();
          }
        }, 400);
      }
    },
    [load, player, isDeviceOffline, showToast],
  );

  /**
   * Explicit Single-Track Playback:
   * Sets the given track as the strictly active current song, updates the queue of
   * individual tracks, resets seek/progress to 0, resets telemetry progress tracking,
   * and loads & plays only that track. When offline, verifies local download availability
   * before mutating the active queue so playing downloaded songs are never interrupted.
   */
  const playSong = useCallback(
    (track: Track, surroundingQueue?: Track[], source?: string) => {
      if (!track?.id) return;

      if (isDeviceOffline() && !downloadedIdsRef.current.has(track.id)) {
        void hasDownload(track.id).then((isDownloaded) => {
          if (isDownloaded) {
            commitAndPlayTrack(track, surroundingQueue, source);
          } else {
            showToast(
              "You're offline. This song isn't downloaded.",
              4500,
              downloadedTracks.length > 0
                ? { label: "Downloads", onAction: () => setTab("downloads") }
                : undefined,
            );
          }
        });
        return;
      }

      commitAndPlayTrack(track, surroundingQueue, source);
    },
    [commitAndPlayTrack, downloadedTracks.length, isDeviceOffline, showToast],
  );

  const startQueue = useCallback(
    (tracks: Track[], startIndex = 0, source?: string) => {
      if (tracks.length === 0) return;
      const target = tracks[startIndex] || tracks[0];
      if (target) {
        if (source) {
          setCurrentPlaybackSource(source);
          tagTrackSource(tracks, source);
        }
        playSong(target, tracks, source);
      }
    },
    [playSong],
  );
  startMoodQueueRef.current = startQueue;

  const handleStartSongRadio = useCallback(
    async (track: Track) => {
      if (isDeviceOffline()) {
        showToast("You're offline. Connect to internet to start Song Radio.", 3500);
        return;
      }
      setMessage(`Starting ${track.title} radio...`);
      try {
        const res = await getSongRadio({
          data: {
            videoId: track.id,
            title: track.title,
            artist: track.artist,
            album: track.album,
            languages: settings.languages,
            limit: 25,
          },
        });
        const radioTracks = (res.tracks ?? []) as Track[];
        const filteredRadio = radioTracks.filter(
          (t) => t.id !== track.id && isOriginalSong(t) && hasPlayableDuration(t),
        );
        const newQueue = [track, ...filteredRadio];
        startQueue(newQueue, 0, "autodj-radio");
        showToast(`Started Radio for "${track.title}" (${newQueue.length} songs)`, 3500);
      } catch (err) {
        console.error("Failed to start song radio:", err);
        showToast(`Could not start radio for "${track.title}"`, 3500);
      }
    },
    [settings.languages, startQueue, isDeviceOffline, showToast],
  );

  const handleSurpriseMe = useCallback(async () => {
    if (surpriseLoading) return;
    if (isDeviceOffline()) {
      if (downloadedTracks.length > 0) {
        const pickedIdx = Math.floor(Math.random() * downloadedTracks.length);
        const picked = downloadedTracks[pickedIdx]!;
        startQueue(downloadedTracks, pickedIdx, "downloads");
        showToast(`🎲 Playing offline download: "${picked.title}"`, 3500);
      } else {
        showToast("You're offline. Connect to internet for Serendipity.", 3500);
      }
      return;
    }
    setSurpriseLoading(true);
    try {
      const allPlayedArtists = new Set<string>();
      history.forEach((h) => {
        if (h.artist) allPlayedArtists.add(h.artist);
      });
      likes.forEach((l) => {
        if (l.artist) allPlayedArtists.add(l.artist);
      });
      downloadedTracks.forEach((d) => {
        if (d.artist) allPlayedArtists.add(d.artist);
      });
      Object.values(stats || {}).forEach((s) => {
        if (s?.track?.artist) allPlayedArtists.add(s.track.artist);
      });

      const pool = [...freshVoicesTracksRef.current, ...recsRef.current];
      let candidate = pickSurpriseTrack(pool, allPlayedArtists);

      if (!candidate) {
        const res = await runFreshVoices({
          data: {
            languages: settings.languages,
            excludeArtists: Array.from(allPlayedArtists).slice(0, 40),
            count: 10,
            refreshNonce: `${Date.now()}-surprise`,
          },
        });
        if (res.tracks && res.tracks.length > 0) {
          const playable = (res.tracks as Track[]).filter(
            (t) => isOriginalSong(t) && hasPlayableDuration(t),
          );
          candidate = pickSurpriseTrack(playable, allPlayedArtists) || playable[0] || null;
        }
      }

      if (candidate) {
        tagTrackSource([candidate], "discover");
        candidate.recommendationReason = "Discover a new singer";
        startQueue([candidate, ...queueRef.current.slice(0, 15)], 0, "discover");
        const primaryArtist = extractPrimaryArtist(candidate.artist) || candidate.artist || "New Artist";
        setMessage(`🎲 Serendipity: Playing "${candidate.title}" by ${primaryArtist}`);
        setTimeout(() => setMessage(null), 4500);
      } else {
        setMessage("Could not find an unplayed song right now. Try again!");
        setTimeout(() => setMessage(null), 3000);
      }
    } catch (err) {
      console.warn("[handleSurpriseMe] error:", err);
      setMessage("Serendipity exploration failed. Please try again.");
      setTimeout(() => setMessage(null), 3000);
    } finally {
      setSurpriseLoading(false);
    }
  }, [surpriseLoading, history, likes, downloadedTracks, stats, runFreshVoices, settings.languages, startQueue]);

  const handleLaunchDj = useCallback(
    async (prompt: string) => {
      if (!prompt.trim() || djLoading) return;
      if (isDeviceOffline()) {
        showToast("You're offline. Connect to internet to use Melody DJ.", 3500);
        return;
      }
      setDjLoading(true);
      setMessage(`🎧 Melody DJ spinning: "${prompt}"...`);
      try {
        const res = await runMelodyDj({
          data: {
            prompt,
            languages: settings.languages,
            count: 20,
          },
        });

        if (res.tracks && res.tracks.length > 0) {
          const djTracks = res.tracks as Track[];
          tagTrackSource(djTracks, "dj");
          startQueue(djTracks, 0, "dj");
          setShowFullScreen(true);
          setMessage(`🎧 Now spinning Melody DJ: ${res.title}`);
          setTimeout(() => setMessage(null), 4000);
        } else {
          setMessage(`Could not find songs for "${prompt}". Try another vibe!`);
          setTimeout(() => setMessage(null), 3000);
        }
      } catch (err) {
        console.warn("[handleLaunchDj] error spinning DJ:", err);
        setMessage("Melody DJ ran into a hiccup. Try another prompt!");
        setTimeout(() => setMessage(null), 3000);
      } finally {
        setDjLoading(false);
      }
    },
    [djLoading, runMelodyDj, settings.languages, startQueue],
  );

  const openPodcastShow = useCallback((target: { id?: string | undefined; title?: string | undefined }) => {
    setPodcastTargetShow(target);
    setTab("podcasts");
    setShowFullScreen(false);
    setShowFloatingMini(false);
  }, []);

  const {
    query,
    setQuery,
    results,
    searching,
    searchContinuation,
    loadingMoreSearch,
    searchFilter,
    setSearchFilter,
    searchFor,
    loadMoreResults,
    openArtist,
    onSearch,
    clearSearch,
  } = useSearchController({
    runSearch,
    tab,
    setTab,
    languages: settings.languages,
    downloadedTracks,
    likedIdsRef,
    likesRef,
    downloadedIdsRef,
    isDeviceOffline,
    showToast,
    setMessage,
    openPodcastShow,
  });

  const goNext = useCallback(() => {
    const currentTrack = currentRef.current;
    if (currentTrack && !isPodcastTrack(currentTrack)) {
      if (player.position > 0 && player.position < 25) {
        logSkip(currentTrack);
        contextEngine.recordSkip(currentTrack, player.position);
      }
      sessionSkipsRef.current += 1;
      const frac = player.duration > 0 ? player.position / player.duration : 0;
      const ctx = getSessionContext();
      const event = telemetry.logEvent({
        trackId: currentTrack.id,
        artist: currentTrack.artist,
        title: currentTrack.title,
        eventType: "SKIPPED",
        positionSeconds: player.position,
        durationSeconds: player.duration,
        fractionPlayed: frac,
        timestamp: Date.now(),
        context: {
          hourOfDay: ctx.hourOfDay,
          discoverySetting: ctx.discoveryPercent,
          source: getTrackSource(currentTrack.id),
        },
      });
      thompsonSamplingPolicy.recordFeedback(event, ctx);
      previousTrackRef.current = currentTrack;
    }

    const q = queueRef.current;
    const i = indexRef.current;
    const nextIdx = findNextValidTrackIndex(q, i, false);

    // 1. If next non-disliked track already exists in queue, advance immediately
    if (nextIdx !== -1) {
      indexRef.current = nextIdx;
      setIndex(nextIdx);
      const nextTrack = q[nextIdx];
      if (nextTrack) {
        player.seek(0);
        progressTrackerRef.current.reset(nextTrack.id);
        loadedTrackIdRef.current = nextTrack.id;
        void load(nextTrack.id, nextTrack.previewUrl, 0, nextTrack.title, nextTrack.artist);
      }
      if (nextIdx + 3 >= q.length) {
        void extendQueue();
      }
      return;
    }

    // 2. Queue reached the end: fetch fresh, non-displayed tracks via AutoDJ or loop back if repeat is on
    void extendQueue().then((added) => {
      if (added && added.length > 0) {
        const firstTrack = added[0];
        if (firstTrack) {
          setQueue((prev) => {
            const targetIdx = prev.findIndex((t) => t.id === firstTrack.id);
            if (targetIdx !== -1) {
              indexRef.current = targetIdx;
              setIndex(targetIdx);
              player.seek(0);
              progressTrackerRef.current.reset(firstTrack.id);
              loadedTrackIdRef.current = firstTrack.id;
              void load(firstTrack.id, firstTrack.previewUrl, 0, firstTrack.title, firstTrack.artist);
            }
            return prev;
          });
          return;
        }
      }
      if (repeatModeRef.current === "all") {
        const updated = queueRef.current;
        const fallbackIdx = findNextValidTrackIndex(updated, i, true);
        if (fallbackIdx !== -1) {
          indexRef.current = fallbackIdx;
          setIndex(fallbackIdx);
          const fbTrack = updated[fallbackIdx];
          if (fbTrack) {
            player.seek(0);
            progressTrackerRef.current.reset(fbTrack.id);
            loadedTrackIdRef.current = fbTrack.id;
            void load(fbTrack.id, fbTrack.previewUrl, 0, fbTrack.title, fbTrack.artist);
          }
        } else {
          player.pause();
        }
      } else {
        // Queue genuinely exhausted and repeat is disabled: stop cleanly
        player.pause();
      }
    });
  }, [extendQueue, findNextValidTrackIndex, logSkip, player, load, getSessionContext]);

  const goPrev = useCallback(() => {
    // Spotify-style previous behavior:
    // If current track has played beyond restart threshold (3 seconds), restart it to 00:00
    if (player.position > 3) {
      player.seek(0);
      return;
    }

    const q = queueRef.current;
    const i = indexRef.current;
    let targetIdx = -1;
    if (i > 0) {
      targetIdx = i - 1;
    } else if (q.length > 0) {
      targetIdx = q.length - 1; // Loop to last track
    }
    if (targetIdx !== -1) {
      const prevTrack = q[targetIdx];
      indexRef.current = targetIdx;
      setIndex(targetIdx);
      if (prevTrack) {
        player.seek(0);
        progressTrackerRef.current.reset(prevTrack.id);
        loadedTrackIdRef.current = prevTrack.id;
        void load(prevTrack.id, prevTrack.previewUrl, 0, prevTrack.title, prevTrack.artist);
      }
    }
  }, [load, player]);

  const handleToggleLike = useCallback(
    (track: Track) => {
      const wasLiked = isTrackLiked(track, likedIds, likes);
      toggleLike(track);
      if (
        track.id === currentRef.current?.id ||
        (currentRef.current && areSameTrack(track, currentRef.current as TrackLike))
      ) {
        notifyLikedState(!wasLiked);
      }
      if (!isPodcastTrack(track)) {
        markTasteDirty();
      }
      if (!wasLiked && !isPodcastTrack(track)) {
        let openingGuestPrompt = false;
        if (!auth.isCloudAuth) {
          const prompted = safeStorage.getItem("melodymap.guest_like_prompted");
          if (!prompted) {
            safeStorage.setItem("melodymap.guest_like_prompted", "true");
            setGuestPromptDetails({
              title: "Liked! Save your music everywhere",
              description:
                "Your like is saved locally. Sign in with Google to sync your favorites across devices and keep them safe forever.",
            });
            setGuestPromptOpen(true);
            openingGuestPrompt = true;
          }
        }
        if (
          !openingGuestPrompt &&
          consumeFirstActionRecommendationTip(likes.length + downloadedTracks.length + 1)
        ) {
          showToast("Liked! MelodyMap will recommend more songs like this.", 3500);
        }
        const ctx = getSessionContext();
        const event = telemetry.logEvent({
          trackId: track.id,
          artist: track.artist,
          title: track.title,
          eventType: "LIKED",
          positionSeconds: track.id === currentRef.current?.id ? player.position : 0,
          durationSeconds: track.id === currentRef.current?.id ? player.duration : 0,
          fractionPlayed:
            track.id === currentRef.current?.id && player.duration > 0 ? player.position / player.duration : 0,
          timestamp: Date.now(),
          context: {
            hourOfDay: ctx.hourOfDay,
            discoverySetting: ctx.discoveryPercent,
            source: getTrackSource(track.id),
          },
        });
        thompsonSamplingPolicy.recordFeedback(event, ctx);
      }
    },
    [likedIds, likes, toggleLike, getSessionContext, player.position, player.duration, downloadedTracks.length, auth.isCloudAuth, showToast],
  );

  const handleToggleDislike = useCallback(
    (track: Track) => {
      const willBeDisliked = !dislikedIds.has(track.id);
      toggleDislike(track);
      if (!isPodcastTrack(track)) {
        markTasteDirty();
      }
      if (willBeDisliked && !isPodcastTrack(track)) {
        setRecs((prev) => prev.filter((t) => t.id !== track.id && !areSameTrack(t, track as TrackLike)));
        setDailyMixTracks((prev) => prev.filter((t) => t.id !== track.id && !areSameTrack(t, track as TrackLike)));
        setQueue((prev) =>
          prev.filter((t, i) => i <= indexRef.current || (t.id !== track.id && !areSameTrack(t, track as TrackLike))),
        );
        const ctx = getSessionContext();
        const event = telemetry.logEvent({
          trackId: track.id,
          artist: track.artist,
          title: track.title,
          eventType: "DISLIKED",
          positionSeconds: track.id === currentRef.current?.id ? player.position : 0,
          durationSeconds: track.id === currentRef.current?.id ? player.duration : 0,
          fractionPlayed:
            track.id === currentRef.current?.id && player.duration > 0 ? player.position / player.duration : 0,
          timestamp: Date.now(),
          context: {
            hourOfDay: ctx.hourOfDay,
            discoverySetting: ctx.discoveryPercent,
            source: getTrackSource(track.id),
          },
        });
        thompsonSamplingPolicy.recordFeedback(event, ctx);
      }
    },
    [dislikedIds, toggleDislike, getSessionContext, player.position, player.duration],
  );

  const handleAddToPlaylist = useCallback(
    (playlistId: string, track: Track) => {
      addToPlaylist(playlistId, track);
      if (!isPodcastTrack(track)) {
        const ctx = getSessionContext();
        const event = telemetry.logEvent({
          trackId: track.id,
          artist: track.artist,
          title: track.title,
          eventType: "ADDED_TO_LIBRARY",
          positionSeconds: 0,
          durationSeconds: 0,
          fractionPlayed: 0,
          timestamp: Date.now(),
          context: {
            hourOfDay: ctx.hourOfDay,
            discoverySetting: ctx.discoveryPercent,
            source: getTrackSource(track.id),
          },
        });
        thompsonSamplingPolicy.recordFeedback(event, ctx);
      }
    },
    [addToPlaylist, getSessionContext],
  );

  // --- Global Keyboard Shortcuts ---
  useKeyboardShortcuts({
    onTogglePlay: togglePlay,
    onSeekForward: () => player.skipForward(5),
    onSeekBackward: () => player.skipBackward(5),
    onVolumeUp: () => {
      setVolume((v) => {
        const next = Math.min(100, v + 5);
        applyVolume(next);
        return next;
      });
    },
    onVolumeDown: () => {
      setVolume((v) => {
        const next = Math.max(0, v - 5);
        applyVolume(next);
        return next;
      });
    },
    onNext: goNext,
    onPrev: goPrev,
    onToggleMute: toggleMute,
    onToggleFullScreen: () => setShowFullScreen((v) => !v),
    onToggleEqualizer: () => setShowEqualizer((v) => !v),
    onToggleShortcutsModal: () => setShowShortcuts((v) => !v),
    onFocusSearch: () => {
      const el = document.getElementById("main-search-input");
      if (el) {
        el.focus();
      }
    },
  });

  // Android hardware back button & in-app back navigation
  useEffect(() => {
    if (typeof window === "undefined") return;

    let backListenerHandle: { remove: () => void } | null = null;
    let isDisposed = false;

    if (Capacitor.isNativePlatform()) {
      App.addListener("backButton", ({ canGoBack }) => {
        if (showUpdateModal) {
          setShowUpdateModal(false);
          return;
        }
        if (showFeedbackSheet) {
          setShowFeedbackSheet(false);
          return;
        }
        if (showAuthModal) {
          setShowAuthModal(false);
          return;
        }
        if (showFullScreen) {
          setShowFullScreen(false);
          return;
        }
        if (showSettings) {
          setShowSettings(false);
          return;
        }
        if (showQueue) {
          setShowQueue(false);
          return;
        }
        if (showLyrics) {
          setShowLyrics(false);
          return;
        }
        if (showEqualizer) {
          setShowEqualizer(false);
          return;
        }
        if (showSleepTimer) {
          setShowSleepTimer(false);
          return;
        }
        if (showShortcuts) {
          setShowShortcuts(false);
          return;
        }
        if (showOnboarding) {
          setShowOnboarding(false);
          return;
        }
        if (optionsTrack) {
          setOptionsTrack(null);
          return;
        }
        if (shareTrack) {
          setShareTrack(null);
          setShareLyricSnippet(undefined);
          return;
        }
        if (createPlaylistTrack) {
          setCreatePlaylistTrack(null);
          return;
        }
        if (drawerOpen) {
          setDrawerOpen(false);
          return;
        }
        if (selectedMood) {
          setSelectedMood(null);
          return;
        }
        if (tab !== "foryou") {
          setTab("foryou");
          return;
        }
        const sessionSeconds = Math.round((Date.now() - sessionStartTimeRef.current) / 1000);
        if (
          shouldPromptFeedback({
            historyCount: history.length,
            likesCount: likes.length,
            downloadsCount: downloadedTracks.length,
            sessionDurationSeconds: sessionSeconds,
          })
        ) {
          setFeedbackManualMode(false);
          setShowFeedbackSheet(true);
          return;
        }
        if (canGoBack) {
          window.history.back();
        } else {
          void App.exitApp();
        }
      })
        .then((handle) => {
          if (isDisposed) {
            handle.remove();
          } else {
            backListenerHandle = handle;
          }
        })
        .catch(() => {});
    }

    return () => {
      isDisposed = true;
      backListenerHandle?.remove();
    };
  }, [
    showAuthModal,
    showUpdateModal,
    showFullScreen,
    showSettings,
    showQueue,
    showLyrics,
    showEqualizer,
    showSleepTimer,
    showShortcuts,
    showOnboarding,
    optionsTrack,
    shareTrack,
    createPlaylistTrack,
    drawerOpen,
    tab,
    showFeedbackSheet,
    history.length,
  ]);

  // Cross-platform modern in-app floating feedback prompt (frequent for new listeners, periodic later)
  useEffect(() => {
    if (showWebFeedbackPrompt || showFeedbackSheet || tasteNudge) return;
    if (hasAutoPromptedFeedbackThisSessionRef.current) return;

    const checkEligibility = () => {
      if (hasAutoPromptedFeedbackThisSessionRef.current) return;
      const sessionSeconds = Math.round((Date.now() - sessionStartTimeRef.current) / 1000);
      if (
        shouldPromptFeedback({
          historyCount: history.length,
          likesCount: likes.length,
          downloadsCount: downloadedTracks.length,
          sessionDurationSeconds: sessionSeconds,
        })
      ) {
        hasAutoPromptedFeedbackThisSessionRef.current = true;
        setShowWebFeedbackPrompt(true);
      }
    };

    if (history.length >= 1 || likes.length >= 1 || downloadedTracks.length >= 1) {
      const timer = setTimeout(checkEligibility, 3500);
      return () => clearTimeout(timer);
    }

    const interval = setInterval(checkEligibility, 15000);
    return () => clearInterval(interval);
  }, [history.length, likes.length, downloadedTracks.length, showWebFeedbackPrompt, showFeedbackSheet, tasteNudge]);

  /** Remove a track from a playlist with undo support (5-second window). */
  const removeTrackWithUndo = useCallback(
    (playlistId: string, trackId: string) => {
      // Find the track before removing so we can restore it
      const playlist = playlists.find((p) => p.id === playlistId);
      const track = playlist?.tracks.find((t) => t.id === trackId);
      const playlistName = playlist?.name ?? "playlist";
      const trackTitle = track?.title ?? "track";

      removeFromPlaylist(playlistId, trackId);

      // Clear any existing undo
      if (undoRef.current) {
        clearTimeout(undoRef.current.timeout);
        setUndoLabel(null);
        setMessage(null);
      }

      if (track) {
        setMessage(`Removed "${trackTitle}" from ${playlistName}`);
        setUndoLabel("Undo");
        undoRef.current = {
          timeout: setTimeout(() => {
            setUndoLabel(null);
            setMessage(null);
            undoRef.current = null;
          }, 5000),
          restore: () => {
            addToPlaylist(playlistId, track);
            setMessage(`Restored "${trackTitle}"`);
            setTimeout(() => setMessage(null), 2000);
          },
        };
      }
    },
    [playlists, removeFromPlaylist, addToPlaylist],
  );

  const handleUndo = useCallback(() => {
    if (undoRef.current) {
      clearTimeout(undoRef.current.timeout);
      undoRef.current.restore();
      undoRef.current = null;
      setUndoLabel(null);
    }
  }, []);

  // --- Effects ---
  useEffect(() => {
    if (tab !== "mixes" || mix === "replay" || isDeviceOffline()) return;
    void loadMix(mix);
  }, [tab, mix, loadMix, isDeviceOffline]);

  // Track tab changes for directional animations
  useEffect(() => {
    const tabOrder: NavTab[] = ['foryou', 'explore', 'search', 'podcasts', 'library', 'likes', 'history', 'mixes', 'languages', 'playlists'];
    const currentIndex = tabOrder.indexOf(tab);
    const prevIndex = tabOrder.indexOf(prevTabRef.current);
    
    if (currentIndex > prevIndex) {
      setTabDirection('right');
    } else {
      setTabDirection('left');
    }
    
    prevTabRef.current = tab;
  }, [tab]);



  const handlePlayPodcastEpisode = useCallback(
    (ep: PodcastEpisode, allEpisodes: PodcastEpisode[], idx: number) => {
      const tracks = allEpisodes.map(episodeToTrack);
      const target = tracks[idx] || episodeToTrack(ep);
      const podcastSource = ep.podcastTitle ? `podcasts:${ep.podcastTitle}` : "podcasts";
      playSong(target, tracks, podcastSource);
    },
    [playSong],
  );

  const handlePlayStoryChapter = useCallback(
    (chapter: StoryChapter, series: StorySeries) => {
      const tracks = series.chapters.map((ch) => chapterToTrack(ch, series));
      const target = chapterToTrack(chapter, series);
      const storySource = series.title ? `story:${series.title}` : "story";
      playSong(target, tracks, storySource);
    },
    [playSong],
  );

  const handlePlayPodcastHistory = useCallback(
    (track: Track, allHistory: Track[]) => {
      playSong(track, allHistory, "podcasts");
    },
    [playSong],
  );

  const restored = useRef(false);
  const resumeRef = useRef<number | null>(null);

  // Restore last playing track, queue, and seek position on mount / page refresh
  useEffect(() => {
    if (restored.current || !player.ready) return;
    restored.current = true;
    try {
      const saved = readPlayback();
      if (saved && Array.isArray(saved.queue) && saved.queue.length > 0) {
        // Resolve BEFORE filtering: relocate the interrupted song by ID in the cleaned
        // queue so a refresh restores the SAME track (naive index clamping points at
        // the wrong song when unplayable tracks precede it). Music restarts at 0:00;
        // podcasts keep their saved resume position.
        const resolved = resolveRestorablePlayback(saved);
        if (resolved.empty) {
          setResumed(true);
          return;
        }
        setQueue(resolved.queue);
        markFeedDisplayed(resolved.queue);
        setIndex(resolved.index);
        setResumed(true);
        const targetTrack = resolved.queue[resolved.index];
        if (targetTrack) {
          // Resume where the listener left off (clamped: near-start/near-end restarts at 0:00).
          // Fixes cold reloads in the Android app restarting the song at 0:00.
          const savedPos = resolveRestoreStartSeconds(
            resolved.position,
            isPodcastTrack(targetTrack) ? null : parseDurationSeconds(targetTrack.duration),
          );
          resumeRef.current = savedPos;
          loadedTrackIdRef.current = targetTrack.id;
          // Always cue on initial restore to avoid NotAllowedError on mobile and audio clashes across devices
          cue(targetTrack.id, savedPos, targetTrack.previewUrl, targetTrack.title, targetTrack.artist);
        }
      } else {
        setResumed(true);
      }
    } catch {
      setResumed(true);
    }
  }, [player.ready, cue, markFeedDisplayed]);

  // Listen for cloud playback synchronization (e.g. queue restored upon sign in from another device/browser)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPlaybackSynced = () => {
      try {
        const saved = readPlayback();
        if (saved && Array.isArray(saved.queue) && saved.queue.length > 0) {
          const resolved = resolveRestorablePlayback(saved);
          if (!resolved.empty) {
            setQueue(resolved.queue);
            setIndex(resolved.index);
            indexRef.current = resolved.index;
            setResumed(true);
            const targetTrack = resolved.queue[resolved.index];
            if (targetTrack) {
              // Same clamp policy as the mount restore so cross-device sync resumes mid-song
              const savedPos = resolveRestoreStartSeconds(
                resolved.position,
                isPodcastTrack(targetTrack) ? null : parseDurationSeconds(targetTrack.duration),
              );
              loadedTrackIdRef.current = targetTrack.id;
              cue(targetTrack.id, savedPos, targetTrack.previewUrl, targetTrack.title, targetTrack.artist);
            }
          }
        }
      } catch {}
    };
    window.addEventListener("melodymap:playback-synced", onPlaybackSynced);
    return () => window.removeEventListener("melodymap:playback-synced", onPlaybackSynced);
  }, [cue]);

  useEffect(() => {
    const track = current;
    if (!player.ready || !track) return;
    if (loadedTrackIdRef.current === track.id) return;
    loadedTrackIdRef.current = track.id;

    const isPodcast = isPodcastTrack(track) || parseDurationSeconds(track.duration) > 900;
    const podcastSavedPos = isPodcast ? getPodcastResumePosition(track.id) : 0;
    const resumeAt = resumeRef.current !== null ? resumeRef.current : (podcastSavedPos > 0 ? podcastSavedPos : null);

    if (resumeAt !== null) {
      resumeRef.current = null;
      cue(track.id, resumeAt, track.previewUrl, track.title, track.artist);
      setResumed(true);
      return;
    }

    // Tab navigation safety: If audio is actively playing, never reload, re-cue, or interrupt
    if (player.isPlaying) {
      return;
    }

    const audioEl =
      typeof document !== "undefined"
        ? (document.getElementById("melodymap-core-audio") as HTMLAudioElement | null)
        : null;
    const isAlreadyLoaded =
      audioEl &&
      ((track.previewUrl && audioEl.src.includes(track.previewUrl)) ||
        audioEl.src.includes(encodeURIComponent(track.id)));

    if (isAlreadyLoaded && !audioEl.paused) {
      return;
    }

    // Audio is paused/idle: cue the track so it is ready to play at 0:00 without auto-starting
    cue(track.id, 0, track.previewUrl, track.title, track.artist);
    // Intentionally keyed on current?.id: reload only when the track changes, not on every
    // `current` object identity change (would interrupt active mobile playback).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, player.ready, player.isPlaying, load, cue]);

  const isPlayingRef = useRef(player.isPlaying);
  isPlayingRef.current = player.isPlaying;
  const playerPositionRef = useRef(player.position);
  playerPositionRef.current = player.position;

  // ─── Native Android background playback (Spotify-style) ───
  // Keeps the foreground media service, lockscreen notification, and headset
  // buttons in sync with the player. Every call no-ops outside the APK.
  const nativeHandlersRef = useRef({ togglePlay, goNext, goPrev, seek: player.seek, toggleLike: handleToggleLike });
  nativeHandlersRef.current = { togglePlay, goNext, goPrev, seek: player.seek, toggleLike: handleToggleLike };

  // Media commands arriving from the lockscreen, notification action buttons,
  // and headset/hardware media keys (installed once, dispatches via refs).
  // The Like button goes through a guard: OEM SystemUI can re-fire a tap, and the
  // queue may have advanced since the heart was drawn, so the request is validated
  // against the active track before it is allowed to write to the library.
  const nativeLikeGuardRef = useRef(createNativeLikeGuard());
  useEffect(() => {
    if (!isNativePlaybackEnv()) return;
    return installMediaCommandHandler({
      play: () => {
        if (isNativeCallActive()) return;
        if (!isPlayingRef.current) nativeHandlersRef.current.togglePlay();
      },
      pause: () => {
        if (isPlayingRef.current) nativeHandlersRef.current.togglePlay();
      },
      next: () => nativeHandlersRef.current.goNext(),
      prev: () => nativeHandlersRef.current.goPrev(),
      seek: (seconds) => nativeHandlersRef.current.seek(seconds),
      like: (trackId) => {
        const cur = currentRef.current;
        nativeLikeGuardRef.current.request(
          trackId,
          cur?.id,
          () => {
            if (!cur) return;
            nativeHandlersRef.current.toggleLike(cur);
          },
        );
      },
    });
  }, []);

  // Playback state → foreground notification + MediaSession. Also fires the
  // one-per-install battery-optimization prompt on the first real play.
  useEffect(() => {
    if (!isNativePlaybackEnv() || !current) return;
    notifyPlaybackState(player.isPlaying ? "playing" : "paused", {
      id: current.id,
      title: current.title,
      artist: current.artist,
      duration: player.duration || parseDurationSeconds(current.duration),
      // Position is intentionally read from a ref: the periodic interval below
      // keeps the lockscreen progress bar fresh without spamming the bridge.
      position: playerPositionRef.current,
      liked: likedIds.has(current.id),
    });
    if (player.isPlaying) {
      requestBatteryOptimizationExemption();
    }
  }, [current, player.isPlaying, player.duration, likedIds]);

  // Lightweight periodic position sync for the lockscreen progress bar.
  useEffect(() => {
    if (!isNativePlaybackEnv()) return;
    const iv = window.setInterval(() => {
      if (isPlayingRef.current) {
        notifyPlaybackPosition(playerPositionRef.current);
      }
    }, 5000);
    return () => window.clearInterval(iv);
  }, []);

  // Track play count after 5 cumulative seconds of active playback without misfiring on pause or seeks
  const logPlayRef = useRef(logPlay);
  logPlayRef.current = logPlay;
  const loggedPlayTrackIdRef = useRef<string | null>(null);

  useEffect(() => {
    const track = current;
    if (!track) return;
    let listened = 0;
    let last = playerPositionRef.current;
    const iv = window.setInterval(() => {
      const pos = playerPositionRef.current;
      if (isPlayingRef.current && typeof pos === "number" && typeof last === "number") {
        const delta = pos - last;
        if (delta > 0 && delta <= 2) listened += delta; // cap 2s/tick => seeks don't count
      }
      last = pos;
      if (listened >= 5 && loggedPlayTrackIdRef.current !== track.id) {
        loggedPlayTrackIdRef.current = track.id;
        logPlayRef.current(track);
        window.clearInterval(iv);
      }
    }, 1000);

    return () => window.clearInterval(iv);
    // Intentionally keyed on current?.id: re-running on any `current` identity change would
    // reset the 5s listen-accumulation timer and drop play-count events.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id]);

  // Reset consecutive playback errors once audio successfully plays
  useEffect(() => {
    if (player.isPlaying) {
      consecutiveErrorsRef.current = 0;
    }
  }, [player.isPlaying]);

  // Cross-tab playback coordination: pause if another tab begins playback
  const channelRef = useRef<BroadcastChannel | null>(null);
  const tabInstanceIdRef = useRef<string>(safeUUID());

  useEffect(() => {
    if (typeof window === "undefined" || !("BroadcastChannel" in window)) return;
    try {
      const channel = new BroadcastChannel("melodymap_playback_sync");
      channelRef.current = channel;
      channel.onmessage = (event) => {
        // Only pause if the message came from a different tab instance, never self
        if (
          event?.data?.type === "PLAYING" &&
          event.data.instanceId &&
          event.data.instanceId !== tabInstanceIdRef.current
        ) {
          if (isPlayingRef.current) {
            pause();
          }
        }
      };
      return () => {
        try {
          channel.close();
        } catch {}
      };
    } catch {
      return;
    }
  }, [pause]);

  // Broadcast when this tab starts playing
  useEffect(() => {
    if (player.isPlaying && channelRef.current) {
      try {
        channelRef.current.postMessage({
          type: "PLAYING",
          trackId: current?.id,
          instanceId: tabInstanceIdRef.current,
        });
      } catch {}
    }
  }, [player.isPlaying, current?.id]);

  // Pre-warm the next upcoming 3 tracks' audio streams in background for zero-gap screen-off playback
  useEffect(() => {
    if (isDeviceOffline()) return;
    const upcoming = queue
      .slice(index + 1, index + 4)
      .filter((t) => !t.previewUrl)
      .map((t) => t.id);
    if (upcoming.length > 0) {
      void runPrewarm({ data: { ids: upcoming } });
    }
  }, [index, queue, runPrewarm, isDeviceOffline]);

  const lastSavedPlaybackSigRef = useRef<string>("");

  const saveCurrentPlayback = useCallback((force = false) => {
    const q = queueRef.current;
    if (q.length === 0) return;
    const pos = playerPositionRef.current;
    const safePos = typeof pos === "number" && !isNaN(pos) ? pos : 0;
    const cur = currentRef.current;
    const playing = isPlayingRef.current;
    const sig = `${q.length}:${q[0]?.id ?? ""}:${q[q.length - 1]?.id ?? ""}:${indexRef.current}:${cur?.id ?? ""}:${Math.floor(safePos)}:${playing}`;
    if (!force && sig === lastSavedPlaybackSigRef.current) {
      return;
    }
    lastSavedPlaybackSigRef.current = sig;
    writePlayback({
      queue: q,
      index: indexRef.current,
      position: safePos,
      isPlaying: playing,
    });
    if (cur && (isPodcastTrack(cur) || parseDurationSeconds(cur.duration) > 900)) {
      savePodcastResumePosition(cur.id, safePos);
    }
  }, []);

  useEffect(() => {
    if (!resumed || queue.length === 0) return;
    saveCurrentPlayback();
  }, [resumed, queue, index, saveCurrentPlayback]);

  useEffect(() => {
    if (!resumed) return;
    const timer = window.setInterval(() => saveCurrentPlayback(), 3500);
    const handleUnload = () => saveCurrentPlayback(true);
    window.addEventListener("beforeunload", handleUnload);
    document.addEventListener("visibilitychange", handleUnload);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("beforeunload", handleUnload);
      document.removeEventListener("visibilitychange", handleUnload);
    };
  }, [resumed, saveCurrentPlayback]);

  useEffect(() => {
    if (player.ready) applyVolume(volume);
  }, [volume, player.ready, applyVolume]);

  // Persist volume to localStorage
  useEffect(() => {
    try {
      safeStorage.setItem("melodymap.volume.v1", String(volume));
    } catch { /* quota exceeded — ignore */ }
  }, [volume]);

  // Cleanup toast & undo timers on unmount
  useEffect(() => {
    return () => {
      if (messageTimerRef.current) clearTimeout(messageTimerRef.current);
      if (undoRef.current) clearTimeout(undoRef.current.timeout);
    };
  }, []);

  const bootstrapped = useRef(false);
  useEffect(() => {
    if (!hydrated || bootstrapped.current) return;
    bootstrapped.current = true;
    runStartupMigrations();

    const cachedFeed = readHomeCache();
    const persistedQueue = readPlayback()?.queue ?? [];
    const userLangs = settings.languages || [];
    const filterCached = (list?: Track[], excludeQueue = false) => {
      if (!list) return [];
      return list
        .map((t) => (t ? cleanTrackDisplayMetadata(t) : t))
        .filter((t) => {
          if (!t || !t.id) return false;
          // Strictly eliminate 30-second Deezer preview tracks
          if (t.source === "deezer" || t.id.startsWith("deezer:")) return false;
          // Strictly enforce language consistency if user has selected languages
          if (userLangs.length > 0 && !isLanguageConsistent(t, userLangs)) return false;
          // Exclude previous queue songs from cached home & explore feeds
          if (excludeQueue && persistedQueue.some((q) => q.id === t.id || isFuzzySameSong(q, t))) {
            return false;
          }
          return true;
        });
    };

    const isNewUser = likes.length === 0 && history.length === 0;
    const cleanRecs = filterCached(isNewUser ? cachedFeed.recs?.filter((t) => !isOldEraTrack(t)) : cachedFeed.recs, true);
    const cleanTrending = filterCached(cachedFeed.trendingList, true);
    const cleanOldSongs = filterCached(cachedFeed.oldSongsList?.filter(isOldEraTrack));
    const cleanDailyMix = filterCached(isNewUser ? cachedFeed.dailyMixTracks?.filter((t) => !isOldEraTrack(t)) : cachedFeed.dailyMixTracks);
    const cleanFreshVoices = filterCached(cachedFeed.freshVoicesTracks);
    const cleanMixTracks = cachedFeed.mixTracks
      ? {
          discover: filterCached(cachedFeed.mixTracks.discover),
          newrelease: filterCached(cachedFeed.mixTracks.newrelease),
          explore: filterCached(cachedFeed.mixTracks.explore),
        }
      : undefined;

    if (cleanRecs.length) {
      tagTrackSource(cleanRecs, "made-for-you");
      setRecs(cleanRecs);
    }
    if (cleanTrending.length) {
      tagTrackSource(cleanTrending, "trending");
      setTrendingList(cleanTrending);
    }
    if (cleanOldSongs.length) {
      tagTrackSource(cleanOldSongs, "old-songs");
      setOldSongsList(cleanOldSongs);
    }
    if (cleanMixTracks) {
      if (cleanMixTracks.discover) tagTrackSource(cleanMixTracks.discover, "mix");
      if (cleanMixTracks.newrelease) tagTrackSource(cleanMixTracks.newrelease, "new-releases");
      if (cleanMixTracks.explore) tagTrackSource(cleanMixTracks.explore, "mix");
      setMixTracks(cleanMixTracks);
    }
    if (cleanDailyMix.length) {
      tagTrackSource(cleanDailyMix, "daily-mix");
      setDailyMixTracks(cleanDailyMix);
    }
    if (cleanFreshVoices.length) {
      tagTrackSource(cleanFreshVoices, "discover");
      setFreshVoicesTracks(cleanFreshVoices);
    }

    // Initial load: Only fetch recommendations on startup if cached feed is stale (previous day) or missing a section.
    // Preserves same-day songs across app launches without auto-refreshing (refreshes on manual pull-down, Refresh tap, or new day).
    const todayIso = new Date().toISOString().slice(0, 10);
    const cacheFromToday =
      Boolean(cachedFeed.timestamp) &&
      new Date(cachedFeed.timestamp as number).toISOString().slice(0, 10) === todayIso;
    const hasCachedHome = cacheFromToday && cleanRecs.length >= 5 && cleanDailyMix.length >= 5;
    markFeedDisplayed([
      ...cleanRecs,
      ...cleanDailyMix,
    ]);
    if (!hasCachedHome) {
      void loadHomeFeeds();
    }

    // Prefetch explore feeds in the background after initial paint if not already cached
    const hasCachedExplore = cleanTrending.length >= 6 && cleanOldSongs.length >= 4;
    let timer: any = null;
    if (!hasCachedExplore) {
      timer = setTimeout(() => {
        void loadExploreFeeds();
      }, 2500);
    }
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [hydrated, loadHomeFeeds, loadExploreFeeds, markFeedDisplayed, settings.languages]);

  // Reload feeds ONLY when language preferences actually change in settings
  const prevLanguagesRef = useRef<string | null>(null);
  useEffect(() => {
    if (!hydrated) return;
    const currentLangs = settings.languages.join(",");
    if (prevLanguagesRef.current === null) {
      // First hydration — record current languages without firing re-fetch
      prevLanguagesRef.current = currentLangs;
      return;
    }
    if (prevLanguagesRef.current !== currentLangs) {
      prevLanguagesRef.current = currentLangs;
      resetFeedsForLanguageChange();

      // Filter upcoming unplayed tracks in queue to eliminate cross-language contamination
      if (settings.languages.length > 0) {
        setQueue((prev) => {
          const currentIndex = indexRef.current;
          const played = prev.slice(0, currentIndex + 1);
          const upcoming = prev.slice(currentIndex + 1);
          const filteredUpcoming = upcoming.filter((t) => isLanguageConsistent(t, settings.languages));
          return [...played, ...filteredUpcoming];
        });
      }

      void loadHomeFeeds();
      void loadExploreFeeds();
    }
  }, [hydrated, settings.languages, loadHomeFeeds, loadExploreFeeds, resetFeedsForLanguageChange, setQueue, indexRef]);

  // Auto-populate explore feeds (new releases, old songs, trending) once when switching to Explore tab if empty and online
  useEffect(() => {
    if (tab !== "explore") {
      exploreAutoAttemptedRef.current = false;
      return;
    }
    if (!hydrated || isDeviceOffline()) return;
    const hasEmptyExploreFeeds =
      oldSongsList.length === 0 ||
      trendingList.length === 0 ||
      !mixTracks.newrelease ||
      mixTracks.newrelease.length === 0;
    if (hasEmptyExploreFeeds && !exploreLoading && !exploreAutoAttemptedRef.current) {
      exploreAutoAttemptedRef.current = true;
      void loadExploreFeeds();
    }
  }, [hydrated, tab, oldSongsList.length, trendingList.length, mixTracks.newrelease, exploreLoading, loadExploreFeeds, isDeviceOffline]);

  useMediaSession(current, player.isPlaying, player.position, player.duration, {
    onPlay: () => {
      if (isNativeCallActive() || sleepTimerService.isExpired() || sleepTimerHaltedRef.current) {
        return;
      }
      player.play();
    },
    onPause: () => player.pause(),
    onNext: () => {
      if (sleepTimerService.isExpired() || sleepTimerHaltedRef.current) return;
      goNext();
    },
    onPrev: () => {
      if (sleepTimerService.isExpired() || sleepTimerHaltedRef.current) return;
      goPrev();
    },
    onSeek: (s: number) => player.seek(s),
  });


  // Filter history by search query for instant client-side history searching
  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q),
    );
  }, [history, historyQuery]);

  // --- Track list for each tab ---
  const listForTab: Record<string, Track[]> = useMemo(
    () => ({
      likes: likes.map(cleanTrackDisplayMetadata),
      history: filteredHistory.map(cleanTrackDisplayMetadata),
      downloads: downloadedTracks.map(cleanTrackDisplayMetadata),
      search: results,
      foryou: recs,
    }),
    [likes, filteredHistory, downloadedTracks, results, recs],
  );
  const visible = listForTab[tab] ?? [];

  // Mobile library sub-view navigation
  const handleMobileLibraryNav = useCallback((section: null | "liked" | "history" | "playlists" | "downloads") => {
    if (section === "liked") setTab("likes");
    else if (section === "history") setTab("history");
    else if (section === "playlists") setTab("playlists");
    else if (section === "downloads") setTab("downloads");
  }, []);

  const userNameDisplay =
    (auth.profile?.display_name && auth.profile.display_name !== "Google Listener"
      ? auth.profile.display_name
      : auth.email && auth.email !== "listener@google.com"
        ? (auth.email.split("@")[0] ?? "My Account")
        : "My Account") || "My Account";

  const userInitialDisplay = (
    auth.profile?.display_name && auth.profile.display_name !== "Google Listener"
      ? auth.profile.display_name[0]
      : auth.email && auth.email !== "listener@google.com"
        ? auth.email[0]
        : "M"
  )?.toUpperCase() ?? "M";

  const jam = useJamSession({
    userId: auth.userId,
    userName: userNameDisplay,
    userAvatar: auth.profile?.avatar_url,
    currentTrackId: current?.id,
    currentTrack: current,
    playbackPosition: player.position,
    isPlaying: player.isPlaying,
    onPlaySong: (track) => playSong(track, undefined, "jam"),
    onSeek: (seconds) => player.seek(seconds),
    onPause: () => player.pause(),
    onResume: () => player.play(),
    onAdvanceTrack: () => goNext(),
  });
  jamRef.current = jam;

  return (
    <div className="flex h-dvh bg-transparent text-foreground selection:bg-primary/20 overflow-hidden w-full relative">
      {/* Desktop Persistent Left Sidebar */}
      <div className="hidden lg:flex shrink-0 h-full z-30">
        <Sidebar
          activeTab={tab}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
          onNavigate={setTab}
          isSynced={auth.isCloudAuth}
          userName={userNameDisplay}
          userInitial={userInitialDisplay}
          userAvatar={auth.profile?.avatar_url ?? null}
          currentTitle={current?.title ?? null}
          currentArtist={current?.artist ?? null}
          currentThumbnail={current?.thumbnail ?? null}
          isPlaying={player.isPlaying}
          onPlayPause={togglePlay}
          onNext={goNext}
          onSignIn={() => setShowAccountSheet(true)}
          onSignOut={async () => {
            await auth.signOut();
            setMessage("Signed out successfully");
            setTimeout(() => setMessage(null), 3000);
          }}
          onOpenSettings={() => setShowSettings(true)}
          onOpenInstallApp={handleOpenInstallApp}
          onOpenJam={() => setShowJamModal(true)}
          jamActive={!!jam.session}
          jamParticipantsCount={jam.participants.length}
        />
      </div>

      {/* Slide-out Mobile Sidebar Drawer */}
      <MobileDrawer
        open={drawerOpen}
        activeTab={tab}
        onClose={() => setDrawerOpen(false)}
        onNavigate={setTab}
        onOpenSettings={() => {
          setDrawerOpen(false);
          setShowSettings(true);
        }}
        onManageAccount={() => {
          setDrawerOpen(false);
          setShowAccountSheet(true);
        }}
        onOpenInstallApp={() => {
          setDrawerOpen(false);
          handleOpenInstallApp();
        }}
        onOpenJam={() => {
          setDrawerOpen(false);
          setShowJamModal(true);
        }}
        jamActive={!!jam.session}
        jamParticipantsCount={jam.participants.length}
        isSynced={auth.isCloudAuth}
        isPlaying={player.isPlaying}
        userName={userNameDisplay}
        userInitial={userInitialDisplay}
        userAvatar={auth.profile?.avatar_url ?? null}
        onSignIn={() => {
          setDrawerOpen(false);
          setAuthModalMode("signin");
          setShowAuthModal(true);
        }}
        onSignOut={async () => {
          await auth.signOut();
          setMessage("Signed out successfully");
          setTimeout(() => setMessage(null), 3000);
        }}
      />

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-transparent">
        {/* Mobile header — on all non-search tabs */}
        {tab !== "search" && (
          <MobileHeader
            tab={tab}
            onOpenMenu={() => setDrawerOpen(true)}
            onOpenSettings={() => setShowSettings((v) => !v)}
            onOpenSearch={() => {
              setTab("search");
              setTimeout(() => {
                const el = document.getElementById("main-search-input");
                if (el) el.focus();
              }, 80);
            }}
            userInitial={
              (auth.profile?.display_name && auth.profile.display_name !== "Google Listener"
                ? auth.profile.display_name[0]
                : auth.email && auth.email !== "listener@google.com"
                  ? auth.email[0]
                  : "U"
              )?.toUpperCase() ?? "U"
            }
            userAvatar={auth.profile?.avatar_url ?? null}
            onOpenAuth={() => setShowAccountSheet(true)}
            onOpenJam={() => setShowJamModal(true)}
            jamActive={!!jam.session}
            jamParticipantsCount={jam.participants.length}
            onSurpriseMe={handleSurpriseMe}
            surpriseLoading={surpriseLoading}
          />
        )}

        {/* Mobile search bar — on search tab */}
        {tab === "search" && (
          <div className="sticky top-0 z-20 bg-surface border-b border-hair-strong header-safe-top">
            <div className="flex items-center gap-2.5 px-3.5 py-2.5">
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                aria-label="Open menu"
                className="flex lg:hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-card border border-hair text-secondary-foreground hover:text-foreground active:scale-95 transition-all"
              >
                <Menu className="h-5 w-5" />
              </button>

              <form onSubmit={onSearch} className="relative flex-1 min-w-0">
                <div className="relative w-full flex items-center">
                  <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                  <input
                    id="main-search-input"
                    type="text"
                    inputMode="search"
                    dir="ltr"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                    }}
                    onKeyDown={(e) => {
                      // Ensure spacebar and cursor navigation are never intercepted by global shortcut listeners
                      e.stopPropagation();
                    }}
                    placeholder="Search songs, artists, podcasts..."
                    className="h-10 w-full rounded-xl border border-hair bg-card pl-10 pr-16 text-base md:text-sm text-foreground shadow-xs placeholder:text-muted-foreground focus:border-primary focus:ring-2 focus:ring-primary/10 focus:outline-none transition-all"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                    {searching ? (
                      <Loader2 className="h-4 w-4 animate-spin text-primary mr-1" />
                    ) : query ? (
                      <button
                        type="button"
                        onClick={() => clearSearch()}
                        className="text-muted-foreground hover:text-foreground active:text-foreground p-1.5 rounded-full hover:bg-chip"
                        aria-label="Clear search"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    ) : null}
                    {/* Hands-free Voice Search Button */}
                    <VoiceSearchButton
                      onTranscript={(dictatedText) => {
                        setQuery(dictatedText);
                        setSearchFilter("all");
                        saveRecentSearch(dictatedText);
                        void searchFor(dictatedText, "songs", "all");
                      }}
                    />
                  </div>
                </div>
              </form>

              {/* Unified Profile & Settings Avatar — always accessible on Search Tab */}
              <button
                type="button"
                onClick={() => setShowAccountSheet(true)}
                aria-label="Profile and Settings"
                title="Profile, Settings & Account"
                className="flex lg:hidden h-10 w-10 shrink-0 items-center justify-center rounded-full bg-chip hover:bg-chip-strong border border-hair-strong text-foreground overflow-hidden active:scale-95 transition-all ring-2 ring-primary/40 shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary min-h-[40px] min-w-[40px]"
              >
                {auth.profile?.avatar_url ? (
                  <img src={auth.profile.avatar_url} alt="Profile" className="h-full w-full object-cover" />
                ) : (
                  <span className="text-xs font-bold text-foreground tracking-wide">
                    {((auth.profile?.display_name && auth.profile.display_name !== "Google Listener"
                      ? auth.profile.display_name[0]
                      : auth.email && auth.email !== "listener@google.com"
                        ? auth.email[0]
                        : "U") || "U").toUpperCase()}
                  </span>
                )}
              </button>
            </div>
          </div>
        )}

        <main 
          className="relative flex-1 overflow-y-auto overflow-x-hidden pb-[calc(136px+var(--mm-inset-bottom,0px))] lg:pb-24"
          {...pullToRefreshProps}
        >
          <ErrorBoundary>
            {/* Pull-to-refresh indicator */}
            {isPulling && (
              <div className="fixed top-20 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 px-4 py-2 rounded-full bg-primary/20 border border-primary/30 backdrop-blur-md animate-fade-in">
                <RefreshCw className="h-4 w-4 text-primary animate-spin" />
                <span className="text-xs font-medium text-primary">Refreshing...</span>
              </div>
            )}
            
            <div className="relative w-full px-4 py-5 sm:px-6 pb-2">
              {message && (
                <div className="pointer-events-auto fixed bottom-36 left-1/2 z-50 -translate-x-1/2 animate-in fade-in slide-in-from-bottom-2 duration-300">
                  <div className="flex items-center gap-3 rounded-full border border-hair-strong bg-card/95 px-5 py-2.5 shadow-2xl backdrop-blur-md">
                    <p className="text-xs font-medium text-card-foreground">
                      {message}
                    </p>
                    {undoLabel && (
                      <button
                        type="button"
                        onClick={handleUndo}
                        className="text-xs font-semibold text-primary hover:underline transition-colors"
                      >
                        {undoLabel}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Option 3: Offline Mode Status Banner */}
              {isOffline && (
                <div
                  role="status"
                  aria-live="polite"
                  className="mb-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-2xl border border-amber-500/20 bg-amber-500/10 px-4 py-3 backdrop-blur-md text-amber-200 shadow-sm animate-fade-in"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-400">
                      <WifiOff className="h-4 w-4" />
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-amber-100 flex items-center gap-1.5">
                        Offline Mode
                        <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse" />
                      </p>
                      <p className="text-[11px] text-amber-200/80 leading-snug">
                        No internet connection. Playing your downloaded & saved music.
                      </p>
                    </div>
                  </div>
                  {downloadedTracks.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setTab("downloads")}
                      className="ml-auto sm:ml-0 shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 active:scale-95 px-3 py-1.5 text-xs font-medium text-amber-100 transition-all border border-amber-500/30"
                    >
                      <span>Downloads ({downloadedTracks.length})</span>
                    </button>
                  )}
                </div>
              )}

              {/* FOR YOU TAB */}
              {tab === "foryou" && (
                <div className={cn("space-y-6", tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                  {selectedMood ? (
                    <MoodDetailView
                      mood={selectedMood}
                      tracks={moodTracks}
                      loading={moodLoading}
                      error={moodError}
                      currentId={current?.id}
                      isPlaying={player.isPlaying}
                      likedIds={likedIds}
                      dislikedIds={dislikedIds}
                      playlists={playlists}
                      downloadedIds={downloadedIds}
                      downloadingIds={downloadingIds}
                      userLanguage={settings.languages?.length > 0 ? settings.languages.join(", ") : undefined}
                      onBack={() => setSelectedMood(null)}
                      onPlayAll={() => {
                        if (moodTracks.length > 0) {
                          if (player.isPlaying && moodTracks.some((t) => t.id === current?.id)) {
                            pause();
                          } else if (current && moodTracks.some((t) => t.id === current?.id)) {
                            play();
                          } else {
                            const moodSource = selectedMood ? `mood:${selectedMood.label}` : "mood";
                            startQueue(moodTracks, 0, moodSource);
                          }
                        }
                      }}
                      onShuffle={() => {
                        if (moodTracks.length > 0) {
                          const shuffled = [...moodTracks].sort(() => Math.random() - 0.5);
                          const moodSource = selectedMood ? `mood:${selectedMood.label}` : "mood";
                          startQueue(shuffled, 0, moodSource);
                        }
                      }}
                      onPlayTrack={(track, i) => {
                        if (current?.id === track.id) {
                          if (player.isPlaying) {
                            setShowFullScreen(true);
                          } else {
                            play();
                          }
                          return;
                        }
                        const moodSource = selectedMood ? `mood:${selectedMood.label}` : "mood";
                        startQueue(moodTracks, i, moodSource);
                      }}
                      onToggleLike={handleToggleLike}
                      onToggleDislike={handleToggleDislike}
                      onArtistClick={openArtist}
                      onAddToPlaylist={handleAddToPlaylist}
                      onCreatePlaylistWith={(track) => setCreatePlaylistTrack(track)}
                      onAddToQueue={(track) => enqueue([track])}
                      onDownload={(track) => void handleDownload(track)}
                      onRemoveDownload={(track) => setDeleteConfirmTrack(track)}
                      onRetry={() => {
                        if (selectedMood) void handleSelectMood(selectedMood, false);
                      }}
                    />
                  ) : (
                    <>
                      {/* Greeting & Moods */}
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div>
                          <div className="flex items-center gap-2 mb-1">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-purple-500/15 text-purple-600 dark:text-purple-300 border border-purple-500/25">
                              <Music2 className="h-3 w-3" />
                              Melody Music
                            </span>
                          </div>
                          <h1 suppressHydrationWarning className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                            Good {new Date().getHours() < 12 ? "morning" : new Date().getHours() < 18 ? "afternoon" : "evening"}, <span className="text-animated-gradient">{auth.profile?.display_name?.split(" ")[0] || "Listener"}</span>
                          </h1>
                          <p className="text-xs text-muted-foreground font-normal mt-0.5">
                            {likes.length === 0 && history.length === 0 && downloadedTracks.length === 0
                              ? "Fresh new releases & recently popular hits"
                              : (dailyMixDirty || madeForYouDirty)
                                ? "Your likes & downloads updated — tap Refresh for new picks"
                                : "Recommended based on your likes, downloads & listening"}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            className={cn(
                              "relative rounded-full text-xs font-normal button-modern-hover active:scale-95 transition-all",
                              (dailyMixDirty || madeForYouDirty) && !(recLoading || dailyMixLoading)
                                ? "bg-primary/15 text-primary hover:bg-primary/25 border border-primary/40 font-medium shadow-xs"
                                : "bg-chip-subtle text-secondary-foreground hover:bg-chip-strong hover:text-foreground border-hair",
                            )}
                            onClick={() => void loadHomeFeeds(undefined, Date.now())}
                            disabled={recLoading || dailyMixLoading}
                            title={(dailyMixDirty || madeForYouDirty) ? "Update recommendations with your latest likes & downloads" : "Refresh recommendations"}
                          >
                            {recLoading || dailyMixLoading ? (
                              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin text-muted-foreground" />
                            ) : (dailyMixDirty || madeForYouDirty) ? (
                              <RotateCw className="mr-1.5 h-3.5 w-3.5 text-primary" />
                            ) : null}
                            {(dailyMixDirty || madeForYouDirty) && !(recLoading || dailyMixLoading) ? "Update Mix" : "Refresh"}
                            {(dailyMixDirty || madeForYouDirty) && !(recLoading || dailyMixLoading) && (
                              <span className="ml-1.5 h-1.5 w-1.5 rounded-full bg-primary animate-pulse" aria-hidden="true" />
                            )}
                          </Button>
                        </div>
                      </div>

                      {/* 1-Tap Mood & Vibe Selector (Spotify / YouTube Music style) */}
                      <MoodCardsSection
                        activeMood={activeMood}
                        loadingMood={loadingMood}
                        isPlaying={player.isPlaying}
                        onSelectMood={(item) => void handleSelectMood(item)}
                      />

                      {/* Home Sections — mobile horizontal scroll */}
                      <MobileHomeSections
                        dailyMix={dailyMixTracks}
                        freshVoices={freshVoicesTracks}
                        recommended={recs}
                        offlineMix={offlineMix}
                        dailyMixLoading={dailyMixLoading}
                        freshVoicesLoading={freshVoicesLoading}
                        recLoading={recLoading}
                        dailyMixUpdated={dailyMixDirty}
                        madeForYouUpdated={madeForYouDirty}
                        onRefreshDailyMix={handleRefreshDailyMix}
                        onRefreshFreshVoices={handleRefreshFreshVoices}
                        onRefreshMadeForYou={handleRefreshMadeForYou}
                        userLanguages={settings.languages}
                        onArtistClick={(artist: JioSaavnArtist) => {
                          setTab("search");
                          setQuery(artist.name);
                          setSearchFilter("all");
                          saveRecentSearch(artist.name);
                          void searchFor(artist.name, "songs", "all", 60);
                        }}
                        onPlayTrack={(track, sectionTracks, i) => {
                          if (current?.id === track.id) {
                            if (player.isPlaying) {
                              setShowFullScreen(true);
                            } else {
                              play();
                            }
                            return;
                          }
                          const source =
                            sectionTracks === dailyMixTracks
                              ? "daily-mix"
                              : sectionTracks === freshVoicesTracks
                                ? "discover"
                                : sectionTracks === offlineMix
                                  ? "offline-mix"
                                  : "made-for-you";
                          startQueue(sectionTracks, i, source);
                        }}
                        onToggleLike={handleToggleLike}
                        onOpenOptions={(t) => setOptionsTrack(t)}
                        likedIds={likedIds}
                        downloadedIds={downloadedIds}
                        downloadingIds={downloadingIds}
                        downloadProgress={downloadProgress}
                        currentId={current?.id ?? null}
                        isPlaying={player.isPlaying}
                        loading={!hydrated || (recLoading && recs.length === 0 && dailyMixTracks.length === 0 && freshVoicesTracks.length === 0)}
                      />

                      {/* Explore More Songs for low-bandwidth incremental discovery */}
                      {recs.length > 0 && (
                        <div className="flex flex-col items-center justify-center pt-2 pb-6 gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void loadMoreRecommendations()}
                            disabled={loadingMoreRecs || exploreExhausted}
                            className="rounded-full border-hair bg-chip-subtle px-5 py-2 text-xs font-normal text-secondary-foreground hover:bg-chip-strong hover:text-foreground transition-all shadow-md"
                          >
                            {loadingMoreRecs ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin text-primary" /> : null}
                            {exploreExhausted ? "All caught up" : "Explore more songs"}
                          </Button>
                          {exploreExhausted && (
                            <p className="text-[11px] text-muted-foreground">You've explored all currently available recommendations.</p>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

            {/* EXPLORE TAB */}
            {tab === "explore" && (
              <div className={cn("space-y-5 pt-1", tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                <div className="flex items-center justify-between pb-1">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-purple-500/15 text-purple-600 dark:text-purple-300 border border-purple-500/25">
                        <Compass className="h-3 w-3" />
                        Melody Music
                      </span>
                    </div>
                    <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                      Explore & Discover
                    </h1>
                    <p className="text-xs text-muted-foreground font-normal mt-0.5">
                      Top charts, fresh releases & golden classics in Melody Music
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="rounded-full bg-chip-subtle text-secondary-foreground hover:bg-chip-strong hover:text-foreground border-hair text-xs font-normal"
                      onClick={() => void loadExploreFeeds(Date.now(), "all")}
                      disabled={exploreLoading}
                      aria-label="Refresh Explore"
                      title="Refresh Explore"
                    >
                      <RotateCw className={cn("mr-1.5 h-3.5 w-3.5", exploreLoading ? "animate-spin text-primary" : "text-muted-foreground")} />
                      Refresh
                    </Button>
                  </div>
                </div>

                <ExploreSections
                  trending={trendingList}
                  oldSongs={oldSongsList.length > 0 ? (oldSongsList.some(isOldEraTrack) ? oldSongsList.filter(isOldEraTrack) : oldSongsList) : []}
                  newReleases={mixTracks.newrelease || []}
                  onRefreshTrending={handleRefreshTrending}
                  trendingLoading={trendingLoading || exploreLoading}
                  onRefreshNewReleases={handleRefreshNewReleases}
                  newReleasesLoading={newReleasesLoading || exploreLoading}
                  onRefreshOldSongs={handleRefreshOldSongs}
                  oldSongsLoading={oldSongsLoading || exploreLoading}
                  onPlayTrack={(track, sectionTracks, i) => {
                    if (current?.id === track.id) {
                      if (player.isPlaying) {
                        setShowFullScreen(true);
                      } else {
                        play();
                      }
                      return;
                    }
                    const source =
                      sectionTracks === trendingList
                        ? "trending"
                        : sectionTracks === oldSongsList
                          ? "old-songs"
                          : "new-releases";
                    startQueue(sectionTracks, i, source);
                  }}
                  onOpenOptions={(t) => setOptionsTrack(t)}
                  onToggleLike={handleToggleLike}
                  likedIds={likedIds}
                  downloadedIds={downloadedIds}
                  downloadingIds={downloadingIds}
                  downloadProgress={downloadProgress}
                  currentId={current?.id ?? null}
                  isPlaying={player.isPlaying}
                  loading={!hydrated || (exploreLoading && trendingList.length === 0 && oldSongsList.length === 0 && (!mixTracks.newrelease || mixTracks.newrelease.length === 0))}
                  onLoadMoreTrending={loadMoreExploreSongs}
                  loadingMoreTrending={loadingMoreExplore}
                  exploreExhaustedTrending={exploreExhaustedTrending}
                />
              </div>
            )}

            {/* SEARCH TAB */}
            {tab === "search" && (
              <div className={cn(tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                <SearchResults
                results={results}
                loading={searching}
                query={query}
                selectedFilter={searchFilter}
                userHistory={history}
                userLikes={likes}
                userLanguages={settings.languages}
                onOpenLanguages={() => setTab("languages")}
                onFilterChange={(newFilter) => {
                  setSearchFilter(newFilter);
                  if (query.trim()) {
                    void searchFor(query, "songs", newFilter);
                  }
                }}
                onPlayTrack={(track, i) => {
                  if (current?.id === track.id) {
                    if (player.isPlaying) {
                      setShowFullScreen(true);
                    } else {
                      play();
                    }
                    return;
                  }
                  startQueue(results, i, "search");
                }}
                onToggleLike={handleToggleLike}
                onOpenOptions={(t) => setOptionsTrack(t)}
                likedIds={likedIds}
                downloadedIds={downloadedIds}
                downloadingIds={downloadingIds}
                downloadProgress={downloadProgress}
                currentId={current?.id ?? null}
                isPlaying={player.isPlaying}
                onClear={() => clearSearch()}
                onSearch={(q, type) => {
                  setQuery(q);
                  setSearchFilter("all");
                  saveRecentSearch(q);
                  void searchFor(q, type, "all");
                }}
                hasMore={Boolean(searchContinuation) || results.length >= 10}
                loadingMore={loadingMoreSearch}
                onLoadMore={() => void loadMoreResults()}
                onLaunchDj={handleLaunchDj}
                djLoading={djLoading}
              />
              </div>
            )}

            {/* MIXES TAB */}
            {tab === "mixes" && (
              <div className={cn(tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                <MixesPanel
                active={mix}
                tracks={visibleMix}
                loading={mixLoading}
                currentId={current?.id}
                isPlaying={player.isPlaying}
                likedIds={likedIds}
                dislikedIds={dislikedIds}
                playlists={playlists}
                onSelect={(id) => {
                  setMix(id);
                  if (id !== "replay" && mixTracks[id].length === 0) void loadMix(id);
                }}
                onRefresh={() => {
                  if (mix !== "replay") void loadMix(mix);
                }}
                onPlayAll={() => startQueue(visibleMix, 0, "mix")}
                onPlay={(track, i) => {
                  if (current?.id === track.id) {
                    if (player.isPlaying) {
                      setShowFullScreen(true);
                    } else {
                      play();
                    }
                    return;
                  }
                  startQueue(visibleMix, i, "mix");
                }}
                onToggleLike={handleToggleLike}
                onToggleDislike={handleToggleDislike}
                onArtistClick={openArtist}
                onAddToPlaylist={handleAddToPlaylist}
                onAddToQueue={(track) => enqueue([track], "mix")}
                onCreatePlaylistWith={(track) => {
                  setCreatePlaylistTrack(track);
                }}
              />
              </div>
            )}

            {/* STORIES TAB */}
            {tab === "stories" && (
              <div className={cn(tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                <StoriesSection
                  currentTrackId={current?.id}
                  isPlaying={player.isPlaying}
                  onPlayChapter={handlePlayStoryChapter}
                />
              </div>
            )}

            {/* PODCASTS TAB */}
            {tab === "podcasts" && (
              <div className={cn(tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                <PodcastsPanel
                currentTrackId={current?.id}
                isPlaying={player.isPlaying}
                onPlayEpisode={handlePlayPodcastEpisode}
                onPause={pause}
                onResume={play}
                podcastHistory={podcastHistory}
                onClearPodcastHistory={clearPodcastHistory}
                onPlayHistoryTrack={handlePlayPodcastHistory}
                userLanguages={settings.languages}
                onOpenSettings={() => setShowSettings(true)}
                targetShow={podcastTargetShow}
                onClearTargetShow={() => setPodcastTargetShow(null)}
              />
              </div>
            )}

            {/* PLAYLISTS TAB */}
            {tab === "playlists" && (
              <div className={cn(tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                <PlaylistsPanel
                playlists={playlists}
                currentId={current?.id}
                isPlaying={player.isPlaying}
                onCreate={(name) => createPlaylist(name)}
                onRename={renamePlaylist}
                onDelete={deletePlaylist}
                onRemoveTrack={removeTrackWithUndo}
                onRemoveMany={removeManyFromPlaylist}
                onMoveMany={moveTracksToPlaylist}
                onAddToQueue={enqueue}
                onReorder={reorderPlaylist}
                onPlay={(tracks, i, plName) => {
                  const plSource = plName ? `playlist:${plName}` : "playlist";
                  startQueue(tracks, i, plSource);
                }}
              />
              </div>
            )}

            {/* LANGUAGES TAB */}
            {tab === "languages" && (
              <div className={cn(tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                <LanguagesPanel
                settings={settings}
                onChangeSettings={updateSettings}
                onPlay={(tracks, i) => startQueue(tracks, i, "languages")}
                currentId={current?.id}
                isPlaying={player.isPlaying}
                likedIds={likedIds}
                dislikedIds={dislikedIds}
                playlists={playlists}
                onToggleLike={handleToggleLike}
                onToggleDislike={handleToggleDislike}
                onArtistClick={openArtist}
                onAddToPlaylist={handleAddToPlaylist}
                onAddToQueue={(track) => enqueue([track])}
                onCreatePlaylistWith={(track) => {
                  setCreatePlaylistTrack(track);
                }}
                downloadedIds={downloadedIds}
                downloadingIds={downloadingIds}
                downloadProgress={downloadProgress}
                onDownload={(track) => void handleDownload(track)}
                onRemoveDownload={(track) => setDeleteConfirmTrack(track)}
              />
              </div>
            )}

            {/* MOBILE LIBRARY TAB */}
            {tab === "library" && (
              <div className={cn(tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                <MobileLibrary
                likes={likes}
                history={history}
                playlists={playlists}
                downloads={downloadedTracks.map((t) => ({ track: t, size: 0, savedAt: Date.now() }))}
                currentId={current?.id ?? null}
                isPlaying={player.isPlaying}
                onNavigateSection={handleMobileLibraryNav}
                onOpenOptions={(t) => setOptionsTrack(t)}
                onPlayTrack={(tracks, i) => {
                  if (current?.id === tracks[i]?.id) {
                    if (player.isPlaying) {
                      setShowFullScreen(true);
                    } else {
                      play();
                    }
                    return;
                  }
                  startQueue(tracks, i, tracks === history ? "history" : "library");
                }}
              />
              </div>
            )}

            {/* PROFILE TAB (Screen 12 from reference images) */}
            {tab === "profile" && (
              <div className={cn(tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                <ProfilePanel
                  userName={userNameDisplay}
                  userEmail={auth.email}
                  userAvatar={auth.profile?.avatar_url ?? null}
                  likedSongsCount={likes.length}
                  onNavigate={setTab}
                  onOpenSettings={() => setShowSettings(true)}
                  onSignIn={() => {
                    setAuthModalMode("signin");
                    setShowAuthModal(true);
                  }}
                  onSignOut={async () => {
                    await auth.signOut();
                    setMessage("Signed out successfully");
                    setTimeout(() => setMessage(null), 3000);
                  }}
                  isCloudAuth={auth.isCloudAuth}
                  onOpenInstallApp={handleOpenInstallApp}
                  onCheckForUpdates={async () => {
                    setMessage("Checking for updates...");
                    const res = await checkForAppUpdate({ force: true });
                    if (res.isUpdateAvailable && res.latestRelease) {
                      setUpdateRelease(res.latestRelease);
                      setShowUpdateModal(true);
                      setMessage(null);
                    } else if (res.error) {
                      setMessage("Could not check updates. Please try again later.");
                      setTimeout(() => setMessage(null), 3000);
                    } else {
                      setMessage(`MelodyMap v${res.currentVersion} is up to date!`);
                      setTimeout(() => setMessage(null), 3000);
                    }
                  }}
                />
              </div>
            )}

            {/* FAVOURITES / HISTORY / DOWNLOADS TABS (TrackList) */}
            {(tab === "likes" || tab === "history" || tab === "downloads") && (
              <div className={cn("space-y-4", tabDirection === 'right' ? "animate-slide-right" : "animate-slide-left")}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <h2 className="text-xl font-bold text-foreground">
                      {tab === "likes"
                        ? "Your Favourites"
                        : tab === "downloads"
                          ? "Downloaded Songs"
                          : "Recently Played"}
                    </h2>
                  </div>
                  {tab === "history" && history.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        if (typeof window !== "undefined" && window.confirm("Clear playback history?")) {
                          clearHistory();
                        }
                      }}
                      className="text-xs text-muted-foreground hover:text-foreground"
                    >
                      Clear history
                    </Button>
                  )}
                </div>

                {/* History in-tab real-time search bar */}
                {tab === "history" && history.length > 0 && (
                  <div className="relative flex items-center w-full">
                    <Search className="absolute left-3.5 h-4 w-4 text-muted-foreground pointer-events-none" />
                    <input
                      type="text"
                      value={historyQuery}
                      onChange={(e) => setHistoryQuery(e.target.value)}
                      placeholder="Search listening history..."
                      className="w-full rounded-xl bg-card border border-hair pl-10 pr-9 py-2 text-base md:text-sm text-foreground shadow-xs placeholder:text-muted-foreground focus:border-primary focus:ring-2 focus:ring-primary/10 focus:outline-none transition-all"
                    />
                    {historyQuery && (
                      <button
                        type="button"
                        onClick={() => setHistoryQuery("")}
                        className="absolute right-2.5 p-1 rounded-full text-muted-foreground hover:text-foreground hover:bg-chip transition-colors"
                        title="Clear history search"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}

                <TrackList
                  tracks={visible}
                  variant={tab === "downloads" ? "minimal" : "standard"}
                  currentId={current?.id}
                  isPlaying={player.isPlaying}
                  likedIds={likedIds}
                  dislikedIds={dislikedIds}
                  downloadedIds={downloadedIds}
                  downloadingIds={downloadingIds}
                  downloadProgress={downloadProgress}
                  onDownload={(track) => void handleDownload(track)}
                  onRemoveDownload={(track) => setDeleteConfirmTrack(track)}
                  onOpenOptions={(t) => setOptionsTrack(t)}
                  onPlay={(track, i) => {
                    if (current?.id === track.id) {
                      if (player.isPlaying) {
                        setShowFullScreen(true);
                      } else {
                        play();
                      }
                      return;
                    }
                    const source =
                      tab === "history"
                        ? "history"
                        : tab === "likes"
                          ? "likes"
                          : tab === "downloads"
                            ? "downloads"
                            : "library";
                    startQueue(visible, i, source);
                  }}
                  onToggleLike={handleToggleLike}
                  onToggleDislike={(track) => {
                    handleToggleDislike(track);
                    setRecs((prev) => prev.filter((t) => t.id !== track.id));
                  }}
                  onArtistClick={openArtist}
                  playlists={playlists}
                  onAddToPlaylist={handleAddToPlaylist}
                  onAddToQueue={(track) => enqueue([track])}
                  onCreatePlaylistWith={(track) => setCreatePlaylistTrack(track)}
                  emptyMessage={
                    tab === "likes"
                      ? "Tap the heart on any song to save your favourites."
                      : tab === "downloads"
                        ? "No downloaded songs yet. Tap the 3 dots on any song and choose 'Download' to listen offline and save to your phone."
                        : historyQuery
                          ? `No songs found matching "${historyQuery}" in your history.`
                          : "Songs you listen to will appear here."
                  }
                />
              </div>
            )}
          </div>
        </ErrorBoundary>
      </main>
      </div>

      {/* Mini Player — docked above bottom nav when a track is loaded */}
      {current && (
        <MiniPlayer
          track={current}
          isPlaying={player.isPlaying}
          isLoading={player.isLoading}
          liked={isTrackLiked(current, likedIds, likes)}
          position={player.position}
          duration={player.duration}
          onTogglePlay={togglePlay}
          onToggleLike={() => current && handleToggleLike(current)}
          onNext={goNext}
          onPrevious={goPrev}
          onOpenPlayer={() => setShowFullScreen(true)}
          onOpenEqualizer={() => setShowEqualizer(true)}
          onOpenJam={() => setShowJamModal(true)}
          jamActive={!!jam.session}
          onSeek={(s) => {
            player.seek(s);
            jam.notifySeek(s);
          }}
          onPodcastChannelClick={(t) =>
            openPodcastShow({ id: t.podcastId, title: t.album || t.artist })
          }
          onArtistClick={openArtist}
          sidebarCollapsed={sidebarCollapsed}
        />
      )}

      {/* Floating Picture-in-Picture Mini Player */}
      {showFloatingMini && !showFullScreen && current && (
        <FloatingMiniPlayer
          track={current}
          isPlaying={player.isPlaying}
          isLoading={player.isLoading}
          liked={isTrackLiked(current, likedIds, likes)}
          position={player.position}
          duration={player.duration}
          volume={volume}
          onTogglePlay={togglePlay}
          onToggleLike={() => current && handleToggleLike(current)}
          onNext={goNext}
          onPrevious={goPrev}
          onSeek={(s) => player.seek(s)}
          onVolumeChange={(v) => {
            setVolume(v);
            applyVolume(v);
          }}
          onOpenFullScreen={() => {
            setShowFloatingMini(false);
            setShowFullScreen(true);
          }}
          onClose={() => setShowFloatingMini(false)}
        />
      )}

      {/* Floating Download Notification Pill */}
      {activeDownloadTrack && (
        <DownloadFloatingPill
          track={activeDownloadTrack.track}
          progress={downloadProgress[activeDownloadTrack.track.id]}
          isDone={activeDownloadTrack.isDone}
          onClose={() => setActiveDownloadTrack(null)}
        />
      )}

      {/* 5-Tab Bottom Navigation */}
      <MobileNav
        activeTab={tab}
        onNavigate={setTab}
        hasTrack={!!current}
      />

      {/* SUSPENSE-WRAPPED CODE-SPLIT MODALS & PANELS */}
      <Suspense fallback={null}>
        {/* FULL SCREEN PLAYER MODAL */}
        {showFullScreen && (
          <FullScreenPlayer
            track={current ?? null}
            isPlaying={player.isPlaying}
            isLoading={player.isLoading}
            liked={isTrackLiked(current, likedIds, likes)}
            position={player.position}
            duration={player.duration}
            volume={volume}
            playbackSpeed={player.playbackSpeed}
            playlistName={activePlaybackSource}
            shuffle={shuffle}
            repeatMode={repeatMode}
            onToggleShuffle={toggleShuffle}
            onToggleRepeat={toggleRepeat}
            onTogglePlay={togglePlay}
            onToggleLike={() => current && handleToggleLike(current)}
            onNext={goNext}
            onPrevious={goPrev}
            onSeek={(s) => player.seek(s)}
            onSkipForward={player.skipForward}
            onSkipBackward={player.skipBackward}
            onSpeedChange={player.setSpeed}
            onVolumeChange={(v) => {
              setVolume(v);
              applyVolume(v);
            }}
            onClose={() => setShowFullScreen(false)}
            onOpenQueue={() => setShowQueue((v) => !v)}
            isQueueOpen={showQueue}
            onOpenLyrics={() => setShowLyrics(true)}
            onOpenSleepTimer={() => setShowSleepTimer(true)}
            onOpenEqualizer={() => setShowEqualizer(true)}
            onOpenPip={() => {
              setShowFullScreen(false);
              setShowFloatingMini(true);
            }}
            onOpenShortcuts={() => setShowShortcuts(true)}
            onOpenOptions={(t) => setOptionsTrack(t)}
            onAddToPlaylist={(t) => setCreatePlaylistTrack(t)}
            onShare={(t, snippet) => {
              setShareLyricSnippet(snippet);
              setShareTrack(t);
            }}
            onPodcastChannelClick={(t) =>
              openPodcastShow({ id: t.podcastId, title: t.album || t.artist })
            }
            onArtistClick={(artist, t) => openArtist(artist, t ?? current ?? undefined)}
            canNext={canNext}
            canPrevious={canPrev}
          />
        )}

        {/* SONG OPTIONS BOTTOM SHEET */}
        <SongOptionsModal
          open={!!optionsTrack}
          track={optionsTrack}
          isLiked={isTrackLiked(optionsTrack, likedIds, likes)}
          isDownloaded={downloadedIds.has(optionsTrack?.id ?? "")}
          isDownloading={downloadingIds.has(optionsTrack?.id ?? "")}
          downloadProgress={optionsTrack ? downloadProgress[optionsTrack.id] : undefined}
          onClose={() => setOptionsTrack(null)}
          onToggleLike={(t) => handleToggleLike(t)}
          onAddToPlaylist={(t) => setCreatePlaylistTrack(t)}
          onDownload={(t) =>
            downloadedIds.has(t.id) ? setDeleteConfirmTrack(t) : void handleDownload(t)
          }
          onAddToQueue={(t) => enqueue([t], getTrackSource(t.id))}
          onStartRadio={(t) => void handleStartSongRadio(t)}
          onOpenLyrics={(t) => {
            if (!current || current.id !== t.id) {
              playSong(t, undefined, getTrackSource(t.id));
            }
            setShowLyrics(true);
          }}
          onOpenSleepTimer={() => setShowSleepTimer(true)}
          onGoToArtist={(artist, t) => openArtist(artist, t ?? optionsTrack ?? undefined)}
          onShare={(t) => {
            setShareLyricSnippet(undefined);
            setShareTrack(t);
          }}
          onDeleteFromLibrary={(t) => {
            if (likedIds.has(t.id)) handleToggleLike(t);
          }}
        />

        {/* FLOATING DOWNLOAD PROGRESS PILL */}
        <DownloadFloatingPill
          track={activeDownloadTrack?.track ?? null}
          progress={activeDownloadTrack ? downloadProgress[activeDownloadTrack.track.id] : undefined}
          isDone={activeDownloadTrack?.isDone}
          onClose={() => setActiveDownloadTrack(null)}
        />

        {/* SLEEP TIMER MODAL */}
        <SleepTimerModal
          open={showSleepTimer}
          volume={volume}
          onVolumeChange={(v) => {
            setVolume(v);
            applyVolume(v);
          }}
          onClose={() => setShowSleepTimer(false)}
          onSleep={() => {
            sleepTimerHaltedRef.current = true;
            pause();
            setMessage("Sleep timer ended — playback stopped.");
            setTimeout(() => setMessage(null), 5000);
          }}
        />

        {/* SHARE SONG MODAL */}
        <ShareModal
          open={!!shareTrack}
          track={shareTrack}
          lyricsSnippet={shareLyricSnippet}
          onClose={() => {
            setShareTrack(null);
            setShareLyricSnippet(undefined);
          }}
        />

        {/* CONFIRM DELETE DOWNLOAD MODAL (2-STEP CONFIRMATION) */}
        <ConfirmDeleteModal
          open={!!deleteConfirmTrack}
          track={deleteConfirmTrack}
          onClose={() => setDeleteConfirmTrack(null)}
          onConfirm={(track) => {
            void handleRemoveDownload(track);
            setDeleteConfirmTrack(null);
          }}
        />

        {/* ADD TO PLAYLIST MODAL */}
        <AddToPlaylistModal
          open={!!createPlaylistTrack}
          track={createPlaylistTrack}
          playlists={playlists}
          onClose={() => setCreatePlaylistTrack(null)}
          onCreatePlaylist={(name, tracks) => {
            createPlaylist(name, tracks ?? (createPlaylistTrack ? [createPlaylistTrack] : []));
            setMessage(`Created playlist "${name}"`);
            setTimeout(() => setMessage(null), 3000);
          }}
          onAddToPlaylist={(playlistId, track) => {
            handleAddToPlaylist(playlistId, track);
            const pl = playlists.find((p) => p.id === playlistId);
            setMessage(`Added to "${pl?.name ?? "playlist"}"`);
            setTimeout(() => setMessage(null), 3000);
          }}
        />

        {/* GUEST SIGN-IN PROMPT MODAL */}
        <GuestSignInPromptModal
          open={guestPromptOpen}
          onClose={() => setGuestPromptOpen(false)}
          actionTitle={guestPromptDetails.title}
          actionDescription={guestPromptDetails.description}
        />

        {/* LYRICS PANEL */}
        {showLyrics && current && (
          <LyricsPanel
            trackId={current.id}
            trackTitle={current.title}
            trackArtist={current.artist}
            currentTime={player.position}
            isPlaying={player.isPlaying}
            onSeek={(s) => player.seek(s)}
            onClose={() => setShowLyrics(false)}
          />
        )}

        {/* 10-BAND AUDIO EQUALIZER & FX MODAL */}
        <EqualizerModal
          open={showEqualizer}
          onOpenChange={setShowEqualizer}
          settings={player.equalizerSettings}
          onPresetChange={player.setEqualizerPreset}
          onBandGainChange={player.setBandGain}
          onToggleEnabled={player.toggleEqualizer}
          onCrossfadeChange={player.setCrossfadeDuration}
          onQualityChange={player.setAudioQuality}
          onSpatialModeChange={player.setSpatialMode}
        />

        {/* SETTINGS & AI RECOMMENDATION TUNING MODAL */}
        <SettingsModal
          open={showSettings}
          onOpenChange={setShowSettings}
          settings={settings}
          onUpdateSettings={updateSettings}
          onResetSettings={resetSettings}
          onApplyRecs={() => void loadRecommendations()}
          recLoading={recLoading}
          onOpenLanguages={() => setTab("languages")}
          continuous={continuous}
          onContinuousChange={(v) => {
            setContinuous(v);
            safeStorage.setItem("melodymap.continuous.v1", String(v));
          }}
          onOpenEqualizer={() => setShowEqualizer(true)}
          onOpenSleepTimer={() => setShowSleepTimer(true)}
          onOpenShortcuts={() => setShowShortcuts(true)}
          crossfade={player.equalizerSettings.crossfade}
          onCrossfadeChange={player.setCrossfadeDuration}
          userId={auth.userId}
          userEmail={auth.email}
          userProfile={auth.profile}
          onUpdateProfile={auth.updateProfile}
          onUpdatePassword={auth.updatePassword}
          onSignOut={auth.signOut}
          onOpenUpdateModal={(rel) => {
            setUpdateRelease(rel);
            setShowUpdateModal(true);
          }}
          onLibraryRestored={() => {
            setShowSettings(false);
            void loadRecommendations();
          }}
        />

        {/* UNIFIED ACCOUNT & SETTINGS SHEET */}
        <AccountSheet
          open={showAccountSheet}
          onOpenChange={setShowAccountSheet}
          onOpenSettings={() => setShowSettings(true)}
          onOpenEqualizer={() => setShowEqualizer(true)}
          onOpenJam={() => setShowJamModal(true)}
          onOpenSleepTimer={() => setShowSleepTimer(true)}
          onOpenLanguages={() => setTab("languages")}
          onOpenFeedback={() => {
            setFeedbackManualMode(true);
            setShowFeedbackSheet(true);
          }}
          onOpenInstallApp={handleOpenInstallApp}
          onSignIn={() => {
            setAuthModalMode("signin");
            setShowAuthModal(true);
          }}
          onSignOut={async () => {
            await auth.signOut();
            setMessage("Signed out successfully");
            setTimeout(() => setMessage(null), 3000);
          }}
          jamActive={!!jam.session}
          jamParticipantsCount={jam.participants.length}
        />

        {/* IN-APP MODAL AUTH (LOGIN, SIGN UP & ACCOUNT PROFILE) */}
        <AuthModal
          open={showAuthModal}
          onOpenChange={setShowAuthModal}
          defaultMode={authModalMode}
        />


        {/* NEW USER ONBOARDING MODAL (SONG LANGUAGES & FAVOURITE ARTISTS) */}
        <OnboardingModal
          open={showOnboarding}
          onOpenChange={setShowOnboarding}
          currentLanguages={settings.languages}
          currentArtists={settings.artists}
          onSave={(data) => {
            updateSettings({ languages: data.languages, artists: data.artists });
            safeStorage.setItem("melodymap.onboarded.v1", "true");
            setShowOnboarding(false);
            setMessage("Preferences saved! Loading your personalized music...");
            setTimeout(() => setMessage(null), 3500);
            void loadRecommendations();
          }}
          onOpenSettings={() => {
            setShowOnboarding(false);
            setShowSettings(true);
          }}
        />

        {/* KEYBOARD SHORTCUTS MODAL */}
        <KeyboardShortcutsModal
          open={showShortcuts}
          onOpenChange={setShowShortcuts}
        />

        {/* JAM SESSION COLLABORATIVE LISTENING MODAL */}
        <JamSessionModal
          open={showJamModal}
          onOpenChange={setShowJamModal}
          session={jam.session}
          participant={jam.participant}
          participants={jam.participants}
          queue={jam.queue}
          isHost={jam.isHost}
          isConnecting={jam.isConnecting}
          error={jam.error}
          hostDisconnected={jam.hostDisconnected}
          hostGraceSeconds={jam.hostGraceSeconds}
          skipVotes={jam.skipVotes}
          currentTrack={current}
          isPlaying={player.isPlaying}
          onCreateJam={jam.createJam}
          onJoinJam={jam.joinJam}
          onLeaveJam={jam.leaveJam}
          onRemoveFromQueue={jam.removeFromJamQueue}
          onVoteToSkip={jam.voteToSkip}
          onOpenSearch={() => {
            setShowJamModal(false);
            setTab("search");
          }}
          onOpenAuth={() => {
            setShowJamModal(false);
            setAuthModalMode("signin");
            setShowAuthModal(true);
          }}
        />

        {/* FLOATING UPDATE AVAILABLE POPUP BANNER WHEN USER MINIMIZED MODAL */}
        {updateRelease &&
          compareSemver(updateRelease.version, appVersion) > 0 &&
          !showUpdateModal &&
          dismissedUpdateBannerVersion !== updateRelease.version && (
            <div
              role="status"
              aria-live="polite"
              className="fixed bottom-20 sm:bottom-6 right-3 left-3 sm:left-auto sm:w-96 z-40 rounded-2xl border border-primary/40 bg-card/95 backdrop-blur-xl shadow-xl p-3 flex items-center gap-3 animate-fade-in"
            >
              <div className="h-9 w-9 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
                <Download className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-foreground truncate">
                  Update v{updateRelease.version} Available
                </p>
                <p className="text-[11px] text-muted-foreground truncate">
                  Tap to download the latest version
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowUpdateModal(true)}
                className="shrink-0 rounded-xl bg-primary text-primary-foreground px-3 py-1.5 text-xs font-semibold hover:bg-primary/90 active:scale-95 transition-all cursor-pointer"
              >
                Download
              </button>
              <button
                type="button"
                onClick={() => setDismissedUpdateBannerVersion(updateRelease.version)}
                aria-label="Dismiss update banner"
                className="shrink-0 p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-chip transition-colors cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

        {/* IN-APP APK UPDATE MODAL (OPTION B HANDOFF) */}
        <AppUpdateModal
          open={showUpdateModal}
          onOpenChange={setShowUpdateModal}
          updateInfo={updateRelease}
          currentVersion={appVersion}
        />

        {/* FEEDBACK BOTTOM SHEET (ANDROID EXIT FLOW + MANUAL IN-APP TRIGGER) */}
        <FeedbackBottomSheet
          open={showFeedbackSheet}
          manualMode={feedbackManualMode}
          onClose={() => {
            setShowFeedbackSheet(false);
            setFeedbackManualMode(false);
          }}
          onExit={() => {
            setShowFeedbackSheet(false);
            setFeedbackManualMode(false);
            void App.exitApp();
          }}
          userId={auth.userId}
          isGuest={!auth.userId || !auth.isCloudAuth}
        />

        {/* MODERN NON-BLOCKING IN-APP FLOATING FEEDBACK PROMPT */}
        {showWebFeedbackPrompt && !showFeedbackSheet && (
          <WebFeedbackPrompt
            userId={auth.userId}
            isGuest={!auth.userId || !auth.isCloudAuth}
            isNewListener={history.length <= 5 && likes.length <= 3}
            onDismiss={() => setShowWebFeedbackPrompt(false)}
          />
        )}
      </Suspense>

      {/* OPTION A: FLOATING TASTE NUDGE COACHMARK (Like / Download to tune recommendations) */}
      {tasteNudge && !hasTasteNudgeBlockingOverlay && (
        <TasteNudgeCoachmark
          track={tasteNudge.track}
          reason={tasteNudge.reason}
          isLiked={isTrackLiked(tasteNudge.track, likedIds, likes)}
          isDownloaded={downloadedIds.has(tasteNudge.track.id)}
          onLike={(t) => {
            handleToggleLike(t);
            markTasteNudgeActed();
            setTasteNudge(null);
          }}
          onDownload={(t) => {
            void handleDownload(t);
            markTasteNudgeActed();
            setTasteNudge(null);
          }}
          onDismiss={() => {
            markTasteNudgeDismissed();
            setTasteNudge(null);
          }}
          onAutoHide={() => setTasteNudge(null)}
        />
      )}

      {/* MOBILE QUEUE BOTTOM SHEET (Top stacking order z-[70] over full-screen player and modals) */}
      {showQueue && (
        <MobileQueue
          tracks={queue}
          index={index}
          isPlaying={player.isPlaying}
          onJump={(i) => {
            const target = queue[i];
            if (target) {
              setIndex(i);
              indexRef.current = i;
              loadedTrackIdRef.current = target.id;
              player.seek(0);
              progressTrackerRef.current.reset(target.id);
              void load(target.id, target.previewUrl, 0, target.title, target.artist);
            }
          }}
          onReorder={handleReorderQueue}
          onRefreshQueue={() => void handleRefreshQueue()}
          refreshingQueue={refreshingQueue || extending}
          queueUpdated={queueDirty}
          onRemove={(i) => {
            setQueue((prev) => prev.filter((_, x) => x !== i));
            if (i < index) {
              setIndex((x) => Math.max(0, x - 1));
              indexRef.current = Math.max(0, indexRef.current - 1);
            }
          }}
          onClear={() => {
            const cur = currentRef.current;
            if (cur) {
              setQueue([cur]);
              setIndex(0);
              indexRef.current = 0;
            } else {
              setQueue([]);
              setIndex(0);
              indexRef.current = 0;
            }
          }}
          onClose={() => setShowQueue(false)}
        />
      )}
    </div>
  );
}
