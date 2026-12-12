import { describe, it, expect, vi, afterEach } from "vitest";
import { isOriginalSong, isSearchTrackAcceptable } from "./track-filters";
import { filterAndOrderSearchTracks } from "./library";
import { dedupeTracks, extractTrackVersion } from "./track-dedup";
import { rankSearchTracks, searchHybrid, simplifySearchQuery } from "./music-hybrid.server";
import * as saavnModule from "./providers/saavn";
import * as deezerModule from "./providers/deezer";
import * as multiSearchModule from "./providers/multi-search";

describe("Search Engine Song Discovery Fixes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("DJ artists and non-original artist filtering", () => {
    it("allows genuine DJ artists such as DJ Snake and DJ Khaled in isOriginalSong", () => {
      expect(isOriginalSong({ title: "Let Me Love You", artist: "DJ Snake, Justin Bieber", album: "Encore" })).toBe(true);
      expect(isOriginalSong({ title: "Taki Taki", artist: "DJ Snake, Selena Gomez" })).toBe(true);
      expect(isOriginalSong({ title: "Wild Thoughts", artist: "DJ Khaled, Rihanna" })).toBe(true);
    });

    it("still rejects explicit DJ Mix / DJ Remix channels in isOriginalSong", () => {
      expect(isOriginalSong({ title: "Track Title", artist: "DJ Mix" })).toBe(false);
      expect(isOriginalSong({ title: "Track Title", artist: "DJ Remix" })).toBe(false);
    });
  });

  describe("isSearchTrackAcceptable preserves explicitly searched songs", () => {
    it("keeps film and devotional-named hits as well as songs by Sri Krishna / Krishna Kanth", () => {
      expect(isSearchTrackAcceptable({ title: "Oh Sita Hey Rama", artist: "S. P. Charan, Ramya Behara", album: "Sita Ramam (Telugu)" })).toBe(true);
      expect(isSearchTrackAcceptable({ title: "Shiva Shiva Shankara", artist: "Devi Sri Prasad, Shankar Mahadevan", album: "Damarukam" })).toBe(true);
      expect(isSearchTrackAcceptable({ title: "Deva Shree Ganesha", artist: "Ajay-Atul", album: "Agneepath" })).toBe(true);
      expect(isSearchTrackAcceptable({ title: "Hanuman Chalisa", artist: "Shankar Mahadevan", album: "Hanuman Chalisa" })).toBe(true);
      expect(isSearchTrackAcceptable({ title: "Ala Vaikunthapurramuloo", artist: "Sri Krishna, Priya Sisters", album: "Ala Vaikunthapurramuloo" })).toBe(true);
      expect(isSearchTrackAcceptable({ title: "MalliRaava", artist: "Shravan Bharadwaj, Krishna Kanth", album: "MalliRaava" })).toBe(true);
    });

    it("keeps official variants and songs indexed under compilation albums", () => {
      expect(isSearchTrackAcceptable({ title: "Channa Mereya (Unplugged)", artist: "Arijit Singh", album: "Ae Dil Hai Mushkil" })).toBe(true);
      expect(isSearchTrackAcceptable({ title: "Samajavaragamana - Female", artist: "Shreya Ghoshal", album: "Ala Vaikunthapurramuloo" })).toBe(true);
      expect(isSearchTrackAcceptable({ title: "Kun Faya Kun", artist: "A. R. Rahman", album: "World Music Day - Best Of Bollywood Hits" })).toBe(true);
      expect(isSearchTrackAcceptable({ title: "Chuttamalle", artist: "Shilpa Rao", album: "World Music Day - Top 10 Telugu Superhits" })).toBe(true);
    });

    it("still rejects spoken-word promos, creator handles, jukeboxes, and long non-song uploads", () => {
      expect(isSearchTrackAcceptable({ title: "Director Speech at Audio Launch", artist: "Anchor" })).toBe(false);
      expect(isSearchTrackAcceptable({ title: "Chaganti Koteswara Rao Pravachanam", artist: "Chaganti" })).toBe(false);
      expect(isSearchTrackAcceptable({ title: "Real Song", artist: "@creatorchannel" })).toBe(false);
      expect(isSearchTrackAcceptable({ title: "All Time Telugu Songs Jukebox", artist: "Various Artists" })).toBe(false);
      expect(isSearchTrackAcceptable({ title: "Full Concert Stream", artist: "Artist", durationSeconds: 1800 })).toBe(false);
    });
  });

  describe("dedupeTracks preserves distinct versions and languages in search results", () => {
    it("treats - Male and - Female recordings as distinct versions", () => {
      expect(extractTrackVersion("Samajavaragamana - Male")).toBe("male");
      expect(extractTrackVersion("Samajavaragamana - Female")).toBe("female");

      const tracks = [
        { id: "saavn:m1", title: "Samajavaragamana - Male", artist: "Sid Sriram", album: "Ala Vaikunthapurramuloo", duration: "3:24", languageCode: "telugu" },
        { id: "saavn:f1", title: "Samajavaragamana - Female", artist: "Shreya Ghoshal", album: "Ala Vaikunthapurramuloo", duration: "3:24", languageCode: "telugu" },
      ];
      expect(dedupeTracks(tracks)).toHaveLength(2);
    });

    it("does not collapse different language versions of a searched track", () => {
      const tracks = [
        { id: "saavn:te1", title: "Chuttamalle", artist: "Shilpa Rao", duration: "3:42", languageCode: "telugu" },
        { id: "saavn:hi1", title: "Dheere Dheere", artist: "Shilpa Rao", duration: "3:42", languageCode: "hindi" },
        { id: "saavn:kn1", title: "Samajavaragamana", artist: "Armaan Malik", duration: "3:40", languageCode: "kannada" },
        { id: "saavn:te2", title: "Samajavaragamana", artist: "Sid Sriram", duration: "3:40", languageCode: "telugu" },
      ];
      expect(dedupeTracks(tracks)).toHaveLength(4);
    });
  });

  describe("filterAndOrderSearchTracks never deletes valid cross-language search hits", () => {
    it("keeps English/Hindi songs when Telugu track also matches, keeping exact title match first", () => {
      const raw = [
        { id: "saavn:en1", title: "Love Story", artist: "Taylor Swift", album: "Fearless", languageCode: "english" },
        { id: "saavn:te1", title: "Saranga Dariya", artist: "Mangli", album: "Love Story", languageCode: "telugu" },
      ];

      const ordered = filterAndOrderSearchTracks(raw, {
        type: "songs",
        query: "Love Story",
        languages: ["Telugu"],
      });

      expect(ordered.map((t) => t.id)).toEqual(["saavn:en1", "saavn:te1"]);
    });

    it("prioritizes preferred language first within the same relevance tier", () => {
      const raw = [
        { id: "saavn:hi1", title: "Inthandham", artist: "SPB Charan", album: "Sita Ramam (Hindi)", languageCode: "hindi" },
        { id: "saavn:te1", title: "Inthandham", artist: "SPB Charan", album: "Sita Ramam (Telugu)", languageCode: "telugu" },
        { id: "saavn:te2", title: "Oh Sita Hey Rama", artist: "SPB Charan", album: "Sita Ramam (Telugu)", languageCode: "telugu" },
      ];

      const ordered = filterAndOrderSearchTracks(raw, {
        type: "songs",
        query: "Sita Ramam",
        languages: ["Telugu"],
      });

      expect(ordered.map((t) => t.id)).toEqual(["saavn:te1", "saavn:te2", "saavn:hi1"]);
    });

    it("keeps multi-word English 'song artist' hits above partial regional keyword matches even when user selects Indian languages", () => {
      const raw = [
        { id: "saavn:te-city", title: "City Lights", artist: "Telugu Singer", languageCode: "telugu" },
        { id: "saavn:en-bl", title: "Blinding Lights", artist: "The Weeknd", languageCode: "english" },
      ];

      const ordered = filterAndOrderSearchTracks(raw, {
        type: "songs",
        query: "blinding lights weeknd",
        languages: ["Telugu", "Hindi"],
      });

      expect(ordered.map((t) => t.id)).toEqual(["saavn:en-bl", "saavn:te-city"]);
    });
  });

  describe("simplifySearchQuery & searchHybrid recovery + fallback", () => {
    it("strips filler keywords like lyrics / full song / audio song cleanly", () => {
      expect(simplifySearchQuery("kesariya lyrics")).toBe("kesariya");
      expect(simplifySearchQuery("chuttamalle full song")).toBe("chuttamalle");
      expect(simplifySearchQuery("Kesariya (From \"Brahmastra\") audio song")).toBe("Kesariya");
    });

    it("recovers sparse search results using simplified query and album expansion", async () => {
      const saavnSpy = vi.spyOn(saavnModule, "searchSaavn").mockImplementation(async (q) => {
        if (q === "kesariya lyrics") {
          return [{
            id: "saavn:1", canonicalTrackId: "saavn:1", title: "Kesariya", artist: "Arijit Singh",
            duration: "4:28", durationSeconds: 268, thumbnail: "", provider: "saavn", providerTrackId: "1", playable: true,
          }];
        }
        return [
          {
            id: "saavn:1", canonicalTrackId: "saavn:1", title: "Kesariya", artist: "Arijit Singh",
            duration: "4:28", durationSeconds: 268, thumbnail: "", provider: "saavn", providerTrackId: "1", playable: true,
          },
          {
            id: "saavn:2", canonicalTrackId: "saavn:2", title: "Kesariya Dance Mix", artist: "Pritam",
            duration: "3:40", durationSeconds: 220, thumbnail: "", provider: "saavn", providerTrackId: "2", playable: true,
          },
        ];
      });
      vi.spyOn(saavnModule, "searchSaavnCollections").mockResolvedValue([]);

      const res = await searchHybrid("kesariya lyrics", 20);
      expect(saavnSpy).toHaveBeenCalledWith("kesariya", expect.objectContaining({ includeVariants: true }));
      expect(res.tracks.map((t) => t.id)).toContain("saavn:2");
      expect(res.tracks[0]?.id).toBe("saavn:1");
    });

    it("uses collection search when artist/album/playlist filter is selected", async () => {
      const collSpy = vi.spyOn(saavnModule, "searchSaavnCollections").mockResolvedValue([
        {
          id: "saavn:sk1", canonicalTrackId: "saavn:sk1", title: "Kurchi Madathapetti", artist: "Sri Krishna",
          duration: "3:36", durationSeconds: 216, thumbnail: "", provider: "saavn", providerTrackId: "sk1", playable: true,
        },
      ]);
      vi.spyOn(saavnModule, "searchSaavn").mockResolvedValue([]);

      const res = await searchHybrid("Sri Krishna", 20, undefined, "artists");
      expect(collSpy).toHaveBeenCalledWith("Sri Krishna", "artists", 20);
      expect(res.tracks.map((t) => t.id)).toEqual(["saavn:sk1"]);
    });

    it("falls back to playable multi-provider tracks when JioSaavn returns nothing, ignoring non-playable Deezer stubs", async () => {
      vi.spyOn(saavnModule, "searchSaavn").mockResolvedValue([]);
      vi.spyOn(saavnModule, "searchSaavnCollections").mockResolvedValue([]);
      vi.spyOn(multiSearchModule, "searchMultiProvider").mockResolvedValue({
        tracks: [
          {
            id: "deezer:99", canonicalTrackId: "deezer:99", title: "Indie Song", artist: "Indie Artist",
            duration: "3:20", durationSeconds: 200, thumbnail: "", provider: "deezer", providerTrackId: "99", playable: false,
          },
          {
            id: "audius:77", canonicalTrackId: "audius:77", title: "Indie Song", artist: "Indie Artist",
            duration: "3:20", durationSeconds: 200, thumbnail: "", provider: "audius", providerTrackId: "77", playable: true,
            playbackSource: { provider: "audius", providerTrackId: "77", url: "https://audius.co/stream/77", type: "full" },
          },
        ],
        sourcesConsulted: ["saavn", "audius", "deezer"],
        totalRawCandidates: 2,
      });

      const res = await searchHybrid("Indie Song", 20);
      expect(res.tracks.map((t) => t.id)).toEqual(["audius:77"]);
    });

    it("ranks 'song artist' hits above covers and uses playCount as a bounded tie-breaker", () => {
      const ranked = rankSearchTracks(
        [
          {
            id: "saavn:cover", title: "Blinding Lights (Piano Cover)", artist: "Acoustic Covers",
            duration: "3:15", thumbnail: "", playCount: 950,
          },
          {
            id: "saavn:clone", title: "Blinding Lights", artist: "The Weeknd",
            duration: "3:20", thumbnail: "", playCount: 400,
          },
          {
            id: "saavn:official", title: "Blinding Lights", artist: "The Weeknd",
            duration: "3:20", thumbnail: "", playCount: 25_000_000,
          },
        ],
        "blinding lights weeknd",
      );

      expect(ranked.map((t) => t.id)).toEqual(["saavn:official", "saavn:clone", "saavn:cover"]);
    });

    it("uses Deezer canonical metadata to recover English hits when direct JioSaavn search only yields noise", async () => {
      vi.spyOn(saavnModule, "searchSaavnCollections").mockResolvedValue([]);
      vi.spyOn(saavnModule, "searchSaavn").mockImplementation(async (q) => {
        if (q.toLowerCase().includes("blinding lights the weeknd")) {
          return [
            {
              id: "saavn:bl-real", canonicalTrackId: "saavn:bl-real", title: "Blinding Lights", artist: "The Weeknd",
              duration: "3:20", durationSeconds: 200, thumbnail: "", provider: "saavn", providerTrackId: "bl-real",
              playCount: 40_000_000, playable: true,
              playbackSource: { provider: "saavn", providerTrackId: "bl-real", url: "https://aac.saavncdn.com/bl_320.mp4", type: "full" },
            },
          ];
        }
        return [
          {
            id: "saavn:noise", canonicalTrackId: "saavn:noise", title: "Weekend Vibes", artist: "Some Artist",
            duration: "3:10", durationSeconds: 190, thumbnail: "", provider: "saavn", providerTrackId: "noise", playable: true,
          },
        ];
      });
      vi.spyOn(deezerModule, "searchDeezerTracks").mockResolvedValue([
        {
          id: "deezer:899", canonicalTrackId: "deezer:899", title: "Blinding Lights", artist: "The Weeknd",
          duration: "3:20", durationSeconds: 200, thumbnail: "", provider: "deezer", providerTrackId: "899", playable: false,
        },
      ]);

      const res = await searchHybrid("blinding lites weeknd", 20);
      expect(res.tracks[0]?.id).toBe("saavn:bl-real");
    });

    it("triggers Audius fallback when JioSaavn only returns weak partial matches", async () => {
      vi.spyOn(saavnModule, "searchSaavnCollections").mockResolvedValue([]);
      vi.spyOn(saavnModule, "searchSaavn").mockResolvedValue([
        {
          id: "saavn:unrelated", canonicalTrackId: "saavn:unrelated", title: "Midnight Rain India", artist: "Other",
          duration: "3:00", durationSeconds: 180, thumbnail: "", provider: "saavn", providerTrackId: "unrelated", playable: true,
        },
      ]);
      vi.spyOn(deezerModule, "searchDeezerTracks").mockResolvedValue([]);
      vi.spyOn(multiSearchModule, "searchMultiProvider").mockResolvedValue({
        tracks: [
          {
            id: "audius:en-1", canonicalTrackId: "audius:en-1", title: "Midnight Drive", artist: "Synthwave Kid",
            duration: "3:45", durationSeconds: 225, thumbnail: "", provider: "audius", providerTrackId: "en-1", playable: true,
            playbackSource: { provider: "audius", providerTrackId: "en-1", url: "https://discoveryprovider.audius.co/v1/tracks/en-1/stream", type: "full" },
          },
        ],
        sourcesConsulted: ["saavn", "audius"],
        totalRawCandidates: 1,
      });

      const res = await searchHybrid("Midnight Drive Synthwave Kid", 20);
      expect(res.tracks[0]?.id).toBe("audius:en-1");
    });
  });
});
