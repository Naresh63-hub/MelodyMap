import { lazy, Suspense, type ComponentType } from "react";
import { Download, X } from "lucide-react";
import { AuthModal } from "@/components/common/AuthModal";
import { AccountSheet } from "@/components/common/AccountSheet";
import type { NavTab } from "@/components/music/layout/Sidebar";
import { AddToPlaylistModal } from "@/components/music/ui/AddToPlaylistModal";
import { AppUpdateModal } from "@/components/music/ui/AppUpdateModal";
import { ConfirmDeleteModal } from "@/components/music/ui/ConfirmDeleteModal";
import { DownloadFloatingPill } from "@/components/music/ui/DownloadAnimation";
import { EqualizerModal } from "@/components/music/ui/EqualizerModal";
import { FeedbackBottomSheet } from "@/components/music/ui/FeedbackBottomSheet";
import { FullScreenPlayer } from "@/components/music/ui/FullScreenPlayer";
import { GuestSignInPromptModal } from "@/components/music/ui/GuestSignInPromptModal";
import { LyricsPanel } from "@/components/music/ui/LyricsPanel";
import { SettingsModal } from "@/components/music/ui/SettingsModal";
import { ShareModal } from "@/components/music/ui/ShareModal";
import { SleepTimerModal } from "@/components/music/ui/SleepTimerModal";
import { SongOptionsModal } from "@/components/music/ui/SongOptionsModal";
import { WebFeedbackPrompt } from "@/components/music/ui/WebFeedbackPrompt";
import { compareSemver, type AppRelease } from "@/lib/app-update";
import type { Profile } from "@/lib/auth";
import type { EqualizerPreset, EqualizerSettings, SpatialAudioMode } from "@/lib/equalizer";
import type { Playlist, RecSettings, Track } from "@/lib/library";
import { getTrackSource } from "@/lib/rec-source";
import { safeStorage } from "@/lib/safe-storage";
import { isTrackLiked } from "@/lib/track-dedup";
import type { JamParticipant, JamQueueItem, JamSession, JamSessionMode } from "@/lib/jam-types";

/**
 * Wraps optional online-only lazy chunks so an offline dynamic import failure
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
  import("@/components/music/ui/KeyboardShortcutsModal").then((m) => ({
    default: m.KeyboardShortcutsModal,
  })),
);
const OnboardingModal = safeLazy(() =>
  import("@/components/music/ui/OnboardingModal").then((m) => ({
    default: m.OnboardingModal,
  })),
);
const JamSessionModal = safeLazy(() =>
  import("@/components/music/ui/JamSessionModal").then((m) => ({
    default: m.JamSessionModal,
  })),
);

export interface AppModalsProps {
  // Active playback
  current: Track | null;
  isPlaying: boolean;
  isLoading: boolean;
  position: number;
  duration: number;
  volume: number;
  playbackSpeed: number;
  activePlaybackSource: string | undefined;
  shuffle: boolean;
  repeatMode: "off" | "all" | "one";
  canNext: boolean;
  canPrev: boolean;
  onToggleShuffle: () => void;
  onToggleRepeat: () => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (s: number) => void;
  onSkipForward: () => void;
  onSkipBackward: () => void;
  onSpeedChange: (speed: number) => void;
  onVolumeChange: (v: number) => void;

  // Modals & sheets open states
  showFullScreen: boolean;
  setShowFullScreen: (v: boolean) => void;
  showQueue: boolean;
  setShowQueue: (v: boolean | ((prev: boolean) => boolean)) => void;
  showLyrics: boolean;
  setShowLyrics: (v: boolean) => void;
  showEqualizer: boolean;
  setShowEqualizer: (v: boolean) => void;
  showSleepTimer: boolean;
  setShowSleepTimer: (v: boolean) => void;
  showSettings: boolean;
  setShowSettings: (v: boolean) => void;
  showAccountSheet: boolean;
  setShowAccountSheet: (v: boolean) => void;
  showAuthModal: boolean;
  setShowAuthModal: (v: boolean) => void;
  authModalMode: "signin" | "signup" | "profile";
  setAuthModalMode: (m: "signin" | "signup" | "profile") => void;
  showOnboarding: boolean;
  setShowOnboarding: (v: boolean) => void;
  showShortcuts: boolean;
  setShowShortcuts: (v: boolean) => void;
  showJamModal: boolean;
  setShowJamModal: (v: boolean) => void;
  setShowFloatingMini: (v: boolean) => void;

  // Item-targeted modals & downloads
  optionsTrack: Track | null;
  setOptionsTrack: (t: Track | null) => void;
  shareTrack: Track | null;
  setShareTrack: (t: Track | null) => void;
  shareLyricSnippet: string | undefined;
  setShareLyricSnippet: (s: string | undefined) => void;
  deleteConfirmTrack: Track | null;
  setDeleteConfirmTrack: (t: Track | null) => void;
  createPlaylistTrack: Track | null;
  setCreatePlaylistTrack: (t: Track | null) => void;
  activeDownloadTrack: { track: Track; isDone?: boolean } | null;
  setActiveDownloadTrack: (d: { track: Track; isDone?: boolean } | null) => void;
  downloadProgress: Record<string, number>;
  downloadedIds: Set<string>;
  downloadingIds: Set<string>;
  onDownload: (track: Track) => void;
  onRemoveDownload: (track: Track) => void;

  // Library & settings
  likes: Track[];
  likedIds: Set<string>;
  playlists: Playlist[];
  settings: RecSettings;
  recLoading: boolean;
  continuous: boolean;
  onContinuousChange: (v: boolean) => void;
  onUpdateSettings: (patch: Partial<RecSettings>) => void;
  onResetSettings: () => void;
  onReloadRecs: () => void;
  onToggleLike: (track: Track) => void;
  onAddToPlaylist: (playlistId: string, track: Track) => void;
  onCreatePlaylist: (name: string, tracks?: Track[]) => void;
  onEnqueue: (tracks: Track[], source?: string) => void;
  onStartRadio: (track: Track) => void;
  onPlayTrack: (track: Track, queue?: Track[], source?: string) => void;
  onPause: () => void;
  onSleepTimerEnd: () => void;

  // Navigation & actions
  setTab: (tab: NavTab) => void;
  onOpenArtist: (artist: string, track?: Track) => void;
  onOpenPodcastShow: (target: { id?: string | undefined; title?: string | undefined }) => void;
  showToast: (msg: string, durationMs?: number) => void;

  // Equalizer
  equalizerSettings: EqualizerSettings;
  onEqualizerPresetChange: (p: EqualizerPreset) => void;
  onBandGainChange: (index: number, db: number) => void;
  onToggleEqualizer: () => void;
  onCrossfadeChange: (seconds: number) => void;
  onAudioQualityChange: (q: "saver" | "standard" | "high") => void;
  onSpatialModeChange: (m: SpatialAudioMode) => void;

  // Auth & feedback & updates
  userId: string | null;
  userEmail: string | null;
  userProfile: Profile | null;
  isCloudAuth: boolean;
  onUpdateProfile: (patch: { display_name?: string; avatar_url?: string }) => Promise<{ success: boolean; error?: string } | void>;
  onUpdatePassword: (newPassword: string) => Promise<{ success: boolean; error?: string }>;
  onSignOut: () => Promise<void>;
  guestPromptOpen: boolean;
  setGuestPromptOpen: (v: boolean) => void;
  guestPromptDetails: { title?: string; description?: string };
  updateRelease: AppRelease | null;
  setUpdateRelease: (r: AppRelease | null) => void;
  showUpdateModal: boolean;
  setShowUpdateModal: (v: boolean) => void;
  dismissedUpdateBannerVersion: string | null;
  setDismissedUpdateBannerVersion: (v: string | null) => void;
  appVersion: string;
  onOpenInstallApp: () => void;
  showFeedbackSheet: boolean;
  feedbackManualMode: boolean;
  onCloseFeedbackSheet: () => void;
  onExitFeedbackSheet: () => void;
  onOpenFeedbackManual: () => void;
  showWebFeedbackPrompt: boolean;
  isNewListener: boolean;
  onDismissWebFeedbackPrompt: () => void;

  // Jam session
  jamSession: JamSession | null;
  jamParticipant: JamParticipant | null;
  jamParticipants: JamParticipant[];
  jamQueue: JamQueueItem[];
  jamIsHost: boolean;
  jamIsConnecting: boolean;
  jamError: string | null;
  jamHostDisconnected: boolean;
  jamHostGraceSeconds: number;
  jamSkipVotes: { current: number; required: number; hasVoted: boolean };
  onCreateJam: (params?: { title?: string | undefined; mode?: JamSessionMode | undefined; allowQueue?: boolean | undefined }) => Promise<boolean>;
  onJoinJam: (code: string) => Promise<boolean>;
  onLeaveJam: () => Promise<void>;
  onRemoveFromQueue: (queueItemId: string) => Promise<void>;
  onVoteToSkip: () => Promise<void>;
}

/** Hosts all application modals, drawers, sheets, and floating update/download banners inside a single Suspense boundary. */
export function AppModals(props: AppModalsProps) {
  const { current } = props;

  return (
    <Suspense fallback={null}>
      {props.showFullScreen && (
        <FullScreenPlayer
          track={current}
          isPlaying={props.isPlaying}
          isLoading={props.isLoading}
          liked={isTrackLiked(current, props.likedIds, props.likes)}
          position={props.position}
          duration={props.duration}
          volume={props.volume}
          playbackSpeed={props.playbackSpeed}
          {...(props.activePlaybackSource !== undefined ? { playlistName: props.activePlaybackSource } : {})}
          shuffle={props.shuffle}
          repeatMode={props.repeatMode}
          onToggleShuffle={props.onToggleShuffle}
          onToggleRepeat={props.onToggleRepeat}
          onTogglePlay={props.onTogglePlay}
          onToggleLike={() => current && props.onToggleLike(current)}
          onNext={props.onNext}
          onPrevious={props.onPrevious}
          onSeek={props.onSeek}
          onSkipForward={props.onSkipForward}
          onSkipBackward={props.onSkipBackward}
          onSpeedChange={props.onSpeedChange}
          onVolumeChange={props.onVolumeChange}
          onClose={() => props.setShowFullScreen(false)}
          onOpenQueue={() => props.setShowQueue((v) => !v)}
          isQueueOpen={props.showQueue}
          onOpenLyrics={() => props.setShowLyrics(true)}
          onOpenSleepTimer={() => props.setShowSleepTimer(true)}
          onOpenEqualizer={() => props.setShowEqualizer(true)}
          onOpenPip={() => {
            props.setShowFullScreen(false);
            props.setShowFloatingMini(true);
          }}
          onOpenShortcuts={() => props.setShowShortcuts(true)}
          onOpenOptions={(t) => props.setOptionsTrack(t)}
          onAddToPlaylist={(t) => props.setCreatePlaylistTrack(t)}
          onShare={(t, snippet) => {
            props.setShareLyricSnippet(snippet);
            props.setShareTrack(t);
          }}
          onPodcastChannelClick={(t) =>
            props.onOpenPodcastShow({ id: t.podcastId, title: t.album || t.artist })
          }
          onArtistClick={(artist, t) => props.onOpenArtist(artist, t ?? current ?? undefined)}
          canNext={props.canNext}
          canPrevious={props.canPrev}
        />
      )}

      <SongOptionsModal
        open={!!props.optionsTrack}
        track={props.optionsTrack}
        isLiked={isTrackLiked(props.optionsTrack, props.likedIds, props.likes)}
        isDownloaded={props.downloadedIds.has(props.optionsTrack?.id ?? "")}
        isDownloading={props.downloadingIds.has(props.optionsTrack?.id ?? "")}
        downloadProgress={props.optionsTrack ? props.downloadProgress[props.optionsTrack.id] : undefined}
        onClose={() => props.setOptionsTrack(null)}
        onToggleLike={props.onToggleLike}
        onAddToPlaylist={(t) => props.setCreatePlaylistTrack(t)}
        onDownload={(t) =>
          props.downloadedIds.has(t.id) ? props.setDeleteConfirmTrack(t) : props.onDownload(t)
        }
        onAddToQueue={(t) => props.onEnqueue([t], getTrackSource(t.id))}
        onStartRadio={props.onStartRadio}
        onOpenLyrics={(t) => {
          if (!current || current.id !== t.id) {
            props.onPlayTrack(t, undefined, getTrackSource(t.id));
          }
          props.setShowLyrics(true);
        }}
        onOpenSleepTimer={() => props.setShowSleepTimer(true)}
        onGoToArtist={(artist, t) => props.onOpenArtist(artist, t ?? props.optionsTrack ?? undefined)}
        onShare={(t) => {
          props.setShareLyricSnippet(undefined);
          props.setShareTrack(t);
        }}
        onDeleteFromLibrary={(t) => {
          if (props.likedIds.has(t.id)) props.onToggleLike(t);
        }}
      />

      {props.activeDownloadTrack && (
        <DownloadFloatingPill
          track={props.activeDownloadTrack.track}
          progress={props.downloadProgress[props.activeDownloadTrack.track.id]}
          isDone={props.activeDownloadTrack.isDone}
          onClose={() => props.setActiveDownloadTrack(null)}
        />
      )}

      <SleepTimerModal
        open={props.showSleepTimer}
        volume={props.volume}
        onVolumeChange={props.onVolumeChange}
        onClose={() => props.setShowSleepTimer(false)}
        onSleep={() => {
          props.onSleepTimerEnd();
          props.onPause();
          props.showToast("Sleep timer ended — playback stopped.", 5000);
        }}
      />

      <ShareModal
        open={!!props.shareTrack}
        track={props.shareTrack}
        lyricsSnippet={props.shareLyricSnippet}
        onClose={() => {
          props.setShareTrack(null);
          props.setShareLyricSnippet(undefined);
        }}
      />

      <ConfirmDeleteModal
        open={!!props.deleteConfirmTrack}
        track={props.deleteConfirmTrack}
        onClose={() => props.setDeleteConfirmTrack(null)}
        onConfirm={(track) => {
          props.onRemoveDownload(track);
          props.setDeleteConfirmTrack(null);
        }}
      />

      <AddToPlaylistModal
        open={!!props.createPlaylistTrack}
        track={props.createPlaylistTrack}
        playlists={props.playlists}
        onClose={() => props.setCreatePlaylistTrack(null)}
        onCreatePlaylist={(name, tracks) => {
          props.onCreatePlaylist(name, tracks ?? (props.createPlaylistTrack ? [props.createPlaylistTrack] : []));
          props.showToast(`Created playlist "${name}"`, 3000);
        }}
        onAddToPlaylist={(playlistId, track) => {
          props.onAddToPlaylist(playlistId, track);
          const pl = props.playlists.find((p) => p.id === playlistId);
          props.showToast(`Added to "${pl?.name ?? "playlist"}"`, 3000);
        }}
      />

      <GuestSignInPromptModal
        open={props.guestPromptOpen}
        onClose={() => props.setGuestPromptOpen(false)}
        actionTitle={props.guestPromptDetails.title}
        actionDescription={props.guestPromptDetails.description}
      />

      {props.showLyrics && current && (
        <LyricsPanel
          trackId={current.id}
          trackTitle={current.title}
          trackArtist={current.artist}
          currentTime={props.position}
          isPlaying={props.isPlaying}
          onSeek={props.onSeek}
          onClose={() => props.setShowLyrics(false)}
        />
      )}

      <EqualizerModal
        open={props.showEqualizer}
        onOpenChange={props.setShowEqualizer}
        settings={props.equalizerSettings}
        onPresetChange={props.onEqualizerPresetChange}
        onBandGainChange={props.onBandGainChange}
        onToggleEnabled={props.onToggleEqualizer}
        onCrossfadeChange={props.onCrossfadeChange}
        onQualityChange={props.onAudioQualityChange}
        onSpatialModeChange={props.onSpatialModeChange}
      />

      <SettingsModal
        open={props.showSettings}
        onOpenChange={props.setShowSettings}
        settings={props.settings}
        onUpdateSettings={props.onUpdateSettings}
        onResetSettings={props.onResetSettings}
        onApplyRecs={props.onReloadRecs}
        recLoading={props.recLoading}
        onOpenLanguages={() => props.setTab("languages")}
        continuous={props.continuous}
        onContinuousChange={(v) => {
          props.onContinuousChange(v);
          safeStorage.setItem("melodymap.continuous.v1", String(v));
        }}
        onOpenEqualizer={() => props.setShowEqualizer(true)}
        onOpenSleepTimer={() => props.setShowSleepTimer(true)}
        onOpenShortcuts={() => props.setShowShortcuts(true)}
        crossfade={props.equalizerSettings.crossfade}
        onCrossfadeChange={props.onCrossfadeChange}
        userId={props.userId}
        userEmail={props.userEmail}
        userProfile={props.userProfile}
        onUpdateProfile={props.onUpdateProfile}
        onUpdatePassword={props.onUpdatePassword}
        onSignOut={props.onSignOut}
        onOpenUpdateModal={(rel) => {
          props.setUpdateRelease(rel);
          props.setShowUpdateModal(true);
        }}
        onLibraryRestored={() => {
          props.setShowSettings(false);
          props.onReloadRecs();
        }}
      />

      <AccountSheet
        open={props.showAccountSheet}
        onOpenChange={props.setShowAccountSheet}
        onOpenSettings={() => props.setShowSettings(true)}
        onOpenEqualizer={() => props.setShowEqualizer(true)}
        onOpenJam={() => props.setShowJamModal(true)}
        onOpenSleepTimer={() => props.setShowSleepTimer(true)}
        onOpenLanguages={() => props.setTab("languages")}
        onOpenFeedback={props.onOpenFeedbackManual}
        onOpenInstallApp={props.onOpenInstallApp}
        onSignIn={() => {
          props.setAuthModalMode("signin");
          props.setShowAuthModal(true);
        }}
        onSignOut={async () => {
          await props.onSignOut();
          props.showToast("Signed out successfully", 3000);
        }}
        jamActive={!!props.jamSession}
        jamParticipantsCount={props.jamParticipants.length}
      />

      <AuthModal
        open={props.showAuthModal}
        onOpenChange={props.setShowAuthModal}
        defaultMode={props.authModalMode}
      />

      <OnboardingModal
        open={props.showOnboarding}
        onOpenChange={props.setShowOnboarding}
        currentLanguages={props.settings.languages}
        currentArtists={props.settings.artists}
        onSave={(data) => {
          props.onUpdateSettings({ languages: data.languages, artists: data.artists });
          safeStorage.setItem("melodymap.onboarded.v1", "true");
          props.setShowOnboarding(false);
          props.showToast("Preferences saved! Loading your personalized music...", 3500);
          props.onReloadRecs();
        }}
        onOpenSettings={() => {
          props.setShowOnboarding(false);
          props.setShowSettings(true);
        }}
      />

      <KeyboardShortcutsModal
        open={props.showShortcuts}
        onOpenChange={props.setShowShortcuts}
      />

      <JamSessionModal
        open={props.showJamModal}
        onOpenChange={props.setShowJamModal}
        session={props.jamSession}
        participant={props.jamParticipant}
        participants={props.jamParticipants}
        queue={props.jamQueue}
        isHost={props.jamIsHost}
        isConnecting={props.jamIsConnecting}
        error={props.jamError}
        hostDisconnected={props.jamHostDisconnected}
        hostGraceSeconds={props.jamHostGraceSeconds}
        skipVotes={props.jamSkipVotes}
        currentTrack={current ?? undefined}
        isPlaying={props.isPlaying}
        onCreateJam={props.onCreateJam}
        onJoinJam={props.onJoinJam}
        onLeaveJam={props.onLeaveJam}
        onRemoveFromQueue={props.onRemoveFromQueue}
        onVoteToSkip={props.onVoteToSkip}
        onOpenSearch={() => {
          props.setShowJamModal(false);
          props.setTab("search");
        }}
        onOpenAuth={() => {
          props.setShowJamModal(false);
          props.setAuthModalMode("signin");
          props.setShowAuthModal(true);
        }}
      />

      {props.updateRelease &&
        compareSemver(props.updateRelease.version, props.appVersion) > 0 &&
        !props.showUpdateModal &&
        props.dismissedUpdateBannerVersion !== props.updateRelease.version && (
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
                Update v{props.updateRelease.version} Available
              </p>
              <p className="text-[11px] text-muted-foreground truncate">
                Tap to download the latest version
              </p>
            </div>
            <button
              type="button"
              onClick={() => props.setShowUpdateModal(true)}
              className="shrink-0 rounded-xl bg-primary text-primary-foreground px-3 py-1.5 text-xs font-semibold hover:bg-primary/90 active:scale-95 transition-all cursor-pointer"
            >
              Download
            </button>
            <button
              type="button"
              onClick={() => props.setDismissedUpdateBannerVersion(props.updateRelease!.version)}
              aria-label="Dismiss update banner"
              className="shrink-0 p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-chip transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

      <AppUpdateModal
        open={props.showUpdateModal}
        onOpenChange={props.setShowUpdateModal}
        updateInfo={props.updateRelease}
        currentVersion={props.appVersion}
      />

      <FeedbackBottomSheet
        open={props.showFeedbackSheet}
        manualMode={props.feedbackManualMode}
        onClose={props.onCloseFeedbackSheet}
        onExit={props.onExitFeedbackSheet}
        userId={props.userId}
        isGuest={!props.userId || !props.isCloudAuth}
      />

      {props.showWebFeedbackPrompt && !props.showFeedbackSheet && (
        <WebFeedbackPrompt
          userId={props.userId}
          isGuest={!props.userId || !props.isCloudAuth}
          isNewListener={props.isNewListener}
          onDismiss={props.onDismissWebFeedbackPrompt}
        />
      )}
    </Suspense>
  );
}
