import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { Capacitor } from "@capacitor/core";

import {
  installMediaCommandHandler,
  isNativeCallActive,
  isNativePlaybackEnv,
  notifyLikedState,
  notifyPlaybackPosition,
  notifyPlaybackState,
  requestBatteryOptimizationExemption,
  resolvePlaybackEngine,
} from "./native-playback";

type BridgeMock = {
  onPlay?: ReturnType<typeof vi.fn>;
  onPause?: ReturnType<typeof vi.fn>;
  onStop?: ReturnType<typeof vi.fn>;
  onPosition?: ReturnType<typeof vi.fn>;
  onLiked?: ReturnType<typeof vi.fn>;
  requestIgnoreBatteryOptimizations?: ReturnType<typeof vi.fn>;
  isCallActive?: ReturnType<typeof vi.fn>;
};

type WindowMock = {
  AndroidPlayback?: BridgeMock;
  __melodymap_media_command?: (command: string) => void;
  localStorage?: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
  };
};

let windowMock: WindowMock;
let storage: Map<string, string>;

function setWindow(mock: WindowMock | undefined): void {
  (globalThis as unknown as { window?: WindowMock | undefined }).window = mock;
  (globalThis as unknown as { Window?: unknown }).Window = mock ? function Window() {} : undefined;
}

beforeEach(() => {
  storage = new Map();
  windowMock = {
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => void storage.set(key, value),
    },
  };
  setWindow(windowMock);
});

afterEach(() => {
  setWindow(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("resolvePlaybackEngine", () => {
  it("selects html5 on native app regardless of host for background playback", () => {
    expect(resolvePlaybackEngine({ isNative: true, hostname: "melodymap-pi.vercel.app" })).toBe("html5");
    expect(resolvePlaybackEngine({ isNative: true, hostname: "localhost" })).toBe("html5");
  });

  it("selects the html5 engine on deployed web hosts", () => {
    expect(resolvePlaybackEngine({ isNative: false, hostname: "melodymap-pi.vercel.app" })).toBe("html5");
  });

  it("selects html5 on localhost and 127.0.0.1 for non-native web", () => {
    expect(resolvePlaybackEngine({ isNative: false, hostname: "localhost" })).toBe("html5");
    expect(resolvePlaybackEngine({ isNative: false, hostname: "127.0.0.1" })).toBe("html5");
  });

  it("selects html5 for empty hostnames on the web", () => {
    expect(resolvePlaybackEngine({ isNative: false, hostname: "" })).toBe("html5");
  });
});

describe("isNativePlaybackEnv", () => {
  it("returns false without a window (SSR/node)", () => {
    setWindow(undefined);
    expect(isNativePlaybackEnv()).toBe(false);
  });

  it("detects the AndroidPlayback bridge", () => {
    windowMock.AndroidPlayback = {};
    expect(isNativePlaybackEnv()).toBe(true);
  });

  it("detects Capacitor native platform", () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    expect(isNativePlaybackEnv()).toBe(true);
  });

  it("returns false on a plain web page", () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
    expect(isNativePlaybackEnv()).toBe(false);
  });
});

describe("notifyPlaybackState", () => {
  it("is a safe no-op without a bridge", () => {
    expect(() => notifyPlaybackState("playing", { title: "Song" })).not.toThrow();
  });

  it("sends a JSON payload to onPlay while playing", () => {
    const onPlay = vi.fn();
    windowMock.AndroidPlayback = { onPlay };
    notifyPlaybackState("playing", {
      id: "abc123",
      title: "Song Title",
      artist: "Artist",
      duration: 210,
      position: 42.7,
    });
    expect(onPlay).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(onPlay.mock.calls[0]?.[0] as string) as Record<string, unknown>;
    expect(payload).toMatchObject({
      id: "abc123",
      title: "Song Title",
      artist: "Artist",
      duration: 210,
      position: 42.7,
    });
  });

  it("routes paused/stopped to onPause/onStop", () => {
    const onPause = vi.fn();
    const onStop = vi.fn();
    windowMock.AndroidPlayback = { onPause, onStop };
    notifyPlaybackState("paused", { title: "Song" });
    notifyPlaybackState("stopped");
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("sanitizes non-finite durations and positions", () => {
    const onPlay = vi.fn();
    windowMock.AndroidPlayback = { onPlay };
    notifyPlaybackState("playing", { duration: Number.NaN, position: -5 });
    const payload = JSON.parse(onPlay.mock.calls[0]?.[0] as string) as Record<string, number>;
    expect(payload["duration"]).toBe(0);
    expect(payload["position"]).toBe(0);
  });

  it("does not throw when the bridge throws", () => {
    windowMock.AndroidPlayback = {
      onPlay: vi.fn(() => {
        throw new Error("bridge exploded");
      }),
    };
    expect(() => notifyPlaybackState("playing", { title: "Song" })).not.toThrow();
  });

  it("serializes liked state into the payload", () => {
    const onPlay = vi.fn();
    windowMock.AndroidPlayback = { onPlay };
    notifyPlaybackState("playing", {
      id: "track-1",
      title: "Song",
      liked: true,
    });
    expect(onPlay).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(onPlay.mock.calls[0]?.[0] as string) as Record<string, unknown>;
    expect(payload["liked"]).toBe(true);

    notifyPlaybackState("playing", {
      id: "track-1",
      title: "Song",
      liked: false,
    });
    const payload2 = JSON.parse(onPlay.mock.calls[1]?.[0] as string) as Record<string, unknown>;
    expect(payload2["liked"]).toBe(false);
  });
});

describe("notifyPlaybackPosition", () => {
  it("forwards the position when supported", () => {
    const onPosition = vi.fn();
    windowMock.AndroidPlayback = { onPosition };
    notifyPlaybackPosition(87.5);
    expect(onPosition).toHaveBeenCalledWith(87.5);
  });

  it("is a no-op without onPosition support", () => {
    windowMock.AndroidPlayback = {};
    expect(() => notifyPlaybackPosition(10)).not.toThrow();
  });
});

describe("notifyLikedState", () => {
  it("forwards the liked state to AndroidPlayback.onLiked", () => {
    const onLiked = vi.fn();
    windowMock.AndroidPlayback = { onLiked };
    notifyLikedState(true);
    expect(onLiked).toHaveBeenCalledWith(true);

    notifyLikedState(false);
    expect(onLiked).toHaveBeenCalledWith(false);
  });

  it("is a safe no-op without a bridge or when onLiked is missing", () => {
    windowMock.AndroidPlayback = {};
    expect(() => notifyLikedState(true)).not.toThrow();
  });

  it("does not throw when the bridge throws", () => {
    windowMock.AndroidPlayback = {
      onLiked: vi.fn(() => {
        throw new Error("bridge threw");
      }),
    };
    expect(() => notifyLikedState(true)).not.toThrow();
  });
});

describe("installMediaCommandHandler", () => {
  it("dispatches play/pause/next/prev commands", () => {
    const handlers = { play: vi.fn(), pause: vi.fn(), next: vi.fn(), prev: vi.fn() };
    const cleanup = installMediaCommandHandler(handlers);
    windowMock.__melodymap_media_command?.("play");
    windowMock.__melodymap_media_command?.("pause");
    windowMock.__melodymap_media_command?.("next");
    windowMock.__melodymap_media_command?.("prev");
    expect(handlers.play).toHaveBeenCalledTimes(1);
    expect(handlers.pause).toHaveBeenCalledTimes(1);
    expect(handlers.next).toHaveBeenCalledTimes(1);
    expect(handlers.prev).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("dispatches like, unlike, and toggle_like commands", () => {
    const handlers = { like: vi.fn() };
    const cleanup = installMediaCommandHandler(handlers);
    windowMock.__melodymap_media_command?.("like");
    windowMock.__melodymap_media_command?.("unlike");
    windowMock.__melodymap_media_command?.("toggle_like");
    expect(handlers.like).toHaveBeenCalledTimes(3);
    cleanup();
  });

  it("passes the track id through from a like:<id> command", () => {
    const like = vi.fn();
    const cleanup = installMediaCommandHandler({ like });
    // Native ids contain ':' themselves, so only the first segment is the command.
    windowMock.__melodymap_media_command?.("like:saavn:trackid:XYZ123");
    expect(like).toHaveBeenCalledWith("saavn:trackid:XYZ123");
    cleanup();
  });

  it("omits the track id for a bare like command", () => {
    const like = vi.fn();
    const cleanup = installMediaCommandHandler({ like });
    windowMock.__melodymap_media_command?.("like:");
    expect(like).toHaveBeenCalledWith(undefined);
    cleanup();
  });

  it("parses seek:<seconds> commands", () => {
    const seek = vi.fn();
    installMediaCommandHandler({ seek });
    windowMock.__melodymap_media_command?.("seek:142.5");
    expect(seek).toHaveBeenCalledWith(142.5);
    windowMock.__melodymap_media_command?.("seek:notanumber");
    expect(seek).toHaveBeenCalledTimes(1);
  });

  it("swallows handler exceptions and unknown commands", () => {
    installMediaCommandHandler({
      play: vi.fn(() => {
        throw new Error("nope");
      }),
    });
    expect(() => windowMock.__melodymap_media_command?.("play")).not.toThrow();
    expect(() => windowMock.__melodymap_media_command?.("mystery")).not.toThrow();
  });

  it("removes the dispatcher on cleanup", () => {
    const cleanup = installMediaCommandHandler({ play: vi.fn() });
    expect(windowMock.__melodymap_media_command).toBeTypeOf("function");
    cleanup();
    expect(windowMock.__melodymap_media_command).toBeUndefined();
  });
});

describe("requestBatteryOptimizationExemption", () => {
  it("prompts once per install and remembers the flag", () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    const request = vi.fn();
    windowMock.AndroidPlayback = { requestIgnoreBatteryOptimizations: request };
    requestBatteryOptimizationExemption();
    requestBatteryOptimizationExemption();
    requestBatteryOptimizationExemption();
    expect(request).toHaveBeenCalledTimes(1);
    expect(storage.get("melodymap.battery_prompt.v1")).toBe("1");
  });

  it("is a no-op on the web and without the bridge method", () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
    const request = vi.fn();
    windowMock.AndroidPlayback = { requestIgnoreBatteryOptimizations: request };
    requestBatteryOptimizationExemption();
    expect(request).not.toHaveBeenCalled();

    windowMock.AndroidPlayback = {};
    requestBatteryOptimizationExemption();
    expect(storage.get("melodymap.battery_prompt.v1")).toBeUndefined();
  });

  it("still prompts when localStorage is unavailable", () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    const request = vi.fn();
    windowMock.AndroidPlayback = { requestIgnoreBatteryOptimizations: request };
    windowMock.localStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    requestBatteryOptimizationExemption();
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe("Call-state & mid-song playback stability guards", () => {
  it("reports true when AndroidPlayback.isCallActive returns true and handles missing/throwing bridges", () => {
    expect(isNativeCallActive()).toBe(false);

    windowMock.AndroidPlayback = { isCallActive: vi.fn(() => true) };
    expect(isNativeCallActive()).toBe(true);

    windowMock.AndroidPlayback = { isCallActive: vi.fn(() => false) };
    expect(isNativeCallActive()).toBe(false);

    windowMock.AndroidPlayback = {
      isCallActive: vi.fn(() => {
        throw new Error("bridge unavailable");
      }),
    };
    expect(isNativeCallActive()).toBe(false);
  });

  it("blocks incoming-call auto-play in native service/audio player and recovers mid-song stalls", () => {
    const playerSource = readFileSync(resolve(__dirname, "./use-audio-player.ts"), "utf-8");
    const serviceSource = readFileSync(
      resolve(__dirname, "../../android/app/src/main/java/com/melodymap/music/MediaPlaybackService.java"),
      "utf-8",
    );
    const bridgeSource = readFileSync(
      resolve(__dirname, "../../android/app/src/main/java/com/melodymap/music/PlaybackBridge.java"),
      "utf-8",
    );

    // 1. Mid-song stalls must trigger reconnect using stallAnchorPos even when audio.currentTime > 0 && !audio.paused
    expect(playerSource).toContain("scheduleStallReconnect");
    expect(playerSource).toContain("Math.abs((audio.currentTime || 0) - stallAnchorPos) < 0.25");

    // 2. Unrequested OS/focus play events and call-state play attempts are paused/blocked immediately
    expect(playerSource).toContain("if (isNativeCallActive() || !wantPlayRef.current)");
    expect(playerSource).toContain("suppressExternalPauseUntilRef");

    // 3. Native Android service & bridge block play commands during MODE_RINGTONE / MODE_IN_CALL / MODE_IN_COMMUNICATION
    expect(bridgeSource).toContain("AudioManager.MODE_RINGTONE");
    expect(bridgeSource).toContain("isCallActive");
    expect(serviceSource).toContain("isCallOrCooldownGuardActive");
    expect(serviceSource).toContain("addOnModeChangedListener");
  });
});
