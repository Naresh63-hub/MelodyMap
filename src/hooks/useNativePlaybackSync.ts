import { useEffect, useRef } from "react";
import { parseDurationSeconds, type Track } from "@/lib/library";
import { createNativeLikeGuard } from "@/lib/native-like";
import {
  installMediaCommandHandler,
  isNativeCallActive,
  isNativePlaybackEnv,
  notifyPlaybackPosition,
  notifyPlaybackState,
  requestBatteryOptimizationExemption,
} from "@/lib/native-playback";

export interface UseNativePlaybackSyncOptions {
  current: Track | null | undefined;
  currentRef: { readonly current: Track | null | undefined };
  isPlaying: boolean;
  isPlayingRef: { readonly current: boolean };
  positionRef: { readonly current: number };
  duration: number;
  likedIds: ReadonlySet<string>;
  togglePlay: () => void;
  goNext: () => void;
  goPrev: () => void;
  seek: (seconds: number) => void;
  toggleLike: (track: Track) => void;
}

/**
 * Synchronizes web player state and lockscreen/headset media controls
 * with Android's foreground MediaPlaybackService bridge (no-op outside native APK).
 */
export function useNativePlaybackSync({
  current,
  currentRef,
  isPlaying,
  isPlayingRef,
  positionRef,
  duration,
  likedIds,
  togglePlay,
  goNext,
  goPrev,
  seek,
  toggleLike,
}: UseNativePlaybackSyncOptions): void {
  const nativeHandlersRef = useRef({ togglePlay, goNext, goPrev, seek, toggleLike });
  nativeHandlersRef.current = { togglePlay, goNext, goPrev, seek, toggleLike };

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
        nativeLikeGuardRef.current.request(trackId, cur?.id, () => {
          if (!cur) return;
          nativeHandlersRef.current.toggleLike(cur);
        });
      },
    });
  }, [currentRef, isPlayingRef]);

  useEffect(() => {
    if (!isNativePlaybackEnv() || !current) return;
    notifyPlaybackState(isPlaying ? "playing" : "paused", {
      id: current.id,
      title: current.title,
      artist: current.artist,
      duration: duration || parseDurationSeconds(current.duration),
      position: positionRef.current,
      liked: likedIds.has(current.id),
    });
    if (isPlaying) {
      requestBatteryOptimizationExemption();
    }
  }, [current, isPlaying, duration, likedIds, positionRef]);

  useEffect(() => {
    if (!isNativePlaybackEnv()) return;
    const iv = window.setInterval(() => {
      if (isPlayingRef.current) {
        notifyPlaybackPosition(positionRef.current);
      }
    }, 5000);
    return () => window.clearInterval(iv);
  }, [isPlayingRef, positionRef]);
}
