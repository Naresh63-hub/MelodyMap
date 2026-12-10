import { useCallback, useEffect, useRef, useState } from "react";
import { safeStorage } from "@/lib/safe-storage";
import {
  EQUALIZER_PRESETS,
  loadEqualizerSettings,
  saveEqualizerSettings,
  type EqualizerPreset,
  type EqualizerSettings,
  type SpatialAudioMode,
} from "@/lib/equalizer";
import {
  fetchSponsorBlockSegments,
  getSponsorBlockEnabled,
  type SponsorBlockSegment,
} from "@/lib/sponsorblock";
import { isLowNetworkModeEnabled } from "@/lib/network-mode";
import { hasFullLengthDirectSource } from "@/lib/track-stream-policy";
import { getBlob } from "@/lib/offline";
import { audioPrefetchManager } from "@/lib/audio-prefetch";
import {
  isVolumeLevelingEnabled,
  setVolumeLevelingEnabled,
  computeEffectiveVolume,
  rampAudioVolume,
} from "@/lib/audio-leveling";
import { getRecFlag } from "@/lib/rec-flags";
import {
  isSourceWebAudioEligible,
  getEffectiveBiquadGains,
  computeEqPreampGain,
  EQUALIZER_SPECS,
  setAudioElementSource,
} from "@/lib/web-audio-equalizer";
import { isNativeCallActive } from "@/lib/native-playback";

export type NextTrackInfo = {
  id: string;
  previewUrl?: string | undefined;
  title?: string | undefined;
  artist?: string | undefined;
};

/**
 * Seek step sizes for the forward/backward scrub buttons.
 * NOTE: the Next/Skip-Track control is separate (queue advance in routes/index.tsx)
 * and must NEVER seek — these constants are only for within-track seeking.
 */
export const SKIP_FORWARD_SECONDS = 5;
export const SKIP_BACKWARD_SECONDS = 5;

export type AudioPlayerErrorDetails = {
  code?: "OFFLINE" | "NETWORK_ERROR" | "DECODE_ERROR" | "SRC_NOT_SUPPORTED" | "TIMEOUT" | "RECONNECT_FAILED" | "UNKNOWN_ERROR";
  isOffline?: boolean;
  error?: MediaError | null;
};

function isSaavnCdnUrl(urlStr: string | null | undefined): boolean {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr, typeof window !== "undefined" ? window.location.href : "https://localhost");
    const host = parsed.hostname.toLowerCase();
    return host === "saavncdn.com" || host.endsWith(".saavncdn.com");
  } catch {
    return false;
  }
}

/**
 * Builds the next recovery stream URL on mid-song reconnects.
 * Tries the direct CDN URL first, steps down JioSaavn 320->160kbps if needed,
 * and falls back to the server stream proxy on subsequent attempts so expired
 * CDN tokens or missing high-bitrate files seamlessly recover.
 */
export function buildReconnectStreamUrl(options: {
  trackId: string;
  directUrl: string | null;
  attempt: number;
  now?: number;
  streamUrlResolver: (id: string, quality?: string) => string;
}): { url: string; switchedToProxy: boolean } {
  const { trackId, directUrl, attempt, now = Date.now(), streamUrlResolver } = options;
  if (directUrl && hasFullLengthDirectSource(trackId)) {
    const isSignedCdn =
      trackId.startsWith("story:") ||
      trackId.startsWith("podcast:") ||
      directUrl.includes("cloudfront.net") ||
      directUrl.includes("megaphone.fm") ||
      directUrl.includes("buzzsprout.com");
    if (isSignedCdn) {
      return { url: directUrl, switchedToProxy: false };
    }

    // For Saavn direct CDN URLs: attempt 0 retries same CDN, attempt 1 tries 160kbps,
    // and attempt >= 2 falls back to the /api/stream proxy for fresh CDN re-resolution.
    if (isSaavnCdnUrl(directUrl)) {
      if (attempt >= 2) {
        return {
          url: `${streamUrlResolver(trackId, "standard")}&_reconnect=${now}`,
          switchedToProxy: true,
        };
      }
      const targetDirect =
        attempt === 1 && directUrl.includes("_320.mp4")
          ? directUrl.replace("_320.mp4", "_160.mp4")
          : directUrl;
      return {
        url: targetDirect.includes("?")
          ? `${targetDirect}&_reconnect=${now}`
          : `${targetDirect}?_reconnect=${now}`,
        switchedToProxy: false,
      };
    }

    return {
      url: directUrl.includes("?")
        ? `${directUrl}&_reconnect=${now}`
        : `${directUrl}?_reconnect=${now}`,
      switchedToProxy: false,
    };
  }

  return {
    url: `${streamUrlResolver(trackId)}&_reconnect=${now}`,
    switchedToProxy: true,
  };
}

/**
 * Reliable connectivity probe that catches Android WebView / mobile cases where
 * `navigator.onLine` stays `true` even though the device has no internet access.
 * Uses `/api/range` (excluded from Service Worker cache) so cached responses never
 * produce false-online results.
 */
async function probeLikelyOffline(timeoutMs = 1500): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  if (
    typeof window === "undefined" ||
    typeof fetch !== "function" ||
    !/^https?:/i.test(window.location?.origin || "")
  ) {
    return false;
  }
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    await fetch(`/api/range?_offline_probe=${Date.now()}`, {
      method: "HEAD",
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
    });
    return false;
  } catch {
    return true;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * HTML5-Audio + Web Audio API backed player with Spotify-like background playback,
 * screen-off & lockscreen continuous playback, 10-band hardware equalizer, sound presets,
 * gapless pre-buffering, speed adjustment, and offline caching.
 */
export function useAudioPlayer(options: {
  onEnded: (autoAdvanced?: boolean) => void;
  onError?: (message: string, details?: AudioPlayerErrorDetails) => void;
  getNextTrack?: () => NextTrackInfo | undefined;
  onSponsorBlockSkipped?: (category: string) => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sponsorSegmentsRef = useRef<SponsorBlockSegment[]>([]);
  const qualityFallbackStepRef = useRef<number>(0); // 0 = original, 1 = standard, 2 = saver

  const audioCtxRef = useRef<AudioContext | null>(null);
  const filterNodesRef = useRef<BiquadFilterNode[]>([]);
  const mediaElementSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const preampGainRef = useRef<GainNode | null>(null);
  const isCurrentSourceEligibleRef = useRef<boolean>(true);

  const isSeekingRef = useRef<boolean>(false);
  const seekCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skippedSegmentsRef = useRef<Set<string>>(new Set());

  // Equalizer & sound profile state
  const [equalizerSettings, setEqualizerSettingsState] = useState<EqualizerSettings>(loadEqualizerSettings);
  const equalizerSettingsRef = useRef(equalizerSettings);
  equalizerSettingsRef.current = equalizerSettings;

  const currentTrackMetaRef = useRef<{ title?: string | undefined; artist?: string | undefined } | null>(null);

  const streamUrl = useCallback(
    (id: string, quality?: string, title?: string, artist?: string) => {
      const isLowNet = isLowNetworkModeEnabled();
      const q = isLowNet ? "saver" : (quality || equalizerSettingsRef.current.quality || "high");
      const t = title ?? currentTrackMetaRef.current?.title;
      const a = artist ?? currentTrackMetaRef.current?.artist;
      let url = `/api/stream/${encodeURIComponent(id)}?quality=${encodeURIComponent(q)}`;
      if (t) url += `&title=${encodeURIComponent(t)}`;
      if (a) url += `&artist=${encodeURIComponent(a)}`;
      return url;
    },
    [],
  );

  /** Probe the X-MelodyMap-Source header via a lightweight HEAD request. */
  const sourceProbeAbortRef = useRef<AbortController | null>(null);
  const detectStreamSource = useCallback((url: string) => {
    // Only probe same-origin proxy URLs when online (not direct CDN/offline blob URLs)
    if (
      !url.includes("/api/stream/") ||
      (typeof navigator !== "undefined" && navigator.onLine === false)
    ) {
      setStreamSource(url.startsWith("blob:") ? "offline" : null);
      return;
    }
    sourceProbeAbortRef.current?.abort();
    const controller = new AbortController();
    sourceProbeAbortRef.current = controller;

    fetch(url, { method: "HEAD", signal: controller.signal })
      .then((res) => {
        const src = res.headers.get("X-MelodyMap-Source") as "saavn" | "audius" | "jamendo" | null;
        if (src) setStreamSource(src);
      })
      .catch(() => {/* probe failed; no indicator shown */});
  }, []);

  // Initialize and attach core audio element as strict singleton in DOM
  useEffect(() => {
    if (typeof document === "undefined") return;

    // Purge any rogue prebuffer or duplicate audio elements
    const pEl = document.getElementById("melodymap-prebuffer-audio");
    if (pEl) {
      try {
        (pEl as HTMLAudioElement).pause();
        pEl.removeAttribute("src");
        (pEl as HTMLAudioElement).load();
        pEl.remove();
      } catch {}
    }

    let el = document.getElementById("melodymap-core-audio") as HTMLAudioElement | null;
    if (!el) {
      el = document.createElement("audio");
      el.id = "melodymap-core-audio";
      el.setAttribute("playsinline", "true");
      el.setAttribute("webkit-playsinline", "true");
      el.setAttribute("x-webkit-airplay", "allow");
      el.preload = "auto";
      el.volume = 1;
      el.muted = false;
      // 1x1 geometry and 0.01 opacity ensures Chromium layout engines and mobile OSes
      // treat the audio element as actively visible rendered media rather than
      // suspended background/hidden elements when the phone locks or tab unfocuses.
      el.style.position = "fixed";
      el.style.bottom = "0";
      el.style.left = "0";
      el.style.width = "1px";
      el.style.height = "1px";
      el.style.opacity = "0.01";
      el.style.zIndex = "-1";
      el.style.pointerEvents = "none";
      try {
        document.body.appendChild(el);
      } catch {}
    } else {
      el.muted = false;
    }

    // Purge any stale/duplicate audio elements in the document
    const allAudios = Array.from(document.querySelectorAll("audio"));
    for (const a of allAudios) {
      if (a !== el) {
        try {
          a.pause();
          a.removeAttribute("src");
          a.load();
          a.remove();
        } catch {}
      }
    }

    audioRef.current = el;
  }, []);

  const endedRef = useRef(options.onEnded);
  endedRef.current = options.onEnded;
  const onErrorRef = useRef(options.onError);
  onErrorRef.current = options.onError;
  const getNextTrackRef = useRef(options.getNextTrack);
  getNextTrackRef.current = options.getNextTrack;
  const onSponsorBlockSkippedRef = useRef(options.onSponsorBlockSkipped);
  onSponsorBlockSkippedRef.current = options.onSponsorBlockSkipped;

  /** True when playback should auto-start as soon as a stream is ready. */
  const wantPlayRef = useRef(false);
  /** Timestamp until which queued HTML5 `pause` events come from our own source switch. */
  const suppressExternalPauseUntilRef = useRef<number>(0);
  /** Object URLs created for offline blobs. */
  const objectUrlRef = useRef<string | null>(null);
  /** Pending seek target queued while audio metadata is loading */
  const pendingSeekRef = useRef<number | null>(null);

  const [ready] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [streamSource, setStreamSource] = useState<
    "saavn" | "audius" | "jamendo" | "offline" | null
  >(null);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(() => {
    if (typeof window === "undefined") return 1;
    try {
      const saved = safeStorage.getItem("melodymap.playback_speed.v1");
      if (!saved) return 1;
      const parsed = Number(saved);
      return Number.isFinite(parsed) && parsed >= 0.25 && parsed <= 3 ? parsed : 1;
    } catch {
      return 1;
    }
  });

  const playbackSpeedRef = useRef(playbackSpeed);
  playbackSpeedRef.current = playbackSpeed;
  /** Mirror of isPlaying so stable-identity callbacks (e.g. play()) read the current value instead of a stale closure. */
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const lastValidPositionRef = useRef(0);
  const seekRef = useRef<(seconds: number) => void>(() => {});

  const currentTrackIdRef = useRef<string | null>(null);
  const mainGainRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const isFadingOutRef = useRef<boolean>(false);

  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptsRef = useRef<number>(0);
  const stalledTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadWatchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fadeIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const prematureEndedRetriesRef = useRef<number>(0);
  const lastPosReportAtRef = useRef<number>(0);
  const playbackSessionRef = useRef<number>(0);
  const currentDirectUrlRef = useRef<string | null>(null);
  const isRetryingRef = useRef<boolean>(false);
  const sourceProbeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerReconnectRef = useRef<() => void>(() => {});
  const wakeLockRef = useRef<any>(null);
  const userVolumeRef = useRef<number>(1.0);
  const volumeRampCleanupRef = useRef<(() => void) | null>(null);

  const applySafeVolumeLeveling = useCallback(
    (track?: { id?: string | undefined; source?: string | undefined } | null, smooth = true) => {
      const audio = audioRef.current;
      if (!audio) return;
      const enabled = isVolumeLevelingEnabled();
      const effectiveVol = computeEffectiveVolume(userVolumeRef.current, track, enabled);
      if (volumeRampCleanupRef.current) {
        volumeRampCleanupRef.current();
        volumeRampCleanupRef.current = null;
      }
      if (smooth && !audio.paused) {
        volumeRampCleanupRef.current = rampAudioVolume(audio, effectiveVol, 50);
      } else {
        audio.volume = effectiveVol;
      }
    },
    [],
  );

  const clearPendingTimers = useCallback(() => {
    audioPrefetchManager.abort();
    if (volumeRampCleanupRef.current) {
      volumeRampCleanupRef.current();
      volumeRampCleanupRef.current = null;
    }
    if (fadeIntervalRef.current) {
      clearInterval(fadeIntervalRef.current);
      fadeIntervalRef.current = null;
    }
    if (sourceProbeTimerRef.current) {
      clearTimeout(sourceProbeTimerRef.current);
      sourceProbeTimerRef.current = null;
    }
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (stalledTimerRef.current) {
      clearTimeout(stalledTimerRef.current);
      stalledTimerRef.current = null;
    }
    if (loadWatchdogTimerRef.current) {
      clearTimeout(loadWatchdogTimerRef.current);
      loadWatchdogTimerRef.current = null;
    }
    isRetryingRef.current = false;
  }, []);

  /**
   * Safety watchdog for initial load / cold stream transitions where Android WebView
   * can stall silently in HAVE_NOTHING without firing 'waiting' or 'stalled'.
   */
  const startLoadWatchdog = useCallback(() => {
    if (loadWatchdogTimerRef.current) {
      clearTimeout(loadWatchdogTimerRef.current);
      loadWatchdogTimerRef.current = null;
    }
    const audio = audioRef.current;
    const tid = currentTrackIdRef.current;
    if (!audio || !tid || !wantPlayRef.current || isNativeCallActive()) return;

    const session = playbackSessionRef.current;
    const anchorPos = audio.currentTime || 0;
    loadWatchdogTimerRef.current = setTimeout(() => {
      loadWatchdogTimerRef.current = null;
      const curAudio = audioRef.current;
      if (
        !curAudio ||
        playbackSessionRef.current !== session ||
        currentTrackIdRef.current !== tid ||
        !wantPlayRef.current ||
        isNativeCallActive() ||
        isRetryingRef.current
      ) {
        return;
      }
      const curPos = curAudio.currentTime || 0;
      if (Math.abs(curPos - anchorPos) < 0.2 && (curAudio.readyState < 2 || curAudio.paused)) {
        console.warn(`[MelodyMap] Load watchdog stalled at ${curPos.toFixed(1)}s — triggering recovery.`);
        triggerReconnectRef.current();
      }
    }, 12_000);
  }, []);

  const acquireWakeLock = useCallback(async () => {
    if (typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    // When Data/Battery Saver mode is active, do not prevent device screen sleep
    if (isLowNetworkModeEnabled()) return;
    try {
      if (!wakeLockRef.current) {
        wakeLockRef.current = await (navigator as any).wakeLock.request("screen");
        wakeLockRef.current.addEventListener("release", () => {
          wakeLockRef.current = null;
        });
      }
    } catch {
      // Non-fatal if wakeLock fails (e.g. low battery, background tab, or lack of permissions)
    }
  }, []);

  const releaseWakeLock = useCallback(async () => {
    try {
      if (wakeLockRef.current) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
      }
    } catch {}
  }, []);

  /** Calculate equal-power trigonometric curve for smooth crossfading without volume drop */
  const createEqualPowerCurve = (type: "in" | "out", length = 32): Float32Array => {
    const curve = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const t = i / (length - 1);
      curve[i] = type === "in" ? Math.sin((t * Math.PI) / 2) : Math.cos((t * Math.PI) / 2);
    }
    return curve;
  };

  const initWebAudio = useCallback(() => {
    if (typeof window === "undefined") return;
    const audio = audioRef.current;
    if (audio) {
      audio.muted = false;
      if (audio.volume === 0) audio.volume = 1;
    }

    if (!getRecFlag("webAudioEq")) {
      return;
    }

    try {
      if (!audioCtxRef.current) {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (!AudioCtx) return;
        audioCtxRef.current = new AudioCtx();
      }

      const ctx = audioCtxRef.current;
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }

      if (audio && !mediaElementSourceRef.current) {
        const source = ctx.createMediaElementSource(audio);
        mediaElementSourceRef.current = source;

        const preamp = ctx.createGain();
        const initBypassed = !isCurrentSourceEligibleRef.current || !equalizerSettingsRef.current.enabled;
        preamp.gain.value = computeEqPreampGain(equalizerSettingsRef.current, initBypassed);
        preampGainRef.current = preamp;

        let prevNode: AudioNode = source;
        prevNode.connect(preamp);
        prevNode = preamp;

        const filters: BiquadFilterNode[] = [];
        const initGains = getEffectiveBiquadGains(equalizerSettingsRef.current, initBypassed);
        for (let idx = 0; idx < EQUALIZER_SPECS.length; idx++) {
          const spec = EQUALIZER_SPECS[idx]!;
          const filter = ctx.createBiquadFilter();
          filter.type = spec.type;
          filter.frequency.value = spec.frequency;
          filter.gain.value = initGains[idx] ?? 0;
          filter.Q.value = 1.0;
          prevNode.connect(filter);
          prevNode = filter;
          filters.push(filter);
        }
        filterNodesRef.current = filters;

        const mainGain = ctx.createGain();
        mainGain.gain.value = 1.0;
        mainGainRef.current = mainGain;

        prevNode.connect(mainGain);
        mainGain.connect(ctx.destination);
      }
    } catch (err) {
      console.warn("[useAudioPlayer] Web Audio chain initialization error:", err);
    }
  }, []);

  // Auto-resume AudioContext when Bluetooth or other audio output devices change
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.addEventListener) return;
    const onDeviceChange = () => {
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state === "suspended" && wantPlayRef.current) {
        ctx.resume().catch(() => {});
      }
    };
    navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener("devicechange", onDeviceChange);
    };
  }, []);

  // Background playback resume on Android WebView / tab visibility change
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => {
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state === "suspended" && wantPlayRef.current) {
        ctx.resume().catch((err) => {
          console.warn("[WebAudioEq] AudioContext resume on visibilitychange:", err);
        });
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const syncEqNodes = useCallback((settings: EqualizerSettings, isEligible: boolean) => {
    const isBypassed = !isEligible || !settings.enabled;
    if (preampGainRef.current) {
      try {
        preampGainRef.current.gain.value = computeEqPreampGain(settings, isBypassed);
      } catch {}
    }
    const filters = filterNodesRef.current;
    if (filters && filters.length > 0) {
      const targetGains = getEffectiveBiquadGains(settings, isBypassed);
      filters.forEach((filter, idx) => {
        try {
          filter.gain.value = targetGains[idx] ?? 0;
        } catch {}
      });
    }
  }, []);

  // Update physical filter gains and preamp headroom when equalizer settings change
  useEffect(() => {
    syncEqNodes(equalizerSettings, isCurrentSourceEligibleRef.current);
  }, [equalizerSettings, syncEqNodes]);

  const applyEqualizerGains = useCallback(
    (settings: EqualizerSettings) => {
      saveEqualizerSettings(settings);
      setEqualizerSettingsState(settings);
      initWebAudio();
      syncEqNodes(settings, isCurrentSourceEligibleRef.current);
    },
    [initWebAudio, syncEqNodes],
  );

  const setEqualizerPreset = useCallback(
    (preset: EqualizerPreset) => {
      const gains = EQUALIZER_PRESETS[preset]?.gains || EQUALIZER_PRESETS.flat.gains;
      const next: EqualizerSettings = {
        ...equalizerSettings,
        enabled: true,
        preset,
        gains: [...gains],
      };
      applyEqualizerGains(next);
    },
    [equalizerSettings, applyEqualizerGains],
  );

  const setBandGain = useCallback(
    (bandIndex: number, gain: number) => {
      const nextGains = [...equalizerSettings.gains];
      nextGains[bandIndex] = Math.max(-12, Math.min(12, gain));
      const next: EqualizerSettings = {
        ...equalizerSettings,
        enabled: true,
        preset: "custom",
        gains: nextGains,
      };
      applyEqualizerGains(next);
    },
    [equalizerSettings, applyEqualizerGains],
  );

  const toggleEqualizer = useCallback(
    (enabled?: boolean) => {
      const nextEnabled = enabled !== undefined ? enabled : !equalizerSettings.enabled;
      const next: EqualizerSettings = {
        ...equalizerSettings,
        enabled: nextEnabled,
      };
      applyEqualizerGains(next);
    },
    [equalizerSettings, applyEqualizerGains],
  );

  const setCrossfadeDuration = useCallback(
    (seconds: number) => {
      const next: EqualizerSettings = {
        ...equalizerSettings,
        crossfade: Math.max(0, Math.min(8, seconds)),
      };
      applyEqualizerGains(next);
    },
    [equalizerSettings, applyEqualizerGains],
  );

  /** Point the audio element at a resolved stream URL with smooth playback */
  const setStream = useCallback(
    (url: string, startAt = 0) => {
      const audio = audioRef.current;
      if (!audio || !url || url.includes("/api/stream/undefined") || url.endsWith("/api/stream/")) return;

      // If the engine already synchronously transitioned to this exact URL, avoid tearing it down
      if (
        audio.src === url &&
        (!audio.paused || wantPlayRef.current) &&
        Math.abs((audio.currentTime || 0) - startAt) < 2
      ) {
        setIsLoading(false);
        setIsPlaying(true);
        if (audio.paused && wantPlayRef.current) {
          audio.play().catch(() => {});
        }
        return;
      }

      initWebAudio();

      if (getRecFlag("webAudioEq")) {
        const isEligible = isSourceWebAudioEligible(url);
        isCurrentSourceEligibleRef.current = isEligible;
        syncEqNodes(equalizerSettingsRef.current, isEligible);
      }

      setIsLoading(true);
      clearPendingTimers();
      isRetryingRef.current = false;
      setIsReconnecting(false);

      if (startAt > 0) {
        pendingSeekRef.current = startAt;
        setPosition(startAt);
      } else {
        pendingSeekRef.current = null;
        setPosition(0);
        setDuration(0);
      }

      // Detect stream source from proxy header (replacement recording indicator)
      // Defer probe slightly so it never races or contends with initial audio GET
      if (sourceProbeTimerRef.current) {
        clearTimeout(sourceProbeTimerRef.current);
      }
      sourceProbeTimerRef.current = setTimeout(() => {
        detectStreamSource(url);
      }, 1500);

      suppressExternalPauseUntilRef.current = Date.now() + 1200;
      try {
        audio.pause();
      } catch {}

      // Stop and remove any other audio elements in the DOM to prevent dual-playback
      if (typeof document !== "undefined") {
        const allAudios = Array.from(document.querySelectorAll("audio"));
        for (const a of allAudios) {
          if (a !== audio) {
            try {
              a.pause();
              a.removeAttribute("src");
              a.load();
              a.remove();
            } catch {}
          }
        }
      }

      audio.loop = false;
      audio.muted = false;
      setAudioElementSource(audio, url, getRecFlag("webAudioEq"));
      const validSpeed = Number.isFinite(playbackSpeedRef.current) && playbackSpeedRef.current > 0 ? playbackSpeedRef.current : 1;
      audio.playbackRate = validSpeed;
      applySafeVolumeLeveling({ id: currentTrackIdRef.current ?? undefined }, false);
      audio.load();

      isFadingOutRef.current = false;

      if (wantPlayRef.current) {
        const fadeDur = equalizerSettingsRef.current.crossfade || 0;
        if (fadeDur > 0 && audioCtxRef.current && mainGainRef.current) {
          const ctx = audioCtxRef.current;
          const mainGain = mainGainRef.current;
          const curve = createEqualPowerCurve("in", 32);
          try {
            mainGain.gain.cancelScheduledValues(ctx.currentTime);
            mainGain.gain.setValueCurveAtTime(curve, ctx.currentTime, Math.min(fadeDur, 4));
          } catch {}
        } else if (audioCtxRef.current && mainGainRef.current) {
          try {
            mainGainRef.current.gain.cancelScheduledValues(audioCtxRef.current.currentTime);
            mainGainRef.current.gain.setValueAtTime(1, audioCtxRef.current.currentTime);
          } catch {}
        } else if (fadeDur > 0) {
          // Safe fallback: HTML5 volume ramp-in when Web Audio is unavailable
          try {
            if (fadeIntervalRef.current) {
              clearInterval(fadeIntervalRef.current);
              fadeIntervalRef.current = null;
            }
            const targetVol = audio.volume;
            audio.volume = 0;
            const stepMs = 100;
            const steps = Math.max(1, Math.floor((Math.min(fadeDur, 4) * 1000) / stepMs));
            let step = 0;
            fadeIntervalRef.current = setInterval(() => {
              step++;
              audio.volume = Math.min(targetVol, targetVol * (step / steps));
              if (step >= steps || audio.paused) {
                if (fadeIntervalRef.current) {
                  clearInterval(fadeIntervalRef.current);
                  fadeIntervalRef.current = null;
                }
              }
            }, stepMs);
          } catch {}
        }

        startLoadWatchdog();
        const playPromise = audio.play();
        if (playPromise !== undefined) {
          playPromise.catch((err) => {
            if (
              err.name === "NotAllowedError" ||
              err.name === "AbortError" ||
              err.name === "NotSupportedError"
            ) {
              return;
            }
            console.warn("[MelodyMap] play() error:", err);
            const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
            if (isOffline) {
              onErrorRef.current?.("You are offline. Reconnect to resume playback.", {
                code: "OFFLINE",
                isOffline: true,
              });
            } else {
              onErrorRef.current?.("Tap play to start playback.", {
                code: "UNKNOWN_ERROR",
                isOffline: false,
              });
            }
          });
        }
      }
    },
    [
      initWebAudio,
      syncEqNodes,
      detectStreamSource,
      clearPendingTimers,
      applySafeVolumeLeveling,
      startLoadWatchdog,
    ],
  );

  const setAudioQuality = useCallback(
    (quality: "saver" | "standard" | "high") => {
      const next: EqualizerSettings = {
        ...equalizerSettings,
        quality,
      };
      applyEqualizerGains(next);

      // Seamlessly hot-swap active stream at current position
      const audio = audioRef.current;
      const activeId = currentTrackIdRef.current;
      if (audio && activeId) {
        const cur = audio.currentTime || 0;
        if (audio.src && audio.src.includes("/api/stream/")) {
          const newUrl = streamUrl(activeId, quality);
          setStream(newUrl, cur);
        } else if (isSaavnCdnUrl(audio.src)) {
          const targetSuffix =
            quality === "saver" ? "_96.mp4" : quality === "standard" ? "_160.mp4" : "_320.mp4";
          const newUrl = audio.src.replace(/_(?:96|160|320)\.mp4/, targetSuffix);
          if (newUrl !== audio.src) {
            setStream(newUrl, cur);
          }
        }
      }
    },
    [equalizerSettings, applyEqualizerGains, streamUrl, setStream],
  );

  const setSpatialMode = useCallback(
    (spatialMode: SpatialAudioMode) => {
      const next: EqualizerSettings = {
        ...equalizerSettings,
        spatialMode,
      };
      applyEqualizerGains(next);
    },
    [equalizerSettings, applyEqualizerGains],
  );

  const triggerReconnect = useCallback(() => {
    if (isRetryingRef.current) return;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    const trackId = currentTrackIdRef.current;
    if (!trackId || !wantPlayRef.current || isNativeCallActive()) return;

    const attempts = reconnectAttemptsRef.current;
    if (attempts >= 5) {
      setIsReconnecting(false);
      isRetryingRef.current = false;
      onErrorRef.current?.("Audio connection interrupted. Tap play to retry.");
      return;
    }

    const session = playbackSessionRef.current;
    reconnectAttemptsRef.current = attempts + 1;
    isRetryingRef.current = true;
    setIsReconnecting(true);
    setIsLoading(true);

    // Exponential backoff with random jitter: ~600ms, ~1400ms, ~2500ms...
    const baseDelay = Math.min(600 * Math.pow(1.6, attempts), 5000);
    const jitter = Math.random() * 250;
    const delay = Math.round(baseDelay + jitter);

    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      isRetryingRef.current = false;
      if (
        playbackSessionRef.current !== session ||
        !wantPlayRef.current ||
        currentTrackIdRef.current !== trackId
      ) {
        setIsReconnecting(false);
        return;
      }

      const audio = audioRef.current;
      if (!audio) {
        setIsReconnecting(false);
        return;
      }

      // If the audio element has not errored and already has buffered media,
      // attempt resuming playback directly without tearing down the buffered data
      if (!audio.error && audio.readyState >= 2 && audio.src) {
        const p = audio.play();
        if (p !== undefined) {
          p.then(() => {
            if (playbackSessionRef.current === session) {
              reconnectAttemptsRef.current = 0;
              setIsReconnecting(false);
              setIsPlaying(true);
              setIsLoading(false);
            }
          }).catch(() => {
            reloadAndResume();
          });
          return;
        }
      }

      reloadAndResume();

      function reloadAndResume() {
        if (
          playbackSessionRef.current !== session ||
          currentTrackIdRef.current !== trackId ||
          !wantPlayRef.current
        ) {
          setIsReconnecting(false);
          return;
        }
        const a = audioRef.current;
        const tid = currentTrackIdRef.current;
        if (!a || !tid) {
          setIsReconnecting(false);
          return;
        }
        const resumePos = lastValidPositionRef.current || 0;
        pendingSeekRef.current = resumePos > 0 ? resumePos : null;

        const { url: freshUrl, switchedToProxy } = buildReconnectStreamUrl({
          trackId: tid,
          directUrl: currentDirectUrlRef.current,
          attempt: attempts,
          streamUrlResolver: streamUrl,
        });
        if (switchedToProxy) {
          currentDirectUrlRef.current = null;
        }

        suppressExternalPauseUntilRef.current = Date.now() + 1200;
        setAudioElementSource(a, freshUrl, getRecFlag("webAudioEq"));
        a.load();
        startLoadWatchdog();
        const playPromise = a.play();
        if (playPromise !== undefined) {
          playPromise
            .then(() => {
              if (playbackSessionRef.current === session) {
                reconnectAttemptsRef.current = 0;
                setIsReconnecting(false);
                setIsPlaying(true);
                setIsLoading(false);
              }
            })
            .catch((err) => {
              console.warn("[MelodyMap] Mid-song reconnection attempt failed:", err);
              if (err?.name === "NotAllowedError") {
                setIsReconnecting(false);
                setIsLoading(false);
              }
            });
        }
      }
    }, delay);
  }, [streamUrl, startLoadWatchdog]);
  triggerReconnectRef.current = triggerReconnect;

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const applyPendingSeek = () => {
      if (pendingSeekRef.current !== null) {
        if (audio.readyState < 1) {
          // Media timeline not yet available (HAVE_NOTHING).
          // Retain pendingSeekRef.current until loadedmetadata or canplay fires.
          return;
        }
        const target = pendingSeekRef.current;
        pendingSeekRef.current = null;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : target;
        const clamped = Math.max(0, Math.min(target, dur));
        try {
          audio.currentTime = clamped;
          setPosition(clamped);
        } catch (e) {
          console.warn("[MelodyMap] Failed to seek to pending position:", e);
        }
      }
    };

    const onPlay = () => {
      // Block Chromium/Android focus-gain or OS media-button auto-resumes during incoming calls
      // or when the user did not intentionally request playback.
      if (isNativeCallActive() || !wantPlayRef.current) {
        try {
          audio.pause();
        } catch {}
        wantPlayRef.current = false;
        setIsPlaying(false);
        setIsLoading(false);
        return;
      }

      audio.muted = false;
      if (audio.volume === 0 && userVolumeRef.current > 0) {
        applySafeVolumeLeveling({ id: currentTrackIdRef.current ?? undefined }, false);
      }
      initWebAudio();
      // 'play' fires the instant play() is called, BEFORE any audio bytes have
      // arrived. Do NOT clear isLoading here: a cold stream can buffer for many
      // seconds, and clearing it made the dock show a "playing" pause glyph with
      // no sound. Keep the honest loading state until 'canplay'/'playing'/a real
      // timeupdate clears it.
      setIsPlaying(true);
      applyPendingSeek();
    };
    const onPlaying = () => {
      if (isNativeCallActive() || !wantPlayRef.current) {
        try {
          audio.pause();
        } catch {}
        wantPlayRef.current = false;
        setIsPlaying(false);
        setIsLoading(false);
        return;
      }
      audio.muted = false;
      if (audio.volume === 0 && userVolumeRef.current > 0) {
        applySafeVolumeLeveling({ id: currentTrackIdRef.current ?? undefined }, false);
      }
      clearPendingTimers();
      reconnectAttemptsRef.current = 0;
      prematureEndedRetriesRef.current = 0;
      isRetryingRef.current = false;
      setIsReconnecting(false);
      setIsPlaying(true);
      setIsLoading(false);
      applyPendingSeek();
    };
    const scheduleStallReconnect = (reason: "waiting" | "stalled") => {
      const session = playbackSessionRef.current;
      const tid = currentTrackIdRef.current;
      if (!wantPlayRef.current || !tid || isNativeCallActive() || stalledTimerRef.current) {
        return;
      }
      const stallAnchorPos = audio.currentTime || 0;
      stalledTimerRef.current = setTimeout(() => {
        stalledTimerRef.current = null;
        if (
          playbackSessionRef.current === session &&
          currentTrackIdRef.current === tid &&
          wantPlayRef.current &&
          !isNativeCallActive() &&
          Math.abs((audio.currentTime || 0) - stallAnchorPos) < 0.25
        ) {
          console.warn(`[MelodyMap] Audio stream ${reason} timeout at ${stallAnchorPos.toFixed(1)}s. Attempting reconnect.`);
          triggerReconnect();
        }
      }, 8500);
    };
    const onWaiting = () => {
      if (wantPlayRef.current && !isNativeCallActive()) {
        setIsLoading(true);
        scheduleStallReconnect("waiting");
      }
    };
    const onStalled = () => {
      if (wantPlayRef.current && !isNativeCallActive()) {
        scheduleStallReconnect("stalled");
      }
    };
    const onCanPlay = () => {
      setIsLoading(false);
      if (stalledTimerRef.current) {
        clearTimeout(stalledTimerRef.current);
        stalledTimerRef.current = null;
      }
      if (loadWatchdogTimerRef.current) {
        clearTimeout(loadWatchdogTimerRef.current);
        loadWatchdogTimerRef.current = null;
      }
      applyPendingSeek();
    };
    const onLoadedMetadata = () => {
      applyPendingSeek();
      onTime();
    };
    const onPause = () => {
      // External/system pause (e.g. phone call or focus loss) must clear wantPlayRef
      // so stale stall/online reconnect timers never restart music behind the user's back.
      // Ignore internal pauses emitted during source switches, retries, seeks, or media errors.
      const isInternalPause =
        audio.ended ||
        Date.now() < suppressExternalPauseUntilRef.current ||
        isRetryingRef.current ||
        isSeekingRef.current ||
        Boolean(audio.error);
      if (!isInternalPause) {
        wantPlayRef.current = false;
        clearPendingTimers();
      }
      setIsPlaying(false);
      setIsLoading(false);
    };
    const onTime = () => {
      const cur = audio.currentTime || 0;
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      lastValidPositionRef.current = cur;
      const now = Date.now();
      if (
        cur === 0 ||
        now - lastPosReportAtRef.current >= 400 ||
        (dur > 0 && cur >= dur - 0.5)
      ) {
        lastPosReportAtRef.current = now;
        setPosition(cur);
        setDuration(dur);
      }
      if (cur > 0) {
        setIsLoading(false);
        if (stalledTimerRef.current) {
          clearTimeout(stalledTimerRef.current);
          stalledTimerRef.current = null;
        }
        if (loadWatchdogTimerRef.current) {
          clearTimeout(loadWatchdogTimerRef.current);
          loadWatchdogTimerRef.current = null;
        }
      }

      // Proactive Prefetch for next track in queue when <= 20s remaining
      if (audioPrefetchManager.shouldTriggerPrefetch(cur, dur)) {
        const nextTrack = getNextTrackRef.current?.();
        if (nextTrack?.id) {
          audioPrefetchManager.prefetchNextTrack({
            nextTrack,
            quality: equalizerSettingsRef.current.quality,
            sessionId: playbackSessionRef.current,
            streamUrlResolver: streamUrl,
          }).catch(() => {});
        }
      }

      // SponsorBlock Auto-Skip: Check if currentTime falls within an intro/sponsor/outro range
      if (getSponsorBlockEnabled() && sponsorSegmentsRef.current.length > 0) {
        for (const seg of sponsorSegmentsRef.current) {
          const segKey = `${seg.start.toFixed(1)}-${seg.end.toFixed(1)}`;
          if (skippedSegmentsRef.current.has(segKey)) continue;

          if (cur >= seg.start - 0.05 && cur < seg.end - 0.2) {
            skippedSegmentsRef.current.add(segKey);
            const target = seg.end + 0.2;
            audio.currentTime = target;
            onSponsorBlockSkippedRef.current?.(seg.category);
            break;
          }
        }
      }

      // Smart Crossfade: smoothly fade out ending track according to crossfade duration
      const fadeDur = equalizerSettingsRef.current.crossfade || 0;
      if (
        fadeDur > 0 &&
        dur > 0 &&
        dur - cur <= fadeDur &&
        dur > fadeDur + 2
      ) {
        if (!isFadingOutRef.current) {
          isFadingOutRef.current = true;
          const remaining = Math.max(0.1, dur - cur);
          if (audioCtxRef.current && mainGainRef.current) {
            const ctx = audioCtxRef.current;
            const mainGain = mainGainRef.current;
            const curve = createEqualPowerCurve("out", 32);
            try {
              mainGain.gain.cancelScheduledValues(ctx.currentTime);
              mainGain.gain.setValueCurveAtTime(curve, ctx.currentTime, remaining);
            } catch {}
          } else {
            // Safe fallback: HTML5 volume ramp if Web Audio is unavailable
            try {
              if (fadeIntervalRef.current) {
                clearInterval(fadeIntervalRef.current);
                fadeIntervalRef.current = null;
              }
              const startVol = audio.volume;
              const stepMs = 100;
              const steps = Math.max(1, Math.floor((remaining * 1000) / stepMs));
              let step = 0;
              fadeIntervalRef.current = setInterval(() => {
                step++;
                audio.volume = Math.max(0, startVol * (1 - step / steps));
                if (step >= steps || audio.paused) {
                  if (fadeIntervalRef.current) {
                    clearInterval(fadeIntervalRef.current);
                    fadeIntervalRef.current = null;
                  }
                }
              }, stepMs);
            } catch {}
          }
        }
      }
    };

    // CRITICAL FOR SPOTIFY-LIKE SCREEN-OFF CONTINUOUS PLAYBACK:
    // When song ends with screen locked, synchronously switch .src & call .play()
    // inside the same event loop frame so mobile OS grants immediate autoplay permission!
    const onEnded = () => {
      // Guard against spurious ended events from browser audio bugs during buffering:
      // In real playback with media loaded, an audio track cannot legitimately finish
      // at currentTime === 0 if duration is known and > 3 seconds.
      const dur = audio.duration;
      const cur = audio.currentTime;
      if (Number.isFinite(dur) && dur > 10 && cur > 0 && cur < 2) {
        console.warn("[MelodyMap] Spurious onEnded ignored (cur:", cur, "dur:", dur, ")");
        return;
      }

      // Recover from premature HTTP stream truncation (CDN closed socket early mid-song)
      // rather than abruptly stopping or skipping >15s before the real end of the track.
      if (
        wantPlayRef.current &&
        !isNativeCallActive() &&
        Number.isFinite(dur) &&
        dur > 30 &&
        cur > 2 &&
        dur - cur > 15 &&
        prematureEndedRetriesRef.current < 2
      ) {
        prematureEndedRetriesRef.current += 1;
        lastValidPositionRef.current = cur;
        console.warn(
          `[MelodyMap] Stream ended prematurely at ${cur.toFixed(1)}s / ${dur.toFixed(1)}s; recovering playback.`,
        );
        triggerReconnect();
        return;
      }

      setIsPlaying(false);
      setIsLoading(false);

      // Synchronously grab next track BEFORE index is mutated in endedRef callback
      const nextTrack = getNextTrackRef.current?.();
      let didAutoAdvance = false;

      // Synchronous background advance for continuous playback with screen locked
      if (nextTrack && wantPlayRef.current) {
        clearPendingTimers();
        reconnectAttemptsRef.current = 0;
        prematureEndedRetriesRef.current = 0;
        isRetryingRef.current = false;
        setIsReconnecting(false);
        playbackSessionRef.current += 1;
        currentTrackIdRef.current = nextTrack.id;
        currentDirectUrlRef.current =
          nextTrack.previewUrl && hasFullLengthDirectSource(nextTrack.id)
            ? nextTrack.previewUrl
            : null;
        currentTrackMetaRef.current = { title: nextTrack.title, artist: nextTrack.artist };
        lastValidPositionRef.current = 0;
        setPosition(0);
        setDuration(0);
        const prewarmed = audioPrefetchManager.getPrewarmedUrl(nextTrack.id);
        const nextUrl =
          prewarmed ||
          currentDirectUrlRef.current ||
          streamUrl(nextTrack.id, equalizerSettingsRef.current.quality, nextTrack.title, nextTrack.artist);
        suppressExternalPauseUntilRef.current = Date.now() + 1200;
        setAudioElementSource(audio, nextUrl, getRecFlag("webAudioEq"));
        const validSpeed = Number.isFinite(playbackSpeedRef.current) && playbackSpeedRef.current > 0 ? playbackSpeedRef.current : 1;
        audio.playbackRate = validSpeed;
        applySafeVolumeLeveling(nextTrack, true);
        audio.load();
        startLoadWatchdog();
        if (!isNativeCallActive()) {
          const p = audio.play();
          if (p !== undefined) {
            p.catch((err) => {
              console.warn("[BackgroundPlayback] Synchronous next auto-play notice:", err);
            });
          }
        }
        // Restore WebAudio gain for the new track. The crossfade fade-out ramped
        // mainGain toward 0 over the tail of the previous song, and this
        // synchronous auto-advance path bypasses setStream (the only other place
        // that resets gain), so without this the next track plays silently at
        // gain ~0. Mirrors the fade-in logic in setStream.
        if (audioCtxRef.current && mainGainRef.current) {
          const ctx = audioCtxRef.current;
          const mainGain = mainGainRef.current;
          const fadeDur = equalizerSettingsRef.current.crossfade || 0;
          try {
            mainGain.gain.cancelScheduledValues(ctx.currentTime);
            if (fadeDur > 0) {
              const curve = createEqualPowerCurve("in", 32);
              mainGain.gain.setValueCurveAtTime(curve, ctx.currentTime, Math.min(fadeDur, 4));
            } else {
              mainGain.gain.setValueAtTime(1, ctx.currentTime);
            }
          } catch {}
        }
        didAutoAdvance = true;
      }

      // Notify parent component with autoAdvance status so it doesn't trigger a duplicate load race
      endedRef.current(didAutoAdvance);
    };

    const onError = () => {
      const activeId = currentTrackIdRef.current;
      if (!activeId) return;

      setIsPlaying(false);
      setIsLoading(false);
      if (
        audio.error &&
        audio.error.code !== 1 &&
        audio.error.code !== 20 &&
        audio.src &&
        !audio.src.includes("/api/stream/undefined") &&
        !audio.src.endsWith("/api/stream/")
      ) {
        console.warn("[MelodyMap] Audio element error:", audio.error.code, audio.error.message);

        // Check if device is offline (either navigator.onLine is false, or network error while disconnected)
        const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
        if (isOffline) {
          clearPendingTimers();
          reconnectAttemptsRef.current = 0;
          setIsReconnecting(false);
          isRetryingRef.current = false;
          wantPlayRef.current = false;
          onErrorRef.current?.("You are offline. Check your internet connection.", {
            code: "OFFLINE",
            isOffline: true,
            error: audio.error,
          });
          return;
        }

        const errSnapshot = audio.error;
        const srcSnapshot = audio.src;
        const sessionSnapshot = playbackSessionRef.current;

        const handleOnlineAudioError = () => {
          if (playbackSessionRef.current !== sessionSnapshot || currentTrackIdRef.current !== activeId) {
            return;
          }

          // Case 1: Recoverable network error mid-stream (code 2 = MEDIA_ERR_NETWORK)
          if (wantPlayRef.current && errSnapshot.code === 2) {
            console.warn("[MelodyMap] Audio network error (MEDIA_ERR_NETWORK), attempting mid-song reconnect.");
            triggerReconnect();
            return;
          }

          // Case 2: Source not supported (code 4) or decode error (code 3) on a direct CDN URL
          // If a direct CDN URL failed, fall back to the server stream proxy ONCE (which handles
          // bitrate cascading 320->160->96 and fresh CDN re-resolution) or reconnect for stories/podcasts.
          if (
            wantPlayRef.current &&
            (errSnapshot.code === 4 || errSnapshot.code === 3) &&
            currentDirectUrlRef.current &&
            srcSnapshot.includes(currentDirectUrlRef.current)
          ) {
            if (activeId.startsWith("story:") || activeId.startsWith("podcast:")) {
              // Stories and podcasts keep their own host URL and retry from last valid position.
              console.warn("[MelodyMap] Direct media source interrupted, attempting reconnect for", activeId);
              triggerReconnect();
              return;
            }
            console.warn("[MelodyMap] Direct CDN source failed, falling back to stream proxy for", activeId);
            currentDirectUrlRef.current = null;
            const fallbackProxyUrl = streamUrl(
              activeId,
              "standard",
              currentTrackMetaRef.current?.title,
              currentTrackMetaRef.current?.artist,
            );
            setStream(fallbackProxyUrl, lastValidPositionRef.current || 0);
            return;
          }

          // Case 3: Permanent failure (code 4 / code 3 / invalid source)
          clearPendingTimers();
          reconnectAttemptsRef.current = 0;
          setIsReconnecting(false);

          let specificMessage: string;
          let errorCode: AudioPlayerErrorDetails["code"] = "UNKNOWN_ERROR";

          if (errSnapshot.code === 3) {
            errorCode = "DECODE_ERROR";
            specificMessage = "Audio decode failed. The audio format may not be supported by this device.";
          } else if (errSnapshot.code === 4) {
            errorCode = "SRC_NOT_SUPPORTED";
            if (activeId.startsWith("podcast:")) {
              specificMessage = "Podcast episode source is unavailable or unreachable.";
            } else {
              specificMessage = "Audio stream unavailable for this track.";
            }
          } else if (errSnapshot.code === 2) {
            errorCode = "NETWORK_ERROR";
            specificMessage = "Network connection failed while streaming audio.";
          } else {
            specificMessage = errSnapshot.message || "An audio playback error occurred.";
          }

          onErrorRef.current?.(specificMessage, {
            code: errorCode,
            isOffline: false,
            error: errSnapshot,
          });
        };

        // Android WebView often keeps navigator.onLine === true when offline.
        // Verify real reachability before starting a reconnect/skip cascade at track start,
        // while allowing mid-song transient network drops (pos > 2s) at least one reconnect attempt.
        const isMidSongTransientDrop =
          errSnapshot.code === 2 &&
          lastValidPositionRef.current > 2 &&
          reconnectAttemptsRef.current === 0;
        if (
          (errSnapshot.code === 2 || errSnapshot.code === 4) &&
          !srcSnapshot.startsWith("blob:") &&
          !isMidSongTransientDrop
        ) {
          void probeLikelyOffline().then((reallyOffline) => {
            if (playbackSessionRef.current !== sessionSnapshot || currentTrackIdRef.current !== activeId) {
              return;
            }
            if (reallyOffline) {
              clearPendingTimers();
              reconnectAttemptsRef.current = 0;
              setIsReconnecting(false);
              isRetryingRef.current = false;
              wantPlayRef.current = false;
              onErrorRef.current?.("You are offline. Check your internet connection.", {
                code: "OFFLINE",
                isOffline: true,
                error: errSnapshot,
              });
              return;
            }
            handleOnlineAudioError();
          });
          return;
        }

        handleOnlineAudioError();
      }
    };

    const handleOnline = () => {
      console.info("[MelodyMap] Device reconnected to internet. Resuming active audio session.");
      if (wantPlayRef.current && currentTrackIdRef.current) {
        clearPendingTimers();
        reconnectAttemptsRef.current = 0;
        triggerReconnect();
      }
    };

    const handleOffline = () => {
      console.warn("[MelodyMap] Device disconnected from internet.");
      clearPendingTimers();
      setIsReconnecting(false);
      isRetryingRef.current = false;
      setIsLoading(false);
      setIsPlaying(false);
      onErrorRef.current?.("You are offline. Playback paused.", {
        code: "OFFLINE",
        isOffline: true,
      });
    };

    audio.addEventListener("play", onPlay);
    audio.addEventListener("playing", onPlaying);
    audio.addEventListener("waiting", onWaiting);
    audio.addEventListener("stalled", onStalled);
    audio.addEventListener("canplay", onCanPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("durationchange", onTime);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("playing", onPlaying);
      audio.removeEventListener("waiting", onWaiting);
      audio.removeEventListener("stalled", onStalled);
      audio.removeEventListener("canplay", onCanPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("durationchange", onTime);
      audio.removeEventListener("loadedmetadata", onLoadedMetadata);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);

      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);

      if (sourceProbeTimerRef.current) {
        clearTimeout(sourceProbeTimerRef.current);
        sourceProbeTimerRef.current = null;
      }
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (stalledTimerRef.current) {
        clearTimeout(stalledTimerRef.current);
        stalledTimerRef.current = null;
      }
      if (loadWatchdogTimerRef.current) {
        clearTimeout(loadWatchdogTimerRef.current);
        loadWatchdogTimerRef.current = null;
      }
      if (fadeIntervalRef.current) {
        clearInterval(fadeIntervalRef.current);
        fadeIntervalRef.current = null;
      }
    };
  }, [initWebAudio, streamUrl, triggerReconnect, applySafeVolumeLeveling, startLoadWatchdog]);

  // Maintain uninterrupted playback across tab switches and app foreground/background
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => {
      if (!document.hidden && wantPlayRef.current) {
        if (audioCtxRef.current && audioCtxRef.current.state === "suspended") {
          audioCtxRef.current.resume().catch(() => {});
        }
        acquireWakeLock();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [acquireWakeLock]);

  // Acquire wake lock while playing to prevent mobile OS screen timeouts during active listening
  useEffect(() => {
    if (isPlaying) {
      acquireWakeLock();
    } else {
      releaseWakeLock();
    }
  }, [isPlaying, acquireWakeLock, releaseWakeLock]);

  // Dynamically update audio volume if loudness leveling is toggled in user preferences
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleLevelingChange = () => {
      applySafeVolumeLeveling({ id: currentTrackIdRef.current ?? undefined }, true);
    };
    window.addEventListener("melodymap:leveling-change", handleLevelingChange);
    return () => {
      window.removeEventListener("melodymap:leveling-change", handleLevelingChange);
    };
  }, [applySafeVolumeLeveling]);

  /** Cleanup on unmount */
  useEffect(() => {
    return () => {
      releaseWakeLock();
      audioPrefetchManager.clear();
      if (volumeRampCleanupRef.current) {
        volumeRampCleanupRef.current();
        volumeRampCleanupRef.current = null;
      }
      if (sourceProbeTimerRef.current) {
        clearTimeout(sourceProbeTimerRef.current);
        sourceProbeTimerRef.current = null;
      }
      sourceProbeAbortRef.current?.abort();
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
      }
    };
  }, [releaseWakeLock]);

  /** Use downloaded blob when available in IndexedDB offline storage */
  const playOffline = useCallback(
    async (id: string, startAt = 0): Promise<boolean> => {
      try {
        const blob = await getBlob(id);
        if (blob && blob.size > 10000) {
          if (objectUrlRef.current) {
            try {
              URL.revokeObjectURL(objectUrlRef.current);
            } catch {}
          }
          const blobUrl = URL.createObjectURL(blob);
          objectUrlRef.current = blobUrl;
          setStream(blobUrl, startAt);
          setStreamSource("offline");
          return true;
        }
      } catch (err) {
        console.warn("[MelodyMap] playOffline failed for", id, err);
      }
      return false;
    },
    [setStream],
  );

  /**
   * Direct URLs are only honored for providers whose streams are full-length
   * (saavn/audius/jamendo/archive/podcast).
   * For JioSaavn, automatically adapts bitrate suffix to match user's quality preference.
   */
  const sanitizeDirectUrl = (trackId: string, directUrl?: string): string | undefined => {
    if (!directUrl || !hasFullLengthDirectSource(trackId)) return undefined;
    if (isSaavnCdnUrl(directUrl)) {
      const isLowNet = isLowNetworkModeEnabled();
      const q = isLowNet ? "saver" : (equalizerSettingsRef.current.quality || "high");
      const targetSuffix = q === "saver" ? "_96.mp4" : q === "standard" ? "_160.mp4" : "_320.mp4";
      return directUrl.replace(/_(?:96|160|320)\.mp4/, targetSuffix);
    }
    return directUrl;
  };

  /** Load a track and auto-play */
  const load = useCallback(
    async (id: string, directUrl?: string, startAt = 0, title?: string, artist?: string) => {
      clearPendingTimers();
      isRetryingRef.current = false;
      reconnectAttemptsRef.current = 0;
      prematureEndedRetriesRef.current = 0;
      setIsReconnecting(false);
      const session = ++playbackSessionRef.current;

      const sanitized = sanitizeDirectUrl(id, directUrl);
      currentDirectUrlRef.current = sanitized || null;
      if (title || artist) {
        currentTrackMetaRef.current = { title, artist };
      } else {
        currentTrackMetaRef.current = null;
      }
      wantPlayRef.current = true;
      // Create/resume the AudioContext synchronously while still inside the user
      // gesture that started playback, so the WebAudio EQ graph can be wired up and
      // render audio immediately (a context created after an await would start
      // suspended and play silent on web).
      initWebAudio();

      // Stop the double-load race: if synchronous gapless advance already started
      // playing this exact track at 0:00, avoid resetting position or restarting audio
      const audio = audioRef.current;
      const expectedUrl = sanitized || streamUrl(id, undefined, title, artist);
      if (
        currentTrackIdRef.current === id &&
        startAt === 0 &&
        audio &&
        (audio.src === expectedUrl || audio.src.includes(encodeURIComponent(id))) &&
        (!audio.paused || audio.readyState >= 1)
      ) {
        return;
      }

      currentTrackIdRef.current = id;
      lastValidPositionRef.current = startAt;
      setPosition(startAt);
      setDuration(0);
      qualityFallbackStepRef.current = 0;
      sponsorSegmentsRef.current = [];
      skippedSegmentsRef.current.clear();
      setStreamSource(null);

      if (!sanitized && id && (typeof navigator === "undefined" || navigator.onLine !== false)) {
        void fetchSponsorBlockSegments(id).then((segs) => {
          if (playbackSessionRef.current === session && currentTrackIdRef.current === id) {
            sponsorSegmentsRef.current = segs;
          }
        });
      }

      const playedOffline = await playOffline(id, startAt);
      if (playbackSessionRef.current !== session) return;
      if (playedOffline) return;

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setIsLoading(false);
        setIsPlaying(false);
        wantPlayRef.current = false;
        onErrorRef.current?.("You are offline. This song is not downloaded.", {
          code: "OFFLINE",
          isOffline: true,
        });
        return;
      }

      if (sanitized) {
        setStream(sanitized, startAt);
        return;
      }

      setStream(streamUrl(id, undefined, title, artist), startAt);
    },
    [clearPendingTimers, setStream, streamUrl, initWebAudio, playOffline],
  );

  /** Cue a track at specific second without autoplay */
  const cue = useCallback(
    async (id: string, startSeconds = 0, directUrl?: string, title?: string, artist?: string) => {
      clearPendingTimers();
      isRetryingRef.current = false;
      reconnectAttemptsRef.current = 0;
      prematureEndedRetriesRef.current = 0;
      setIsReconnecting(false);
      const session = ++playbackSessionRef.current;

      const sanitized = sanitizeDirectUrl(id, directUrl);
      currentDirectUrlRef.current = sanitized || null;
      if (title || artist) {
        currentTrackMetaRef.current = { title, artist };
      } else {
        currentTrackMetaRef.current = null;
      }
      wantPlayRef.current = false;
      currentTrackIdRef.current = id;
      lastValidPositionRef.current = startSeconds;
      setPosition(startSeconds);
      setDuration(0);
      qualityFallbackStepRef.current = 0;
      sponsorSegmentsRef.current = [];
      skippedSegmentsRef.current.clear();
      setStreamSource(null);

      if (!sanitized && id && (typeof navigator === "undefined" || navigator.onLine !== false)) {
        void fetchSponsorBlockSegments(id).then((segs) => {
          if (playbackSessionRef.current === session && currentTrackIdRef.current === id) {
            sponsorSegmentsRef.current = segs;
          }
        });
      }

      const playedOffline = await playOffline(id, startSeconds);
      if (playbackSessionRef.current !== session) return;
      if (playedOffline) return;

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setIsLoading(false);
        setIsPlaying(false);
        onErrorRef.current?.("You are offline. This song is not downloaded.", {
          code: "OFFLINE",
          isOffline: true,
        });
        return;
      }

      if (sanitized) {
        setStream(sanitized, startSeconds);
        return;
      }

      setStream(streamUrl(id, undefined, title, artist), startSeconds);
    },
    [clearPendingTimers, setStream, streamUrl, playOffline],
  );

  const play = useCallback(() => {
    if (isNativeCallActive()) {
      wantPlayRef.current = false;
      setIsPlaying(false);
      setIsLoading(false);
      return;
    }
    wantPlayRef.current = true;
    initWebAudio();
    if (getRecFlag("webAudioEq") && audioCtxRef.current && audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume().catch((err) => {
        console.warn("[WebAudioEq] AudioContext resume on play:", err);
      });
    }
    const audio = audioRef.current;
    if (!audio) return;

    const isBlobUrl = audio.src && (audio.src.startsWith("blob:") || audio.src.startsWith("data:"));
    if (!isBlobUrl && typeof navigator !== "undefined" && !navigator.onLine) {
      setIsPlaying(false);
      setIsLoading(false);
      wantPlayRef.current = false;
      onErrorRef.current?.("You are offline. Reconnect to internet or play downloaded songs.", {
        code: "OFFLINE",
        isOffline: true,
      });
      return;
    }

    // If audio element is in an error state or has no valid source, recover it
    if (
      audio.error ||
      audio.networkState === HTMLMediaElement.NETWORK_NO_SOURCE ||
      !audio.src ||
      audio.src.endsWith("/")
    ) {
      clearPendingTimers();
      reconnectAttemptsRef.current = 0;
      isRetryingRef.current = false;
      setIsReconnecting(false);

      const resumePos = lastValidPositionRef.current || 0;
      const targetUrl =
        currentDirectUrlRef.current ||
        (audio.src && !audio.src.endsWith("/") && !audio.src.includes("/api/stream/undefined") ? audio.src : null) ||
        (currentTrackIdRef.current
          ? streamUrl(
              currentTrackIdRef.current,
              undefined,
              currentTrackMetaRef.current?.title,
              currentTrackMetaRef.current?.artist,
            )
          : null);

      if (targetUrl) {
        setIsLoading(true);
        setAudioElementSource(audio, targetUrl, getRecFlag("webAudioEq"));
        if (resumePos > 0) {
          pendingSeekRef.current = resumePos;
        }
        audio.load();
        const p = audio.play();
        if (p !== undefined) {
          p.catch((err) => {
            if (err.name !== "AbortError" && err.name !== "NotAllowedError") {
              console.warn("[MelodyMap] play() retry error:", err);
            }
          });
        }
        return;
      }
    }

    if (audio.src && audio.src.length > 0 && !audio.src.endsWith("/")) {
      audio.muted = false;
      if (audio.volume === 0) audio.volume = 1;
      const p = audio.play();
      if (p !== undefined) {
        p.catch((err) => {
          if (err.name !== "AbortError" && err.name !== "NotAllowedError") {
            console.warn("[MelodyMap] play() error:", err);
          }
        });
      }
    }
  }, [clearPendingTimers, initWebAudio, streamUrl]);

  const pause = useCallback(() => {
    wantPlayRef.current = false;
    isSeekingRef.current = false;
    if (seekCooldownTimerRef.current) {
      clearTimeout(seekCooldownTimerRef.current);
      seekCooldownTimerRef.current = null;
    }
    try {
      audioRef.current?.pause();
    } catch {}
    setIsPlaying(false);
  }, []);

  const seek = useCallback((seconds: number) => {
    audioPrefetchManager.abort();
    const target = Math.max(0, seconds);
    lastValidPositionRef.current = target;
    setPosition(target);

    const audio = audioRef.current;
    if (!audio) return;
    if (audio.readyState < 1 || !Number.isFinite(audio.duration) || audio.duration === 0) {
      pendingSeekRef.current = target;
      return;
    }
    const max = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : target;
    const clamped = Math.max(0, Math.min(target, max));
    audio.currentTime = clamped;
    audio.muted = false;
    if (wantPlayRef.current && audio.paused) {
      audio.play().catch(() => {});
    }
  }, []);
  seekRef.current = seek;

  const skipForward = useCallback((seconds = SKIP_FORWARD_SECONDS) => {
    const cur = lastValidPositionRef.current;
    seek(cur + seconds);
  }, [seek]);

  const skipBackward = useCallback((seconds = SKIP_BACKWARD_SECONDS) => {
    const cur = lastValidPositionRef.current;
    seek(Math.max(0, cur - seconds));
  }, [seek]);

  const setSpeed = useCallback((speed: number) => {
    const clamped = Number.isFinite(speed) ? Math.min(3, Math.max(0.25, speed)) : 1;
    setPlaybackSpeed(clamped);
    if (typeof window !== "undefined") {
      try {
        safeStorage.setItem("melodymap.playback_speed.v1", String(clamped));
      } catch {}
    }
    const audio = audioRef.current;
    if (audio) {
      audio.playbackRate = clamped;
    }
  }, []);

  const setVolume = useCallback((v: number) => {
    const clamped = Math.max(0, Math.min(100, v));
    userVolumeRef.current = clamped / 100;
    const audio = audioRef.current;
    if (audio) {
      applySafeVolumeLeveling({ id: currentTrackIdRef.current ?? undefined }, false);
      audio.muted = clamped === 0;
    }
  }, [applySafeVolumeLeveling]);

  const isReplacementSource = false;

  return {
    ready,
    isPlaying,
    isLoading,
    isReconnecting,
    position,
    duration,
    playbackSpeed,
    streamSource,
    isReplacementSource,
    equalizerSettings,
    setEqualizerPreset,
    setBandGain,
    toggleEqualizer,
    setCrossfadeDuration,
    setAudioQuality,
    setSpatialMode,
    load,
    cue,
    play,
    pause,
    seek,
    skipForward,
    skipBackward,
    setSpeed,
    setVolume,
    playOffline,
    getAnalyser: () => analyserRef.current,
  };
}

export function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

