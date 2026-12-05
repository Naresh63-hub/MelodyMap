import { useCallback, useEffect, useRef, useState, type FormEvent, type MutableRefObject } from "react";
import type { NavTab } from "@/components/music/layout/Sidebar";
import type { SearchFilter } from "@/components/music/ui/SearchResults";
import { TOP_JIOSAAVN_ARTISTS } from "@/lib/artists-data";
import { filterAndOrderSearchTracks, isPodcastTrack, type Track } from "@/lib/library";
import { tagTrackSource } from "@/lib/rec-source";
import { saveRecentSearch } from "@/lib/search-history";
import { dedupeTracks } from "@/lib/track-dedup";

export interface UseSearchControllerOptions {
  runSearch: (args: {
    data: {
      query: string;
      limit?: number | undefined;
      type?: "songs" | "podcasts" | undefined;
      filter?: SearchFilter | undefined;
      continuation?: string | undefined;
      page?: number | undefined;
      offset?: number | undefined;
    };
  }) => Promise<{ tracks?: unknown[] | undefined; continuation?: string | undefined; error?: string | null | undefined }>;
  tab: NavTab;
  setTab: (tab: NavTab) => void;
  languages: string[];
  downloadedTracks: Track[];
  likedIdsRef: MutableRefObject<Set<string>>;
  likesRef: MutableRefObject<Track[]>;
  downloadedIdsRef: MutableRefObject<Set<string>>;
  isDeviceOffline: () => boolean;
  showToast: (msg: string, durationMs?: number) => void;
  setMessage: (msg: string | null) => void;
  openPodcastShow: (target: { id?: string | undefined; title?: string | undefined }) => void;
}

/** Manages search input, debounced autocomplete, pagination, offline download search, and artist drill-downs. */
export function useSearchController({
  runSearch,
  tab,
  setTab,
  languages,
  downloadedTracks,
  likedIdsRef,
  likesRef,
  downloadedIdsRef,
  isDeviceOffline,
  showToast,
  setMessage,
  openPodcastShow,
}: UseSearchControllerOptions) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Track[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchContinuation, setSearchContinuation] = useState<string | undefined>(undefined);
  const [loadingMoreSearch, setLoadingMoreSearch] = useState(false);
  const [searchFilter, setSearchFilter] = useState<SearchFilter>("all");

  const searchPageRef = useRef<number>(1);
  const activeSearchIdRef = useRef<number>(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const downloadedTracksRef = useRef(downloadedTracks);
  downloadedTracksRef.current = downloadedTracks;
  const isDeviceOfflineRef = useRef(isDeviceOffline);
  isDeviceOfflineRef.current = isDeviceOffline;
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const setMessageRef = useRef(setMessage);
  setMessageRef.current = setMessage;

  const clearSearch = useCallback((resetQuery = true) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    activeSearchIdRef.current++;
    if (resetQuery) setQuery("");
    setResults([]);
    setSearching(false);
    setSearchContinuation(undefined);
  }, []);

  const searchFor = useCallback(
    async (
      term: string,
      searchType?: "songs" | "podcasts",
      filter?: SearchFilter,
      targetLimit?: number,
    ) => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      const q = term.trim();
      if (!q) {
        activeSearchIdRef.current++;
        setSearching(false);
        setResults([]);
        setSearchContinuation(undefined);
        return;
      }

      const t = searchType ?? "songs";
      const f = filter ?? searchFilter;
      const queryLower = q.toLowerCase();
      const isArtistSearch = Boolean(
        targetLimit === 60 ||
          TOP_JIOSAAVN_ARTISTS.some(
            (a) => a.name.toLowerCase() === queryLower || queryLower.includes(a.name.toLowerCase()),
          ),
      );

      setTab("search");
      searchPageRef.current = 1;
      setQuery((prev) => (prev.trim() === term.trim() ? prev : term));

      // Offline-friendly local search over downloaded songs so Search never fails offline
      if (isDeviceOfflineRef.current()) {
        activeSearchIdRef.current++;
        setSearching(false);
        setSearchContinuation(undefined);
        const matchingDownloads = downloadedTracksRef.current.filter(
          (track) =>
            track.title.toLowerCase().includes(queryLower) ||
            track.artist.toLowerCase().includes(queryLower) ||
            (track.album || "").toLowerCase().includes(queryLower),
        );
        setResults(matchingDownloads);
        showToastRef.current(
          matchingDownloads.length > 0
            ? `Offline search: found ${matchingDownloads.length} downloaded song${matchingDownloads.length === 1 ? "" : "s"}`
            : "You're offline. No matching downloaded songs found.",
          3500,
        );
        return;
      }

      setSearching(true);
      setSearchContinuation(undefined);
      setMessageRef.current(null);

      const requestId = ++activeSearchIdRef.current;
      const reqLimit = targetLimit ?? (isArtistSearch ? 60 : 50);

      try {
        const res = await runSearch({
          data: {
            query: q,
            limit: reqLimit,
            type: t,
            filter: f,
            page: 1,
            offset: 0,
          },
        });

        if (requestId !== activeSearchIdRef.current) return;

        if (res.error) setMessageRef.current(res.error);
        if (res.tracks) {
          const raw = res.tracks as Track[];
          const filtered = filterAndOrderSearchTracks(raw, {
            type: t,
            query: q,
            languages,
            isArtistSearch,
          });
          tagTrackSource(filtered, t === "podcasts" ? "podcasts" : "search");
          setResults(
            dedupeTracks(filtered, {
              likedIds: likedIdsRef.current,
              likedTracks: likesRef.current,
              downloadedIds: downloadedIdsRef.current,
            }),
          );
          setSearchContinuation(res.continuation);
          if (q.length >= 2) {
            saveRecentSearch(q);
          }
        }
      } catch {
        if (requestId !== activeSearchIdRef.current) return;
        setMessageRef.current("Search failed. Please try again.");
      } finally {
        if (requestId === activeSearchIdRef.current) {
          setSearching(false);
        }
      }
    },
    [runSearch, searchFilter, languages, setTab, likedIdsRef, likesRef, downloadedIdsRef],
  );

  // Automatic debounced search as user types (~450ms debounce)
  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    const trimmed = query.trim();
    if (!trimmed) {
      activeSearchIdRef.current++;
      setSearching(false);
      setResults([]);
      setSearchContinuation(undefined);
      return;
    }

    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void searchFor(trimmed, "songs", searchFilter);
    }, 450);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [query, searchFilter, searchFor]);

  const loadMoreResults = useCallback(async () => {
    if (loadingMoreSearch || !query.trim() || isDeviceOfflineRef.current()) return;
    setLoadingMoreSearch(true);
    const nextPage = searchContinuation
      ? Number(searchContinuation) || searchPageRef.current + 1
      : searchPageRef.current + 1;
    const queryLower = query.toLowerCase();
    const isArtistSearch = Boolean(
      TOP_JIOSAAVN_ARTISTS.some(
        (a) => a.name.toLowerCase() === queryLower || queryLower.includes(a.name.toLowerCase()),
      ),
    );
    try {
      const res = await runSearch({
        data: {
          query: query.trim(),
          filter: searchFilter,
          continuation: searchContinuation,
          page: nextPage,
          limit: 60,
          offset: results.length,
        },
      });
      if (res.tracks && res.tracks.length > 0) {
        searchPageRef.current = nextPage;
        const raw = res.tracks as Track[];
        const incoming = filterAndOrderSearchTracks(raw, {
          type: tab === "podcasts" ? "podcasts" : "songs",
          query: query.trim(),
          languages,
          isArtistSearch,
        });
        tagTrackSource(incoming, tab === "podcasts" ? "podcasts" : "search");
        setResults((prev) =>
          dedupeTracks([...prev, ...incoming], {
            likedIds: likedIdsRef.current,
            likedTracks: likesRef.current,
            downloadedIds: downloadedIdsRef.current,
          }),
        );
      }
      setSearchContinuation(res.continuation);
    } catch {
      setMessageRef.current("Could not load more results");
      setTimeout(() => setMessageRef.current(null), 3000);
    } finally {
      setLoadingMoreSearch(false);
    }
  }, [
    searchContinuation,
    loadingMoreSearch,
    query,
    searchFilter,
    runSearch,
    results.length,
    languages,
    tab,
    likedIdsRef,
    likesRef,
    downloadedIdsRef,
  ]);

  const openArtist = useCallback(
    (artist: string, track?: Track) => {
      if (track && isPodcastTrack(track)) {
        openPodcastShow({ id: track.podcastId, title: track.album || track.artist || artist });
        return;
      }
      if (tab === "podcasts") {
        openPodcastShow({ title: artist });
        return;
      }
      setQuery(artist);
      saveRecentSearch(artist);
      void searchFor(artist, "songs", "all", 60);
    },
    [openPodcastShow, searchFor, tab],
  );

  const onSearch = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const trimmed = query.trim();
      if (!trimmed) return;
      saveRecentSearch(trimmed);
      void searchFor(trimmed, "songs", searchFilter);
    },
    [query, searchFilter, searchFor],
  );

  return {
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
  };
}
