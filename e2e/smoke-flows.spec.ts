import { test, expect, type Page } from "@playwright/test";

/**
 * Generates a valid 2-second silent mono PCM WAV buffer so headless Chromium's
 * `<audio>` element reaches READYSTATE and supports genuine Play/Pause/Resume
 * without relying on external streaming CDNs.
 */
function createSilentWavBuffer(durationSeconds = 2, sampleRate = 8000): Buffer {
  const numSamples = sampleRate * durationSeconds;
  const dataSize = numSamples * 2; // 16-bit mono
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

const SILENT_WAV = createSilentWavBuffer(3);

async function installAudioStub(page: Page) {
  await page.route(
    (url) =>
      url.pathname.startsWith("/api/stream/") ||
      url.hostname.includes("saavncdn.com") ||
      url.hostname.includes("cdn.example.com"),
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "audio/wav",
        headers: {
          "Accept-Ranges": "bytes",
          "Content-Length": String(SILENT_WAV.length),
        },
        body: SILENT_WAV,
      });
    },
  );
}

test.describe("MelodyMap Core User Smoke Flows", () => {
  test.beforeEach(async ({ page }) => {
    await installAudioStub(page);

    await page.addInitScript(() => {
      localStorage.setItem("melodymap.guest_mode", "true");
      localStorage.setItem("melodymap.onboarded.v1", "true");
      localStorage.setItem(
        "melodymap.settings.v1",
        JSON.stringify({
          languages: ["Telugu", "Hindi"],
          primaryLanguage: "Telugu",
        }),
      );

      const dailySeed = [
        {
          id: "saavn:seed_daily_1",
          title: "Morning Raga",
          artist: "Anirudh Ravichander",
          album: "Melody Singles",
          duration: "3:42",
          previewUrl: "https://cdn.example.com/morning_raga.mp3",
          source: "saavn",
        },
        {
          id: "saavn:seed_daily_2",
          title: "Evening Breeze",
          artist: "Sid Sriram",
          album: "Acoustic Waves",
          duration: "4:05",
          previewUrl: "https://cdn.example.com/evening_breeze.mp3",
          source: "saavn",
        },
      ];

      localStorage.setItem(
        "melodymap.home_cache.v2",
        JSON.stringify({
          dailyMixTracks: dailySeed,
          freshVoicesTracks: [],
          recs: dailySeed,
          trendingList: dailySeed,
          oldSongsList: [],
          mixTracks: { discover: [], newrelease: [], explore: [] },
          timestamp: Date.now(),
        }),
      );

      localStorage.setItem(
        "melodymap.playback.v1",
        JSON.stringify({
          queue: dailySeed,
          index: 0,
          position: 0,
          isPlaying: false,
        }),
      );
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#melodymap-core-audio")).toBeAttached({ timeout: 15000 });
  });

  test("1. Play, Pause, and Resume toggles active playback state cleanly", async ({ page }) => {
    await expect(page.getByText("Morning Raga").first()).toBeVisible({ timeout: 10000 });

    const playBtn = page.locator('button[aria-label="Play"]').first();
    await expect(playBtn).toBeVisible({ timeout: 10000 });
    await playBtn.click();

    const pauseBtn = page.locator('button[aria-label="Pause"]').first();
    await expect(pauseBtn).toBeVisible({ timeout: 10000 });

    await pauseBtn.click();
    await expect(page.locator('button[aria-label="Play"]').first()).toBeVisible({ timeout: 10000 });

    await page.locator('button[aria-label="Play"]').first().click();
    await expect(page.locator('button[aria-label="Pause"]').first()).toBeVisible({ timeout: 10000 });
  });

  test("2. Daily Mix renders on Home and refreshes cleanly via Refresh Daily Mix", async ({ page }) => {
    await expect(page.getByRole("heading", { name: "Daily Mix" })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText("Morning Raga").first()).toBeVisible({ timeout: 10000 });

    const refreshBtn = page.getByRole("button", { name: "Refresh Daily Mix" });
    await expect(refreshBtn).toBeVisible({ timeout: 8000 });
    await refreshBtn.click();

    // Refresh should complete cleanly without throwing an ErrorBoundary crash
    await expect(refreshBtn).toBeEnabled({ timeout: 25000 });
    await expect(page.getByRole("heading", { name: "Daily Mix" })).toBeVisible({ timeout: 8000 });
  });

  test("3. Search flow opens Search tab, queries tracks, and starts playback", async ({ page }) => {
    const searchNavBtn = page.getByRole("button", { name: /^Search/i }).first();
    await searchNavBtn.click();

    const searchInput = page.locator("#main-search-input");
    await expect(searchInput).toBeVisible({ timeout: 10000 });

    await searchInput.fill("Kesariya");
    await searchInput.press("Enter");

    // Wait for either results list or offline/empty completion without errors
    const searchHeadingOrResult = page
      .locator("button:has(p.font-semibold)")
      .first();
    await expect(searchHeadingOrResult).toBeVisible({ timeout: 25000 });

    const pickedTitle = (await searchHeadingOrResult.locator("p.font-semibold").first().textContent())?.trim();
    await searchHeadingOrResult.click();

    if (pickedTitle) {
      await expect(page.getByText(pickedTitle).first()).toBeVisible({ timeout: 10000 });
    }
    const audioSrc = await page.locator("#melodymap-core-audio").getAttribute("src");
    expect(audioSrc).toBeTruthy();
  });

  test("4. Navigates between Explore and Downloads tabs without runtime errors", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.getByRole("button", { name: /^Explore/i }).first().click();
    await expect(page.getByRole("heading", { name: "Explore & Discover" })).toBeVisible({ timeout: 10000 });

    await page.getByRole("button", { name: /^Downloads/i }).first().click();
    await expect(page.locator("#melodymap-core-audio")).toBeAttached({ timeout: 10000 });

    expect(pageErrors).toEqual([]);
  });
});
