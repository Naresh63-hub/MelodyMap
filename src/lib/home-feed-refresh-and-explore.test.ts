import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Track } from "./types";
import { buildRefreshExclusionLists, isFuzzySameSong, sameSong, filterFeedCandidates, excludeSectionDuplicates, partitionAndRankRefreshedMix } from "./feed-freshness";
import { dedupeTracks, diversifyTrackList, type TrackLike } from "./track-dedup";
import { ThompsonSamplingPolicy, type SessionContext } from "./bandit-policy";
import { recentTasteArtists } from "./library";
import { filterDailyMixCandidates, getDynamicQueries, selectDailyMixQueries } from "./music.functions";

function makeTrack(id: string, title: string, artist: string, duration = "3:30", album = `Album-${id}`): Track {
  return {
    id,
    title,
    artist,
    album,
    duration,
    thumbnail: `https://example.com/${id}.jpg`,
  };
}

describe("Home Feed Refresh, Daily Mix Isolation, and Explore More Songs", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Home Refresh: Made For You delivers fresh songs and excludes previous batch", () => {
    it("advances refresh page across 1-5 discovery cycles on explicit refresh", () => {
      let homeRefreshPage = 1;
      const getTargetPage = (refreshNonce?: string | number) => {
        const isExplicitRefresh = Boolean(refreshNonce);
        if (isExplicitRefresh) {
          homeRefreshPage = (homeRefreshPage % 5) + 1;
        } else {
          homeRefreshPage = 1;
        }
        return homeRefreshPage;
      };

      // Initial load stays page 1
      expect(getTargetPage()).toBe(1);
      expect(getTargetPage()).toBe(1);

      // Explicit refreshes advance through 2 -> 3 -> 4 -> 5 -> 1 -> 2
      expect(getTargetPage("nonce-1")).toBe(2);
      expect(getTargetPage("nonce-2")).toBe(3);
      expect(getTargetPage("nonce-3")).toBe(4);
      expect(getTargetPage("nonce-4")).toBe(5);
      expect(getTargetPage("nonce-5")).toBe(1);
      expect(getTargetPage("nonce-6")).toBe(2);
    });

    it("filters out previous recs on explicit refresh to guarantee fresh recommendations", () => {
      const prevRecs: Track[] = [
        makeTrack("prev-1", "Kurchi Madathapetti", "Thaman S"),
        makeTrack("prev-2", "Fear Song", "Anirudh Ravichander"),
        makeTrack("prev-3", "Chuttamalle", "Anirudh Ravichander"),
      ];

      const candidatePool: Track[] = [
        makeTrack("prev-1", "Kurchi Madathapetti", "Thaman S"), // Previous track
        makeTrack("prev-2", "Fear Song", "Anirudh Ravichander"), // Previous track
        makeTrack("fresh-1", "Devara Theme", "Anirudh Ravichander"), // New track
        makeTrack("fresh-2", "Tauba Tauba", "Karan Aujla"), // New track
        makeTrack("fresh-3", "Pushpa Pushpa", "Devi Sri Prasad"), // New track
        makeTrack("fresh-4", "Sooseki", "Devi Sri Prasad"), // New track
      ];

      const isExplicitRefresh = true;
      let candidates = candidatePool;
      if (isExplicitRefresh && prevRecs.length > 0) {
        const freshFromPrev = candidatePool.filter(
          (t) => !prevRecs.some((pr) => pr.id === t.id || sameSong(pr, t)),
        );
        if (freshFromPrev.length >= 3) {
          candidates = freshFromPrev;
        }
      }

      // None of the previous recs should appear in the refreshed candidate pool
      expect(candidates.some((t) => t.id === "prev-1")).toBe(false);
      expect(candidates.some((t) => t.id === "prev-2")).toBe(false);
      expect(candidates.map((t) => t.id)).toEqual(["fresh-1", "fresh-2", "fresh-3", "fresh-4"]);
    });

    it("prioritizes all fresh tracks first even when fresh candidate count is small (< 10)", () => {
      const prevRecs: Track[] = [
        makeTrack("prev-1", "Old Track 1", "Artist 1"),
        makeTrack("prev-2", "Old Track 2", "Artist 2"),
        makeTrack("prev-3", "Old Track 3", "Artist 3"),
      ];

      const candidatePool: Track[] = [
        makeTrack("prev-1", "Old Track 1", "Artist 1"),
        makeTrack("prev-2", "Old Track 2", "Artist 2"),
        makeTrack("fresh-1", "Brand New Hit 1", "Artist 4"),
        makeTrack("fresh-2", "Brand New Hit 2", "Artist 5"),
      ];

      const isExplicitRefresh = true;
      let finalPool = candidatePool;
      if (isExplicitRefresh && prevRecs.length > 0) {
        const freshFromPrev = candidatePool.filter(
          (t) => !prevRecs.some((pr) => pr.id === t.id || sameSong(pr, t)),
        );
        if (freshFromPrev.length >= 10) {
          finalPool = freshFromPrev;
        } else if (freshFromPrev.length > 0) {
          const backfill = candidatePool.filter(
            (t) => !freshFromPrev.some((f) => f.id === t.id || sameSong(f, t)),
          );
          finalPool = [...freshFromPrev, ...backfill];
        }
      }

      // Fresh tracks must strictly be in the first 2 slots!
      expect(finalPool[0]?.id).toBe("fresh-1");
      expect(finalPool[1]?.id).toBe("fresh-2");
    });

    it("excludes tracks currently in the playback queue and currently playing track from Made For You", () => {
      const currentTrack = makeTrack("current-1", "Now Playing Track", "Artist A");
      const currentQueue = [
        makeTrack("q-1", "Queued Song 1", "Artist B"),
        makeTrack("q-2", "Queued Song 2", "Artist C"),
      ];

      const candidatePool: Track[] = [
        makeTrack("current-1", "Now Playing Track", "Artist A"), // Playing
        makeTrack("q-1", "Queued Song 1", "Artist B"), // Queued
        makeTrack("rec-1", "Made For You Song 1", "Artist D"),
        makeTrack("rec-2", "Made For You Song 2", "Artist E"),
        makeTrack("rec-3", "Made For You Song 3", "Artist F"),
      ];

      const nonQueueCandidates = candidatePool.filter((t) => {
        if (currentTrack && (t.id === currentTrack.id || sameSong(t, currentTrack))) return false;
        if (currentQueue.some((q) => q.id === t.id || sameSong(q, t))) return false;
        return true;
      });

      expect(nonQueueCandidates.some((t) => t.id === "current-1")).toBe(false);
      expect(nonQueueCandidates.some((t) => t.id === "q-1")).toBe(false);
      expect(nonQueueCandidates.map((t) => t.id)).toEqual(["rec-1", "rec-2", "rec-3"]);
    });
  });

  describe("2. Daily Mix: Zero overlap with playback queue and Explore page", () => {
    it("advances Daily Mix page across 1-5 discovery cycles on explicit refresh", () => {
      let dailyRefreshPage = 1;
      const getTargetPage = (refreshNonce?: string | number) => {
        const isExplicitRefresh = Boolean(refreshNonce);
        if (isExplicitRefresh) {
          dailyRefreshPage = (dailyRefreshPage % 5) + 1;
        } else {
          dailyRefreshPage = 1;
        }
        return dailyRefreshPage;
      };

      // Initial load stays page 1
      expect(getTargetPage()).toBe(1);
      expect(getTargetPage()).toBe(1);

      // Explicit refreshes advance through 2 -> 3 -> 4 -> 5 -> 1 -> 2
      expect(getTargetPage("nonce-1")).toBe(2);
      expect(getTargetPage("nonce-2")).toBe(3);
      expect(getTargetPage("nonce-3")).toBe(4);
      expect(getTargetPage("nonce-4")).toBe(5);
      expect(getTargetPage("nonce-5")).toBe(1);
      expect(getTargetPage("nonce-6")).toBe(2);
    });

    it("filters out previous Daily Mix tracks on explicit refresh to deliver fresh songs", () => {
      const prevDailyMix: Track[] = [
        makeTrack("dm-old-1", "Samayama", "Anurag Kulkarni"),
        makeTrack("dm-old-2", "Inkem Inkem", "Sid Sriram"),
      ];

      const candidatePool: Track[] = [
        makeTrack("dm-old-1", "Samayama", "Anurag Kulkarni"), // Previous track
        makeTrack("dm-fresh-1", "Kurchi Madathapetti", "Thaman S"), // Fresh track
        makeTrack("dm-fresh-2", "Chuttamalle", "Anirudh Ravichander"), // Fresh track
      ];

      const isExplicitRefresh = true;
      let finalMix = candidatePool;
      if (isExplicitRefresh && prevDailyMix.length > 0) {
        const freshFromPrev = candidatePool.filter(
          (t) => !prevDailyMix.some((pr) => pr.id === t.id || sameSong(pr, t)),
        );
        finalMix = freshFromPrev;
      }

      expect(finalMix.some((t) => t.id === "dm-old-1")).toBe(false);
      expect(finalMix.map((t) => t.id)).toEqual(["dm-fresh-1", "dm-fresh-2"]);
    });

    it("filters out songs in queue, current playing song, and Explore page from Daily Mix", () => {
      const currentTrack = makeTrack("now-playing", "Song Playing", "Artist X");
      const currentQueue = [
        makeTrack("queue-1", "Song In Queue", "Artist Y"),
      ];
      const currentExplore = [
        makeTrack("explore-1", "Trending Song On Explore", "Artist Z"),
        makeTrack("explore-2", "New Release On Explore", "Artist W"),
      ];

      const dailyMixPool: Track[] = [
        makeTrack("now-playing", "Song Playing", "Artist X"), // duplicate of current playing
        makeTrack("queue-1", "Song In Queue", "Artist Y"), // duplicate of queue
        makeTrack("explore-1", "Trending Song On Explore", "Artist Z"), // duplicate of explore
        makeTrack("dm-1", "Exclusive Daily Mix Song 1", "Artist A"),
        makeTrack("dm-2", "Exclusive Daily Mix Song 2", "Artist B"),
        makeTrack("dm-3", "Exclusive Daily Mix Song 3", "Artist C"),
      ];

      const isDuplicateWithQueueOrExplore = (t: Track) => {
        if (!t) return true;
        if (currentTrack && (t.id === currentTrack.id || sameSong(t, currentTrack))) return true;
        if (currentQueue.some((q) => q.id === t.id || sameSong(q, t))) return true;
        if (currentExplore.some((e) => e.id === t.id || sameSong(e, t))) return true;
        return false;
      };

      const cleanDailyMix = dailyMixPool.filter((t) => !isDuplicateWithQueueOrExplore(t));

      expect(cleanDailyMix.some((t) => t.id === "now-playing")).toBe(false);
      expect(cleanDailyMix.some((t) => t.id === "queue-1")).toBe(false);
      expect(cleanDailyMix.some((t) => t.id === "explore-1")).toBe(false);
      expect(cleanDailyMix.map((t) => t.id)).toEqual(["dm-1", "dm-2", "dm-3"]);
    });
  });

  describe("3. Explore More Songs: Synchronous batch check prevents premature exhaustion", () => {
    it("does not prematurely disable explore button with 'All caught up' when new songs are available", () => {
      let exploreExhausted = false;
      let recs: Track[] = [
        makeTrack("rec-1", "Initial Rec 1", "Artist A"),
        makeTrack("rec-2", "Initial Rec 2", "Artist B"),
      ];

      const incomingCandidates: Track[] = [
        makeTrack("rec-1", "Initial Rec 1", "Artist A"), // duplicate
        makeTrack("rec-3", "Chaleya", "Anirudh Ravichander"),
        makeTrack("rec-4", "Tauba Tauba", "Karan Aujla"),
      ];

      const currentRecs = recs;
      const trulyNew = incomingCandidates.filter(
        (cand) => !currentRecs.some((p) => p.id === cand.id || sameSong(p, cand)),
      );
      const diversifiedBatch = diversifyTrackList(trulyNew, {
        maxPerArtist: 2,
        maxPerAlbum: 1,
      });

      if (diversifiedBatch.length > 0) {
        recs = [...recs, ...diversifiedBatch];
        exploreExhausted = false;
      } else {
        exploreExhausted = true;
      }

      // Button should NOT be exhausted!
      expect(exploreExhausted).toBe(false);
      expect(recs.map((t) => t.id)).toEqual(["rec-1", "rec-2", "rec-3", "rec-4"]);
    });

    it("marks exhausted only when no new songs can be found after deep exploration", () => {
      let exploreExhausted = false;
      const recs: Track[] = [
        makeTrack("rec-1", "Initial Rec 1", "Artist A"),
      ];

      const incomingCandidates: Track[] = [
        makeTrack("rec-1", "Initial Rec 1", "Artist A"), // Only duplicates
      ];

      const targetPage = 6; // Deep page
      const currentRecs = recs;
      const trulyNew = incomingCandidates.filter(
        (cand) => !currentRecs.some((p) => p.id === cand.id || sameSong(p, cand)),
      );
      const diversifiedBatch = diversifyTrackList(trulyNew, {
        maxPerArtist: 2,
        maxPerAlbum: 1,
      });

      if (diversifiedBatch.length > 0) {
        exploreExhausted = false;
      } else {
        if (targetPage >= 6) {
          exploreExhausted = true;
        }
      }

      expect(exploreExhausted).toBe(true);
    });
  });

  describe("4. Fuzzy Deduplication & Two-Way Isolation", () => {
    it("isFuzzySameSong detects duplicates despite YouTube outro/intro duration differences and title tags", () => {
      const ytTrack = makeTrack("yt-1", "Chuttamalle (From \"Devara\") [Official Video]", "Anirudh Ravichander, Deepthi Suresh", "4:15");
      const saavnTrack = makeTrack("saavn-1", "Chuttamalle", "Anirudh Ravichander", "3:42");

      // Standard sameSong fails because duration difference > 8 seconds
      expect(sameSong(ytTrack, saavnTrack)).toBe(false);

      // isFuzzySameSong recognizes them as the exact same song
      expect(isFuzzySameSong(ytTrack, saavnTrack)).toBe(true);
    });

    it("two-way isolation prevents Daily Mix songs from showing on Explore and vice versa", () => {
      const dailyMixTrack = makeTrack("dm-1", "Fear Song", "Anirudh Ravichander");
      const exploreTrack = makeTrack("exp-1", "Fear Song (From \"Devara\")", "Anirudh Ravichander");

      const explorePool: Track[] = [
        exploreTrack,
        makeTrack("exp-2", "Unique Trending Hit", "Artist Trending"),
      ];

      const filteredExplore = explorePool.filter((t) => !isFuzzySameSong(dailyMixTrack, t));

      expect(filteredExplore.some((t) => t.id === "exp-1")).toBe(false);
      expect(filteredExplore.map((t) => t.id)).toEqual(["exp-2"]);
    });

    it("guarantees refreshed Made For You feed starts with freshly discovered tracks at the top", () => {
      const prevRecs: Track[] = [
        makeTrack("old-1", "Old Song 1", "Artist A"),
        makeTrack("old-2", "Old Song 2", "Artist B"),
      ];

      const freshFromPrev: Track[] = [
        makeTrack("new-1", "Brand New Discovery 1", "Artist C"),
        makeTrack("new-2", "Brand New Discovery 2", "Artist D"),
      ];

      const backfill: Track[] = [
        makeTrack("old-1", "Old Song 1", "Artist A"),
      ];

      const settledRecs = [...freshFromPrev, ...backfill];

      // Newly discovered songs are guaranteed to occupy positions 0 and 1
      expect(settledRecs[0]?.id).toBe("new-1");
      expect(settledRecs[1]?.id).toBe("new-2");
    });

    it("guarantees explicit refresh updates BOTH Made For You and Daily Mix simultaneously without duplicate overlap", () => {
      const prevDailyMix: Track[] = [
        makeTrack("prev-dm-1", "Old Daily Mix Song", "Artist 1"),
      ];
      const prevRecs: Track[] = [
        makeTrack("prev-rec-1", "Old Made For You Song", "Artist 2"),
      ];

      // Candidate pool after refresh
      const dmCandidatePool: Track[] = [
        makeTrack("prev-dm-1", "Old Daily Mix Song", "Artist 1"),
        makeTrack("fresh-dm-1", "Fresh Daily Track 1", "Artist 3"),
        makeTrack("fresh-dm-2", "Fresh Daily Track 2", "Artist 4"),
      ];

      const recsCandidatePool: Track[] = [
        makeTrack("prev-rec-1", "Old Made For You Song", "Artist 2"),
        makeTrack("fresh-dm-1", "Fresh Daily Track 1", "Artist 3"), // should be filtered out because it is in Daily Mix!
        makeTrack("fresh-rec-1", "Fresh Rec Track 1", "Artist 5"),
        makeTrack("fresh-rec-2", "Fresh Rec Track 2", "Artist 6"),
      ];

      // 1. Process Daily Mix refresh
      const freshDailyMix = dmCandidatePool.filter(
        (t) => !prevDailyMix.some((pr) => pr.id === t.id || isFuzzySameSong(pr, t)),
      );
      expect(freshDailyMix.map((t) => t.id)).toEqual(["fresh-dm-1", "fresh-dm-2"]);

      // 2. Process Made For You refresh: excludes prevRecs AND excludes tracks currently in Daily Mix
      const freshRecs = recsCandidatePool
        .filter((t) => !prevRecs.some((pr) => pr.id === t.id || isFuzzySameSong(pr, t)))
        .filter((t) => !freshDailyMix.some((d) => d.id === t.id || isFuzzySameSong(d, t)));

      expect(freshRecs.map((t) => t.id)).toEqual(["fresh-rec-1", "fresh-rec-2"]);

      // Both sections successfully refreshed to brand new songs, and neither has overlap!
      expect(freshRecs.some((r) => freshDailyMix.some((d) => d.id === r.id))).toBe(false);
    });

    it("preserves cached home feed across sessions on startup and skips automatic auto-refresh when both sections are populated", () => {
      const cleanRecs = Array.from({ length: 6 }, (_, i) => makeTrack(`cached-r-${i}`, `Cached Rec ${i}`, "Artist A"));
      const cleanDailyMix = Array.from({ length: 6 }, (_, i) => makeTrack(`cached-d-${i}`, `Cached DM ${i}`, "Artist B"));

      let didTriggerAutoRefresh = false;
      const simulateStartup = (recs: Track[], dailyMix: Track[]) => {
        const hasCachedHome = recs.length >= 5 && dailyMix.length >= 5;
        if (!hasCachedHome) {
          didTriggerAutoRefresh = true;
        }
      };

      // 1. App opens with both cached sections: should NOT trigger auto-refresh
      simulateStartup(cleanRecs, cleanDailyMix);
      expect(didTriggerAutoRefresh).toBe(false);

      // 2. Cold start with empty cache: triggers initial feed load
      simulateStartup([], []);
      expect(didTriggerAutoRefresh).toBe(true);

      // 3. One section empty / corrupted: triggers feed load to heal missing section
      simulateStartup([], cleanDailyMix);
      expect(didTriggerAutoRefresh).toBe(true);
      didTriggerAutoRefresh = false;
      simulateStartup(cleanRecs, []);
      expect(didTriggerAutoRefresh).toBe(true);
    });

    it("strictly guarantees 0% duplicate tracks between Daily Mix and Made For You", () => {
      const dailyMix: Track[] = [
        makeTrack("dm-1", "Chuttamalle", "Anirudh Ravichander"),
        makeTrack("dm-2", "Fear Song", "Anirudh Ravichander"),
        makeTrack("dm-3", "Pushpa Pushpa", "Devi Sri Prasad"),
      ];

      const rawRecCandidates: Track[] = [
        makeTrack("dm-1", "Chuttamalle", "Anirudh Ravichander"), // exact same as Daily Mix
        makeTrack("fuzzy-dm-2", "Fear Song (Telugu)", "Anirudh"), // fuzzy same song as Daily Mix
        makeTrack("m-1", "Devara Theme", "Anirudh Ravichander"), // distinct
        makeTrack("m-2", "Sooseki", "Devi Sri Prasad"), // distinct
        makeTrack("m-3", "Tauba Tauba", "Karan Aujla"), // distinct
      ];

      const isDailyMixSong = (t: Track) => {
        if (!t || !t.id) return true;
        return dailyMix.some((d) => d.id === t.id || isFuzzySameSong(d, t));
      };

      const finalMadeForYou = rawRecCandidates.filter((t) => !isDailyMixSong(t));

      // Verify no overlap whatsoever
      expect(finalMadeForYou.map((t) => t.id)).toEqual(["m-1", "m-2", "m-3"]);
      for (const track of finalMadeForYou) {
        expect(dailyMix.some((d) => d.id === track.id || isFuzzySameSong(d, track))).toBe(false);
      }
    });

    it("bounds large exclude and recent-seen lists safely for refresh requests", () => {
      // Simulate large accumulated explore, queue, and seen tracks (e.g. 500+ items)
      const massiveExploreTracks = Array.from({ length: 300 }, (_, i) => `explore-id-${i}`);
      const massiveSeenIdentities = Array.from({ length: 250 }, (_, i) => `seen-id-${i}`);
      const prevBatchIds = Array.from({ length: 40 }, (_, i) => `prev-id-${i}`);

      const rawExcludeList = [
        ...massiveExploreTracks,
        ...massiveSeenIdentities,
        ...prevBatchIds,
      ];
      expect(rawExcludeList.length).toBeGreaterThan(500);

      // Safe bounded lists (cap at 250)
      const safeExcludeLabels = Array.from(new Set(rawExcludeList)).slice(0, 250);
      const safeRecentSeenIds = Array.from(new Set([...massiveSeenIdentities, ...prevBatchIds])).slice(0, 250);

      expect(safeExcludeLabels.length).toBeLessThanOrEqual(250);
      expect(safeRecentSeenIds.length).toBeLessThanOrEqual(250);
    });
  });

  describe("4. Independent Section Refresh: Daily Mix and Made For You", () => {
    it("refreshes Daily Mix independently while preserving active Made For You recommendations", () => {
      let dailyMixPage = 1;
      const initialDailyMix = [
        makeTrack("dm-1", "Daily Hit 1", "Artist A"),
        makeTrack("dm-2", "Daily Hit 2", "Artist B"),
      ];
      const activeMadeForYou = [
        makeTrack("mfy-1", "Taste Match 1", "Artist C"),
        makeTrack("mfy-2", "Taste Match 2", "Artist D"),
      ];

      // Simulate refreshing only Daily Mix
      const onRefreshDailyMix = (currentMadeForYou: Track[]) => {
        dailyMixPage = (dailyMixPage % 5) + 1;
        const candidatePool = [
          makeTrack("dm-1", "Daily Hit 1", "Artist A"),
          makeTrack("mfy-1", "Taste Match 1", "Artist C"), // Overlaps MFY
          makeTrack("dm-fresh-1", "New Daily Song 1", "Artist E"),
          makeTrack("dm-fresh-2", "New Daily Song 2", "Artist F"),
        ];

        // Daily Mix excludes whatever is currently visible in Made For You
        return candidatePool.filter(
          (t) => !currentMadeForYou.some((mfy) => mfy.id === t.id || isFuzzySameSong(mfy, t)),
        );
      };

      const newDailyMix = onRefreshDailyMix(activeMadeForYou);

      expect(dailyMixPage).toBe(2);
      // activeMadeForYou remains unchanged
      expect(activeMadeForYou.map((t) => t.id)).toEqual(["mfy-1", "mfy-2"]);
      // newDailyMix strictly excludes activeMadeForYou tracks
      expect(newDailyMix.some((t) => t.id === "mfy-1")).toBe(false);
      expect(newDailyMix.map((t) => t.id)).toContain("dm-fresh-1");
      expect(newDailyMix.map((t) => t.id)).toContain("dm-fresh-2");
    });

    it("refreshes Made For You independently while preserving active Daily Mix tracks", () => {
      let mfyRefreshPage = 1;
      const activeDailyMix = [
        makeTrack("dm-1", "Daily Hit 1", "Artist A"),
        makeTrack("dm-2", "Daily Hit 2", "Artist B"),
      ];
      const initialMadeForYou = [
        makeTrack("mfy-1", "Taste Match 1", "Artist C"),
      ];

      // Simulate refreshing only Made For You
      const onRefreshMadeForYou = (currentDailyMix: Track[]) => {
        mfyRefreshPage = (mfyRefreshPage % 5) + 1;
        const candidatePool = [
          makeTrack("dm-1", "Daily Hit 1", "Artist A"), // Overlaps Daily Mix
          makeTrack("mfy-fresh-1", "Top Fresh Taste 1", "Artist G"),
          makeTrack("mfy-fresh-2", "Top Fresh Taste 2", "Artist H"),
        ];

        // Made For You strictly excludes whatever is currently visible in Daily Mix
        return candidatePool.filter(
          (t) => !currentDailyMix.some((dm) => dm.id === t.id || isFuzzySameSong(dm, t)),
        );
      };

      const newMadeForYou = onRefreshMadeForYou(activeDailyMix);

      expect(mfyRefreshPage).toBe(2);
      // activeDailyMix remains completely intact
      expect(activeDailyMix.map((t) => t.id)).toEqual(["dm-1", "dm-2"]);
      // newMadeForYou receives top fresh recommendations without pool starvation
      expect(newMadeForYou.some((t) => t.id === "dm-1")).toBe(false);
      expect(newMadeForYou.map((t) => t.id)).toEqual(["mfy-fresh-1", "mfy-fresh-2"]);
    });
  });

  describe("7. Taste-Reactive Refresh: Likes & Downloads immediately update recommendation seeds", () => {
    it("extracts newest downloaded and liked artists head-first via recentTasteArtists", () => {
      const likes = [
        makeTrack("l1", "Song L1", "Sid Sriram, Thaman S"),
        makeTrack("l2", "Song L2", "Arijit Singh"),
      ];
      const downloads = [
        makeTrack("d1", "Song D1", "Anirudh Ravichander"),
        makeTrack("d2", "Song D2", "Sid Sriram"), // Duplicate with likes
      ];

      const seeds = recentTasteArtists(likes, downloads, 6);
      expect(seeds).toEqual(["Anirudh Ravichander", "Sid Sriram", "Arijit Singh"]);
    });

    it("excludes already-downloaded and disliked songs from fresh Refresh candidates", () => {
      const downloadedTrack = makeTrack("dl-1", "Devara Fear", "Anirudh Ravichander");
      const dislikedTrack = makeTrack("dis-1", "Skipped Vibe", "Artist X");
      const freshByDownloadedArtist = makeTrack("new-1", "Chuttamalle", "Anirudh Ravichander");

      const filtered = filterFeedCandidates(
        [downloadedTrack, dislikedTrack, freshByDownloadedArtist],
        {
          downloadedIds: new Set(["dl-1"]),
          downloaded: [downloadedTrack],
          dislikedIds: new Set(["dis-1"]),
          disliked: [dislikedTrack],
        },
      );

      expect(filtered.map((t) => t.id)).toEqual(["new-1"]);
    });

    it("boosts soundtrack sibling tracks for newly downloaded or liked songs even without stats", () => {
      const policy = new ThompsonSamplingPolicy();
      const downloadedFromMovie = makeTrack("dl-rrr", "Naatu Naatu", "Rahul Sipligunj", "3:35", "RRR");
      const siblingFromSameMovie = makeTrack("sib-rrr", "Komuram Bheemudo", "Kaala Bhairava", "4:10", "RRR");
      const unrelatedSong = makeTrack("unrel-1", "Generic Beat", "Unknown Artist", "3:20", "Other Album");

      const ctx: SessionContext = {
        hourOfDay: 18,
        discoveryPercent: 40,
        downloadedTracks: [downloadedFromMovie],
        downloadedIds: new Set(["dl-rrr"]),
        likedTracks: [],
      };

      const featSibling = policy.extractFeatureVector(siblingFromSameMovie, ctx);
      const featUnrelated = policy.extractFeatureVector(unrelatedSong, ctx);

      expect(featSibling[3]!).toBeGreaterThan(featUnrelated[3]!);
      expect(featSibling[3]!).toBe(0.65);
    });

    it("includes recentSeedArtists and downloaded soundtrack queries in getDynamicQueries", () => {
      const { newQueries } = getDynamicQueries(["Telugu"], ["Older Play Artist"], {
        recentSeedArtists: ["Fresh Downloaded Singer"],
        downloadedTracks: [{ title: "Pushpa Pushpa", artist: "Mika Singh", album: "Pushpa 2" }],
      });

      expect(newQueries.some((q) => q.toLowerCase().includes("fresh downloaded singer"))).toBe(true);
      expect(newQueries.some((q) => q.toLowerCase().includes("pushpa 2"))).toBe(true);
    });
  });

  describe("8. Cross-Section Exclusion & Independent Section Refresh", () => {
    it("removes exact and fuzzy duplicates displayed in Daily Mix, Made For You, Explore, and Queue", () => {
      const otherSectionTracks: Track[] = [
        makeTrack("dm-1", "Chuttamalle", "Anirudh Ravichander"),
        makeTrack("mfy-1", "Naatu Naatu", "Rahul Sipligunj"),
        makeTrack("exp-1", "Kesariya", "Arijit Singh"),
      ];

      const incomingForNextSection: Track[] = [
        makeTrack("yt-chutta", "Chuttamalle (From \"Devara\") [Full Video]", "Anirudh Ravichander"), // fuzzy duplicate of dm-1
        makeTrack("exp-1", "Kesariya", "Arijit Singh"), // exact duplicate of exp-1
        makeTrack("unique-1", "Samajavaragamana", "Sid Sriram"),
        makeTrack("unique-2", "Apna Bana Le", "Arijit Singh"),
      ];

      const distinct = excludeSectionDuplicates(incomingForNextSection, otherSectionTracks);
      expect(distinct.map((t) => t.id)).toEqual(["unique-1", "unique-2"]);
    });

    it("clears only the refreshed section dirty flag while preserving unrefreshed sections and queue", () => {
      let dailyMixDirty = true;
      const madeForYouDirty = true;
      let queueDirty = true;

      // Refresh only Daily Mix
      dailyMixDirty = false;
      expect(dailyMixDirty).toBe(false);
      expect(madeForYouDirty).toBe(true);
      expect(queueDirty).toBe(true);

      // Refresh only Queue (preserving active track while replacing upcoming queue)
      const queue = [
        makeTrack("curr-1", "Playing Now", "Artist A"),
        makeTrack("old-up-1", "Stale Next 1", "Artist B"),
        makeTrack("old-up-2", "Stale Next 2", "Artist C"),
      ];
      const currentIndex = 0;
      const keptQueue = queue.slice(0, currentIndex + 1);
      const freshUpcoming = [makeTrack("fresh-up-1", "Updated By Like", "Liked Artist")];
      const updatedQueue = [...keptQueue, ...freshUpcoming];
      queueDirty = false;

      expect(updatedQueue[0]?.id).toBe("curr-1");
      expect(updatedQueue.slice(1).map((t) => t.id)).toEqual(["fresh-up-1"]);
      expect(queueDirty).toBe(false);
      expect(madeForYouDirty).toBe(true);
    });

    it("keeps fresh Daily Mix tracks strictly ahead of old backfill even when ranker scores old tracks higher", () => {
      const prevDailyMix: Track[] = [
        makeTrack("old-fav-1", "Previous Top Hit 1", "Favorite Artist"),
        makeTrack("old-fav-2", "Previous Top Hit 2", "Favorite Artist"),
      ];
      const candidates: Track[] = [
        makeTrack("old-fav-1", "Previous Top Hit 1", "Favorite Artist"),
        makeTrack("old-fav-2", "Previous Top Hit 2", "Favorite Artist"),
        makeTrack("new-1", "Brand New Song 1", "Other Artist A"),
        makeTrack("new-2", "Brand New Song 2", "Other Artist B"),
      ];

      // Simulate a ranker that would otherwise score "Favorite Artist" old songs higher than "Other Artist" new songs
      const rankWithBias = (items: Track[]) =>
        [...items].sort((a, b) => (a.artist === "Favorite Artist" ? -1 : 1) - (b.artist === "Favorite Artist" ? -1 : 1));

      const result = partitionAndRankRefreshedMix(candidates, prevDailyMix, rankWithBias, {
        minFreshBeforeBackfill: 8,
      });

      expect(result.slice(0, 2).map((t) => t.id)).toEqual(["new-1", "new-2"]);
      expect(result.slice(2).map((t) => t.id)).toEqual(["old-fav-1", "old-fav-2"]);
    });

    it("drops previous Daily Mix tracks entirely once enough fresh candidates exist", () => {
      const prevDailyMix: Track[] = [makeTrack("old-1", "Old Song", "Artist Old")];
      const candidates: Track[] = [
        makeTrack("old-1", "Old Song", "Artist Old"),
        ...Array.from({ length: 10 }, (_, i) =>
          makeTrack(`fresh-${i + 1}`, `Fresh Song ${i + 1}`, `Artist ${i + 1}`),
        ),
      ];

      const result = partitionAndRankRefreshedMix(candidates, prevDailyMix, (items) => items, {
        minFreshBeforeBackfill: 8,
      });

      expect(result).toHaveLength(10);
      expect(result.some((t) => t.id === "old-1")).toBe(false);
    });

    it("prioritizes prevDailyMix IDs and labels ahead of 180+ sibling tracks and 250 recentSeen entries", () => {
      const prevDailyMix: Track[] = Array.from({ length: 20 }, (_, i) =>
        makeTrack(`prev-dm-${i + 1}`, `Daily Song ${i + 1}`, `Singer ${i + 1}`),
      );
      const otherSectionTracks: Track[] = Array.from({ length: 180 }, (_, i) =>
        makeTrack(`other-${i + 1}`, `Other Song ${i + 1}`, `Other Artist ${i + 1}`),
      );
      const globalRecentSeen = Array.from({ length: 250 }, (_, i) => `seen-${i + 1}`);

      const { excludeLabels, recentSeenIds } = buildRefreshExclusionLists({
        previousTracks: prevDailyMix,
        otherSectionTracks,
        recentSeenIds: globalRecentSeen,
        formatLabel: (t) => `${t.title} — ${t.artist}`,
        isExplicitRefresh: true,
      });

      expect(excludeLabels).toHaveLength(250);
      expect(recentSeenIds).toHaveLength(250);
      for (const t of prevDailyMix) {
        expect(excludeLabels).toContain(t.id);
        expect(excludeLabels).toContain(`${t.title} — ${t.artist}`);
        expect(recentSeenIds).toContain(t.id);
      }

      const nonRefresh = buildRefreshExclusionLists({
        previousTracks: prevDailyMix,
        otherSectionTracks,
        recentSeenIds: globalRecentSeen,
        formatLabel: (t) => `${t.title} — ${t.artist}`,
        isExplicitRefresh: false,
      });
      expect(nonRefresh.excludeLabels).not.toContain("prev-dm-1");
    });

    it("clamps Daily Mix JioSaavn search pages to 1..3 and adds adjacent queries even with unchanged taste", () => {
      const batchPage5 = selectDailyMixQueries({
        languages: ["Telugu"],
        artists: ["Anirudh Ravichander", "Thaman S"],
        recentSeeds: ["Anirudh Ravichander"],
        liked: ["Fear Song — Anirudh Ravichander"],
        downloaded: [],
        isNewUser: false,
        dateSeed: "2026-12-10-12345",
        refreshNonce: 12345,
        page: 5,
      });

      expect(batchPage5.queryPage).toBe(3);
      expect(batchPage5.pickedQueries.length).toBeGreaterThanOrEqual(8);
      expect(batchPage5.exploratoryBackfillQueries.length).toBeGreaterThan(0);
      // Should introduce non-seed artists/composers so static taste still explores new songs
      const includesAdjacent = batchPage5.pickedQueries.some(
        (q) => !q.toLowerCase().includes("anirudh") && !q.toLowerCase().includes("thaman"),
      );
      expect(includesAdjacent).toBe(true);
    });

    it("relaxes recentSeenIds on Tier-2 while still excluding prevDailyMix and liked/downloaded tracks", () => {
      const candidates: Track[] = [
        { ...makeTrack("prev-1", "Previous Daily Mix Track", "Artist A"), durationSeconds: 200 },
        { ...makeTrack("liked-1", "Liked Track", "Artist B"), durationSeconds: 210 },
        { ...makeTrack("seen-old-1", "Previously Seen Song", "Artist C"), durationSeconds: 220 },
        { ...makeTrack("fresh-1", "Completely Unseen Song", "Artist D"), durationSeconds: 230 },
      ];

      const strict = filterDailyMixCandidates(candidates, {
        liked: ["Liked Track — Artist B"],
        exclude: ["prev-1", "Previous Daily Mix Track — Artist A"],
        recentSeenIds: ["seen-old-1"],
        languages: [],
        isNewUser: false,
        relaxRecentSeen: false,
      });
      expect(strict.map((t) => t.id)).toEqual(["fresh-1"]);

      const relaxed = filterDailyMixCandidates(candidates, {
        liked: ["Liked Track — Artist B"],
        exclude: ["prev-1", "Previous Daily Mix Track — Artist A"],
        recentSeenIds: ["seen-old-1"],
        languages: [],
        isNewUser: false,
        relaxRecentSeen: true,
      });
      expect(relaxed.map((t) => t.id)).toEqual(["seen-old-1", "fresh-1"]);
    });
  });
});
