/**
 * Unified track validation, keyword bans, and duration parsing.
 * Shared across server and client to eliminate filter duplication.
 */

import { isChannelOrLabelName } from "./track-metadata";

export const NON_MUSIC_KEYWORDS = [
  "podcast",
  "podcasts",
  "episode",
  "ep.",
  "ep ",
  "#ep",
  "interview",
  "reaction",
// Only playlist- and compilation-style titles are matched strictly; otherwise the regex guards the qualified-name and era-set patterns tested by isOriginalSong tests.
  "review",
  "vlog",
  "talk show",
  "talkshow",
  "audiobook",
  "documentary",
  "news",
  "discussion",
  "debate",
  "speech",
  "lecture",
  "commentary",
  "chapter",
  "session",
  "full movie",
  "trailer",
  "teaser",
  "making of",
  "standup",
  "comedy show",
  "livestream",
  "live stream",
  "raj shamani",
  "ranveer allahbadia",
  "beerbiceps",
  "prakhar",
  "samay raina",
  "huberman",
  "rogan",
  "lex fridman",
  "remix",
  "remixes",
  "cover",
  "covers",
  "mix",
  "mashup",
  "mashups",
  "version",
  "instrumental",
  "karaoke",
  "acoustic",
  "unplugged",
  "tribute",
  "recreation",
  "recreation",
  "dj mix",
  "dj remix",
  "club mix",
  "extended mix",
  "radio edit",
  "medley",
  "bootleg",
  "flip",
  "rework",
  "reimagined",
  "live performance",
  "live version",
] as const;

export const COMPILATION_KEYWORDS = [
  "jukebox",
  "audio playlist",
  "compilation",
  "all songs",
  "full album",
  "best of",
  "top 100",
  "non stop",
  "nonstop",
  "mashup mix",
  "hits collection",
  "audio songs jukebox",
] as const;

export const JUNK_MEDIA_KEYWORDS = [
  "trailer",
  "teaser",
  "gameplay",
  "reaction",
  "review",
  "vlog",
  "shorts",
  "tiktok",
  "unboxing",
  "prank",
  "making of",
  "behind the scenes",
  "tutorial",
  "comedy scene",
  "funny clips",
  "status video",
  "whatsapp status",
] as const;

export const PODCAST_POSITIVE_KEYWORDS = [
  "podcast",
  "podcasts",
  "episode",
  "ep.",
  "ep ",
  "#ep",
  "interview",
  "talk show",
  "talkshow",
  "audiobook",
  "huberman",
  "rogan",
  "lex fridman",
  "beerbiceps",
  "raj shamani",
  "ranveer allahbadia",
  "prakhar",
  "samay raina",
  "audio show",
  "storytelling",
  "stories",
  "lecture",
  "documentary",
  "masterclass",
  "deep dive",
] as const;

/**
 * Unified duration string parser (e.g. "3:45", "1:02:15", "45", or 225) -> seconds.
 * Automatically normalizes millisecond values (>= 10,000) to seconds.
 */
export function parseDurationSeconds(dur: string | number | undefined | null): number {
  if (dur == null) return 0;
  if (typeof dur === "number") {
    if (!Number.isFinite(dur) || dur <= 0) return 0;
    if (dur >= 10000) return Math.floor(dur / 1000);
    return Math.floor(dur);
  }
  const str = String(dur).trim();
  if (!str) return 0;
  if (str.includes(":")) {
    const parts = str.split(":").map((p) => Number(p.trim()));
    if (parts.some((n) => Number.isNaN(n))) return 0;
    return parts.reduce((acc, n) => acc * 60 + n, 0);
  }
  const parsed = Number(str);
  if (Number.isFinite(parsed) && parsed > 0) {
    if (parsed >= 10000) return Math.floor(parsed / 1000);
    return Math.floor(parsed);
  }
  return 0;
}

/**
 * Regex for non-original music keywords: remixes, covers, mixes, mashups, lofi, etc.
 * Uses word boundaries so legitimate titles like "Matrix", "Six", "Reminisce" are untouched.
 */
export const NON_ORIGINAL_TRACK_REGEX =
  /\b(remix|remixes|remixed|cover|covers|mix|mixes|mixed|mashup|mashups|instrumental|instrumentals|karaoke|acoustic|unplugged|tribute|recreation|recreated|lofi|lo-fi|lo fi|flip|bootleg|rework|reimagined|medley|slowed|reverb|bass boosted|sped up|speed up|club mix|dj mix|dance mix|chill mix|party mix|retro mix|extended mix|radio edit|female version|male version|sad version|duet version|reprise|jhankar|dholki|ringtone|dialogue promo|dialogue|trailer|teaser|bgm|theme music|8d audio|3d audio|trap mix|chipmunk|nightcore|ai version|ai cover|guitar cover|piano cover|flute cover|violin cover|drum cover|dance cover|fan made|fans made)\b/i;

export const NON_ORIGINAL_ARTIST_REGEX =
  /\b(cover|covers|instrumental|instrumentals|karaoke|tribute|lofi|lo-fi|slowed|reverb|orchestra|jhankar|dj\s+(?:mix|remixe?s?|mashup|live|set|club)|remix|acoustic)\b/i;

/**
 * Strict filters for cheap local compilations, generic repackaged CDs, and festival holiday tracks.
 * Enforces pure Spotify-quality catalog integrity (original soundtracks & official singles only).
 */
export const LOCAL_COMPILATION_REGEX =
  /\b(classics\s+of|classic\s+telugu|classic\s+hindi|classic\s+tamil|ultimate\s+blockbuster|ultimate\s+hits|blockbuster\s+hits|blockbuster\s+tollywood|tollywood\s+ugadi|holi\s+special|bhaje\s+bhaje|rose\s+day|valentine\s+hits|valentines?\s+day|kuchi\s+kuchi|top\s+90s|top\s+80s|top\s+70s|best\s+of\s+tollywood|best\s+of\s+bollywood|all\s+time\s+hits|evergreen\s+hits|non\s*stop\s*hits|jani\s+master|hits\s+collection|songs\s+jukebox|audio\s+playlist|full\s+album\s+jukebox|festival\s*special|diwali\s*special|dasara\s*special|sankranti\s*special|ugadi\s*special|bonalu\s*songs|bathukamma\s*songs|jathara\s*songs)\b/i;

/**
 * Rejects devotional, temple, religious chants, hymns, pooja, bhajans, keerthanas, and village paatalu.
 */
export const DEVOTIONAL_REGEX =
  /\b(devotional|bhajan|bhajans|keerthana|keerthanas|keerthanalu|stotram|stotrams|sloka|slokas|chalisa|aarti|pooja|puja|mantra|mantras|paatalu|suprabhatam|devatha|swamy|ayyappa|shiva|shivaratri|shivarathri|shivuni|shivaiah|shambho|mahadev|rudra|govinda|venkateswara|venkataramana|srinivasa|balaji|tirumala|tirupati|hanuman|ganesh|ganapathi|ganesha|vinayaka|sai\s*baba|shiridi|krishna|rama|namam|satsang|bhakthi|bhakti|annamayya|akkadevathala|keerthanam|dhyanam|harikatha|yellamma|renuka|bonalu|bathukamma|sammakka|saralamma|peddamma|maisamma|poleramma|gangamma|ankalamma|jathara|kanaka\s*durga|durga\s*devi)\b/i;

/**
 * Rejects speeches, discourses, web series, dialogues, scenes, and promos.
 */
export const SPOKEN_AND_PROMO_REGEX =
  /\b(speech|speeches|pravachanam|pravachan|discourse|web\s*series|kadapa|short\s*film|promo|first\s*look|motion\s*poster|glimpse|press\s*meet|audio\s*launch|dialogue\s*promo|dialogue|interview|scene|scenes|secrets\s+of|making\s+of|talk\s*show)\b/i;

/**
 * Titles that name a COLLECTION rather than a song — mood/era/star playlists
 * packaged as if they were tracks ("Prabhas Romantic Mood", "Romantic 90's",
 * "Love Songs Jukebox"). These uploads are setlists, not individual songs, and
 * must never reach the play queue or the feed.
 *
 * Every branch pairs a qualifier with a collection word, so ordinary titles
 * such as "Mood", "Romantic", "Melody" or "90's Love" stay allowed.
 */export const PLAYLIST_COLLECTION_REGEX =
  /\b(romantic|love|melody|sad|breakup|rainy|monsoon|night|mass|retro|evergreen|party|workout|friendship|feel\s+good)\s+(mood|playlist|collection|melodies|hits|special)\b|\b(romantic|love|sad|melody|retro|evergreen|mass|breakup|rainy|monsoon|workout|friendship)\s+songs\b|\b(romantic|love|melody|melodies|sad|evergreen|retro|classic|best)\s+(90['']?s|80['']?s|70['']?s|2000s)\b|\b(90['']?s|80['']?s|70['']?s|2000s)\b([^|]{0,24})?\b(songs|hits|melodies|special|playlist|collection)\b|\b(songs|hits|melodies)\b([^|]{0,24})?\b(90['']?s|80['']?s|70['']?s|2000s)\b|\bbest\s+of\s+\S+\s+\S+|(?:^|[^a-z])top\s+\d{1,3}\b|\ball\s+time\s+(?:hits|classics|greatest|favourites|favorites)\b|\bplaylist\b|\b(songs?|audio|hits?|superhits?|melodies)\s+jukebox\b|\bjukebox\s+(songs?|audio|hits?|melodies|playlist)\b|\bnon[\s-]?stop\s+(songs?|hits|mix|playlist|melodies)\b/i;
// Strictly playlist- and compilation-style titles only; the regex above guards the
// qualified-name and era-set patterns tested by isOriginalSong tests.
// Regex used by isOriginalSong and isCandidateAcceptable filters in index.tsx.

// Strictly playlist- and compilation-style titles only; the regex above guards the
// qualified-name and era-set patterns tested by isOriginalSong tests.
// Regex used by isOriginalSong and isCandidateAcceptable filters in index.tsx.

/**
 * Strict validator to guarantee a track is an original song.
 * Rejects remixes, covers, mixes, mashups, instrumentals, acoustic cuts, lofi,
 * cheap local compilations, playlist/collection uploads, devotional hymns, and
 * spoken-word promos.
 */
export function isOriginalSong(track: {
  title?: string | undefined;
  artist?: string | undefined;
  album?: string | undefined;
  subtitle?: string | undefined;
} | null | undefined): boolean {
  if (!track || !track.title) return false;
  const title = track.title;
  const artist = track.artist || "";
  const album = track.album || "";
  const subtitle = track.subtitle || "";

  // 1. Remixes, covers, mixes, mashups, karaoke, lofi, or raw handles (@creator)
  if (NON_ORIGINAL_TRACK_REGEX.test(title)) return false;
  if (album && NON_ORIGINAL_TRACK_REGEX.test(album)) return false;
  if (subtitle && NON_ORIGINAL_TRACK_REGEX.test(subtitle)) return false;
  if (artist && (artist.trim().startsWith("@") || NON_ORIGINAL_TRACK_REGEX.test(artist) || NON_ORIGINAL_ARTIST_REGEX.test(artist))) return false;

  // 2. Reject cheap local compilations & holiday festival CDs
  if (LOCAL_COMPILATION_REGEX.test(title)) return false;
  if (album && LOCAL_COMPILATION_REGEX.test(album)) return false;
  if (subtitle && LOCAL_COMPILATION_REGEX.test(subtitle)) return false;

  // 2b. Reject playlist/compilation uploads (mood, era and "best of" sets)
  if (PLAYLIST_COLLECTION_REGEX.test(title)) return false;
  if (album && PLAYLIST_COLLECTION_REGEX.test(album)) return false;
  if (subtitle && PLAYLIST_COLLECTION_REGEX.test(subtitle)) return false;

  // 3. Reject devotional / religious temple chants & hymns
  if (DEVOTIONAL_REGEX.test(title)) return false;
  if (album && DEVOTIONAL_REGEX.test(album)) return false;
  if (subtitle && DEVOTIONAL_REGEX.test(subtitle)) return false;
  if (artist && DEVOTIONAL_REGEX.test(artist)) return false;

  // 4. Reject speeches, web series, dialogues, promo snippets
  if (SPOKEN_AND_PROMO_REGEX.test(title)) return false;
  if (album && SPOKEN_AND_PROMO_REGEX.test(album)) return false;
  if (subtitle && SPOKEN_AND_PROMO_REGEX.test(subtitle)) return false;

  return true;
}

const SEARCH_JUKEBOX_TITLE_REGEX =
  /\b(jukebox|audio\s+playlist|full\s+album|non[\s-]?stop\s+(?:songs?|hits?|mix|melodies)|hits\s+collection|songs\s+collection)\b/i;

/**
 * Permissive music validator for explicit user search results.
 * Preserves legitimate songs that contain religious/film character terms
 * ("Oh Sita Hey Rama", "Shiva Shiva Shankara", "Deva Shree Ganesha", "Hanuman Chalisa",
 * artists like "Sri Krishna" / "Krishna Kanth"), DJ artists ("DJ Snake", "DJ Khaled"),
 * songs indexed under compilation albums, and official variants ("Unplugged", "Female Version").
 * Still filters out spoken-word promos, handles, junk media, and multi-song jukeboxes.
 */
export function isSearchTrackAcceptable(track: {
  title?: string | undefined;
  artist?: string | undefined;
  album?: string | undefined;
  subtitle?: string | undefined;
  duration?: string | number | undefined;
  durationSeconds?: number | undefined;
} | null | undefined): boolean {
  if (!track || !track.title) return false;
  const title = track.title.trim();
  if (!title) return false;

  const artist = (track.artist || "").trim();
  if (artist.startsWith("@")) return false;

  const titleLower = title.toLowerCase();
  if (JUNK_MEDIA_KEYWORDS.some((kw) => titleLower.includes(kw))) return false;
  if (SPOKEN_AND_PROMO_REGEX.test(title)) return false;
  if (SEARCH_JUKEBOX_TITLE_REGEX.test(title)) return false;

  const durInput = track.durationSeconds ?? track.duration;
  const secs = parseDurationSeconds(durInput);
  if (secs > 900) return false;

  return true;
}

/**
 * Strict validator to guarantee a track is a single, pure musical song.
 * Hard rule: only tracks <= 600s (10 min) are playable recommendations.
 * Unknown/invalid durations are rejected (parseDurationSeconds returns 0).
 */
export const MAX_TRACK_DURATION_SECONDS = 600;

export function isMusicTrack(
  track: { title?: string | undefined; artist?: string | undefined; album?: string | undefined; duration?: string | number | undefined; durationSeconds?: number | undefined } | null | undefined,
  allowLong?: boolean | unknown,
  allowUnknownDuration?: boolean | unknown,
): boolean {
  if (!track || !track.title) return false;
  const isAllowLong = typeof allowLong === "boolean" ? allowLong : false;
  const isAllowUnknown = typeof allowUnknownDuration === "boolean" ? allowUnknownDuration : false;

  if (!isOriginalSong(track)) return false;

  const title = track.title.toLowerCase();
  const artist = (track.artist || "").toLowerCase();

  if (NON_MUSIC_KEYWORDS.some((kw) => title.includes(kw) || artist.includes(kw))) return false;
  if (JUNK_MEDIA_KEYWORDS.some((kw) => title.includes(kw) || artist.includes(kw))) return false;
  if (!isAllowLong && COMPILATION_KEYWORDS.some((kw) => title.includes(kw))) return false;

  const durInput = track.durationSeconds ?? track.duration;
  const secs = parseDurationSeconds(durInput);
  const maxCap = isAllowLong ? 7200 : MAX_TRACK_DURATION_SECONDS;
  // Unknown duration (secs === 0): allow for library hydration if requested, otherwise exclude from fresh search
  if (secs <= 0) return isAllowUnknown;
  if (secs < 30 || secs > maxCap) return false;

  return true;
}

/**
 * Common music song and jukebox indicators that disqualify a track from being a podcast.
 */
const MUSIC_DISQUALIFIERS = [
  "song",
  "songs",
  "jukebox",
  "audio song",
  "video song",
  "romantic songs",
  "love vibes",
  "hit songs",
  "melody songs",
  "all songs",
  "music video",
  "soundtrack",
  "ost",
];

/**
 * Strict validator to guarantee a track is a genuine podcast episode.
 * Explicitly rejects music tracks, music compilations, and record label channels.
 */
export function isPodcastTrack(
  track: { id?: string | undefined; source?: string | undefined; title?: string | undefined; artist?: string | undefined; duration?: string | number | undefined } | null | undefined,
  _ignored?: unknown,
): boolean {
  if (!track || !track.title) return false;
  if (track.source === "podcast" || track.id?.startsWith("podcast:")) return true;
  const title = track.title.toLowerCase();
  const artist = (track.artist || "").toLowerCase();

  // Reject junk media tags
  if (JUNK_MEDIA_KEYWORDS.some((kw) => title.includes(kw) || artist.includes(kw))) return false;

  // Music record labels / channels are NEVER podcasts
  if (isChannelOrLabelName(track.artist)) return false;

  // Music song / jukebox terms are NEVER podcasts
  if (MUSIC_DISQUALIFIERS.some((kw) => title.includes(kw))) return false;

  // Must have an explicit podcast positive signal
  return PODCAST_POSITIVE_KEYWORDS.some((kw) => title.includes(kw) || artist.includes(kw));
}
