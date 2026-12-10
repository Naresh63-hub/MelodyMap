import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDirectDownloadCandidates,
  buildProxyDownloadUrl,
  fetchFullAudioBlob,
  parseContentRange,
} from "./download-audio";

describe("download-audio", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("upgrades JioSaavn _96/_160/_48 preview URLs to _320.mp4 first with _160.mp4 fallback", () => {
    expect(
      buildDirectDownloadCandidates({
        id: "saavn:rjkrTnma",
        previewUrl: "https://aac.saavncdn.com/871/track_96.mp4",
      }),
    ).toEqual([
      "https://aac.saavncdn.com/871/track_320.mp4",
      "https://aac.saavncdn.com/871/track_160.mp4",
    ]);

    expect(
      buildDirectDownloadCandidates({
        id: "saavn:abc",
        previewUrl: "https://aac.saavncdn.com/111/track_48.mp4",
      }),
    ).toEqual([
      "https://aac.saavncdn.com/111/track_320.mp4",
      "https://aac.saavncdn.com/111/track_160.mp4",
    ]);
  });

  it("blocks direct preview downloads for non-full-length IDs (Deezer / plain YouTube)", () => {
    expect(
      buildDirectDownloadCandidates({
        id: "deezer:12345",
        previewUrl: "https://cdns-preview-d.dzcdn.net/stream/sample.mp3",
      }),
    ).toEqual([]);
    expect(
      buildDirectDownloadCandidates({
        id: "dQw4w9WgXcQ",
        previewUrl: "https://cdns-preview-d.dzcdn.net/stream/sample.mp3",
      }),
    ).toEqual([]);
  });

  it("builds proxy download URL locked to quality=high with title and artist", () => {
    const url = buildProxyDownloadUrl({
      id: "saavn:rjkrTnma",
      title: "Kesariya",
      artist: "Arijit Singh",
    });
    expect(url).toBe(
      "/api/stream/saavn%3ArjkrTnma?quality=high&title=Kesariya&artist=Arijit+Singh",
    );
  });

  it("parses Content-Range headers and rejects incomplete/wildcard ranges", () => {
    expect(parseContentRange("bytes 0-12582911/15000000")).toEqual({
      start: 0,
      end: 12582911,
      total: 15000000,
    });
    expect(parseContentRange("bytes 0-100/*")).toBeNull();
    expect(parseContentRange("invalid")).toBeNull();
  });

  it("cascades from 404 _320.mp4 to _160.mp4 cleanly", async () => {
    const audioBytes = new Uint8Array(64 * 1024).fill(7);
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        new Response(audioBytes, {
          status: 200,
          headers: { "content-type": "audio/mp4", "content-length": String(audioBytes.length) },
        }),
      );

    const result = await fetchFullAudioBlob({
      id: "saavn:rjkrTnma",
      title: "Kesariya",
      artist: "Arijit Singh",
      previewUrl: "https://aac.saavncdn.com/871/track_96.mp4",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://aac.saavncdn.com/871/track_320.mp4");
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://aac.saavncdn.com/871/track_160.mp4");
    expect(result.resolvedUrl).toBe("https://aac.saavncdn.com/871/track_160.mp4");
    expect(result.blob.size).toBe(audioBytes.length);
  });

  it("reassembles multi-chunk 206 Partial Content responses when tracks exceed chunk limit", async () => {
    const chunk1 = new Uint8Array(40 * 1024).fill(1);
    const chunk2 = new Uint8Array(30 * 1024).fill(2);
    const total = chunk1.length + chunk2.length;

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(chunk1, {
          status: 206,
          headers: {
            "content-type": "audio/mp4",
            "content-range": `bytes 0-${chunk1.length - 1}/${total}`,
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(chunk2, {
          status: 206,
          headers: {
            "content-type": "audio/mp4",
            "content-range": `bytes ${chunk1.length}-${total - 1}/${total}`,
          },
        }),
      );

    const result = await fetchFullAudioBlob({
      id: "dQw4w9WgXcQ",
      title: "Long Track",
      artist: "Artist",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      headers: { Range: `bytes=${chunk1.length}-` },
    });
    expect(result.blob.size).toBe(total);
  });

  it("ignores HTML error responses and truncated <50KB responses before falling back", async () => {
    const validBytes = new Uint8Array(60 * 1024).fill(9);
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("<html>error</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array(1024), {
          status: 200,
          headers: { "content-type": "audio/mp4" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(validBytes, {
          status: 200,
          headers: { "content-type": "audio/mp4" },
        }),
      );

    const result = await fetchFullAudioBlob({
      id: "saavn:xyz",
      title: "Track",
      artist: "Singer",
      previewUrl: "https://aac.saavncdn.com/1/xyz_96.mp4",
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.resolvedUrl).toContain("/api/stream/saavn%3Axyz?quality=high");
    expect(result.blob.size).toBe(validBytes.length);
  });
});
