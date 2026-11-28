import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { clearTrackSources, formatPlaybackSource, getTrackSource, tagTrackSource } from "./rec-source";

describe("rec-source", () => {
  beforeEach(() => clearTrackSources());

  it("tags tracks and reads the source back", () => {
    tagTrackSource([{ id: "a" }, { id: "b" }], "autodj-radio");
    expect(getTrackSource("a")).toBe("autodj-radio");
    expect(getTrackSource("b")).toBe("autodj-radio");
  });

  it("returns undefined for untagged, empty or missing ids", () => {
    expect(getTrackSource("nope")).toBeUndefined();
    expect(getTrackSource("")).toBeUndefined();
    expect(getTrackSource(undefined)).toBeUndefined();
  });

  it("latest tag wins and tracks without ids are ignored", () => {
    tagTrackSource([{ id: "a" }, {}], "made-for-you");
    tagTrackSource([{ id: "a" }], "autodj-taste");
    expect(getTrackSource("a")).toBe("autodj-taste");
  });

  it("evicts the oldest entries beyond 1000", () => {
    const tracks = Array.from({ length: 1005 }, (_, i) => ({ id: `t${i}` }));
    tagTrackSource(tracks, "x");
    expect(getTrackSource("t0")).toBeUndefined();
    expect(getTrackSource("t4")).toBeUndefined();
    expect(getTrackSource("t5")).toBe("x");
    expect(getTrackSource("t1004")).toBe("x");
  });

  it("fails if any playSong or startQueue call site in routes/index.tsx is missing an explicit source tag", () => {
    const routeCode = readFileSync(resolve(__dirname, "../routes/index.tsx"), "utf-8");

    // All startQueue(...) call sites must pass 3 arguments: (tracks, index, source)
    const sqMatches = [...routeCode.matchAll(/startQueue\s*\(([^)]+)\)/g)];
    expect(sqMatches.length).toBeGreaterThan(0);
    for (const match of sqMatches) {
      const argString = match[1] ?? "";
      const args = argString.split(",").map((s) => s.trim());
      expect(args.length, `startQueue call missing source: ${match[0]}`).toBeGreaterThanOrEqual(3);
    }

    // All playSong(...) call sites must pass 3 arguments: (track, surroundingQueue, source)
    const psMatches = [...routeCode.matchAll(/playSong\s*\(([^)]+)\)/g)];
    expect(psMatches.length).toBeGreaterThan(0);
    for (const match of psMatches) {
      const argString = match[1] ?? "";
      const args = argString.split(",").map((s) => s.trim());
      expect(args.length, `playSong call missing source: ${match[0]}`).toBeGreaterThanOrEqual(3);
    }
  });

  describe("formatPlaybackSource", () => {
    it("formats core recommendation sources accurately", () => {
      expect(formatPlaybackSource("daily-mix")).toBe("Daily Mix");
      expect(formatPlaybackSource("discover")).toBe("Fresh Mix");
      expect(formatPlaybackSource("fresh-voices")).toBe("Fresh Mix");
      expect(formatPlaybackSource("made-for-you")).toBe("Made For You");
      expect(formatPlaybackSource("offline-mix")).toBe("Offline Mix");
      expect(formatPlaybackSource("mix")).toBe("Explore Mix");
    });

    it("formats explore and discovery sources", () => {
      expect(formatPlaybackSource("trending")).toBe("Explore • Trending");
      expect(formatPlaybackSource("new-releases")).toBe("Explore • New Releases");
      expect(formatPlaybackSource("old-songs")).toBe("Explore • Classics");
      expect(formatPlaybackSource("search")).toBe("Search Results");
      expect(formatPlaybackSource("languages")).toBe("Languages");
    });

    it("formats audio stories and podcasts with titles", () => {
      expect(formatPlaybackSource("story")).toBe("Melody Stories");
      expect(formatPlaybackSource("story", { album: "Cheekatlo Suryudu" })).toBe("Story • Cheekatlo Suryudu");
      expect(formatPlaybackSource("story:Valmiki Ramayanam")).toBe("Story • Valmiki Ramayanam");

      expect(formatPlaybackSource("podcasts")).toBe("Podcasts");
      expect(formatPlaybackSource("podcasts", { album: "Tech Talks" })).toBe("Podcast • Tech Talks");
      expect(formatPlaybackSource("podcasts:The Daily Show")).toBe("Podcast • The Daily Show");
    });

    it("formats user library and custom playlist names", () => {
      expect(formatPlaybackSource("likes")).toBe("My Favourites");
      expect(formatPlaybackSource("history")).toBe("Recently Played");
      expect(formatPlaybackSource("downloads")).toBe("Downloaded Songs");
      expect(formatPlaybackSource("library")).toBe("Your Library");
      expect(formatPlaybackSource("playlist:Tollywood Bangers")).toBe("Tollywood Bangers");
      expect(formatPlaybackSource("playlist")).toBe("Playlists");
    });

    it("formats moods, radio, and ambient sources", () => {
      expect(formatPlaybackSource("mood:Deep Focus")).toBe("Mood • Deep Focus");
      expect(formatPlaybackSource("mood")).toBe("Moods & Energy");
      expect(formatPlaybackSource("ambient")).toBe("Ambient Radar");
      expect(formatPlaybackSource("radar")).toBe("Ambient Radar");
      expect(formatPlaybackSource("autodj-radio")).toBe("Song Radio");
      expect(formatPlaybackSource("autodj-taste")).toBe("Taste Mix");
      expect(formatPlaybackSource("dj")).toBe("Melody DJ");
      expect(formatPlaybackSource("jam")).toBe("Jam Session");
    });

    it("falls back to track metadata or active tab when source tag is missing", () => {
      expect(formatPlaybackSource(undefined, { id: "story:ch-1", album: "Ramayanam" })).toBe("Story • Ramayanam");
      expect(formatPlaybackSource(undefined, { source: "podcast", album: "TED Talks" })).toBe("Podcast • TED Talks");
      expect(formatPlaybackSource(undefined, null, "explore")).toBe("Explore");
      expect(formatPlaybackSource(undefined, null, "podcasts")).toBe("Podcasts");
      expect(formatPlaybackSource(undefined, null, "stories")).toBe("Melody Stories");
      expect(formatPlaybackSource(undefined, null, "likes")).toBe("My Favourites");
      expect(formatPlaybackSource()).toBe("Made For You");
    });
  });
});
