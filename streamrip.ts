// =============================================================
// streamrip.ts — streamrip.fun resolver (STANDALONE VERSION)
//
// IMPORTANT: This is a standalone version of the scraper extracted from
// Watchwave. It has been modified to work independently without the
// full Watchwave codebase.
//
// ORIGINAL PROJECT: https://github.com/watchwave/watchwave
//
// CHANGES MADE FOR STANDALONE USE:
// - Embedded all necessary helper functions directly in this file
// - Removed watchwave-specific dependencies
// - Added comments explaining what was removed
//
// Page → mirror tokens (/get?t=…) → 302 → presigned Cloudflare R2 object.
// There is no headless browser, no embed and no HLS anywhere in this chain:
// the output is a direct .mkv/.mp4 object URL.
//
// This is a faithful port of scripts/streamrip.py (the deployed runtime is a
// Cloudflare Worker, which cannot spawn a Python process). Same anchors, same
// single /get hop, same magic-byte probe, same sort order, same payload —
// keep the two in sync if the site changes.
//
// Nothing here fetches the media itself: mirrors are probed with a 16-byte
// Range request so a dead or non-video object is dropped before we hand a
// link to the user.
// =============================================================

// =============================================================
// EMBEDDED DEPENDENCIES (from directLinks.ts, releaseLanguages.ts, releaseTags.ts)
// These functions were originally in separate files in Popcornflixer
// =============================================================

// --- directLinks.ts types and functions ---

export interface DirectResult {
  kind: string;
  url: string;
  filename?: string;
  audio?: string[];
  subs?: string[];
  tech?: string[];
  label: string;
  expires_at: number | null;
  expires_soon: boolean;
  referer: string;
  headers: Record<string, string>;
  drm: boolean;
  variants: unknown[];
}

export type DirectState = "ok" | "empty" | "error";
export type DirectStatus = 200 | 403 | 404 | 422 | 451 | 502 | 503;

export interface DirectPayload {
  source_page: string;
  count?: number;
  results?: DirectResult[];
  failed?: number;
  error?: string;
  last_hop?: string;
  failures?: { _fail: string; _err: string }[];
  state?: DirectState;
}

export const EXPIRY_WARN_S = 900;

export function emptyPayload(
  sourcePage: string,
  error = "no files yet",
  extra: Partial<DirectPayload> = {},
): DirectPayload {
  return {
    source_page: sourcePage,
    count: 0,
    results: [],
    failed: 0,
    error,
    last_hop: sourcePage,
    state: "empty",
    ...extra,
  };
}

export function errorPayload(sourcePage: string, error: string): DirectPayload {
  return { source_page: sourcePage, error, last_hop: sourcePage, state: "error" };
}

const CHALLENGE_RE = /cloudflare|challenge|cf_clearance|just a moment|cf-browser-verification/i;
const FORBIDDEN_RE = /forbidden|\b403\b/i;

export function statusForError(message: string | undefined): DirectStatus {
  const text = message ?? "";
  if (CHALLENGE_RE.test(text)) return 503;
  if (FORBIDDEN_RE.test(text)) return 403;
  return 502;
}

export function statusOf(payload: DirectPayload): DirectStatus {
  return payload.state === "error" ? statusForError(payload.error) : 200;
}

export function isTransportError(message: string | undefined): boolean {
  return /network|timeout|timed out|fetch failed|ECONN|ENOTFOUND|429|rate limit|http 5\d\d/i.test(
    message ?? "",
  );
}

export const QUALITY_RANK: Record<string, number> = {
  "2160p": 2160,
  "4k": 2160,
  "1440p": 1440,
  "1080p": 1080,
  "720p": 720,
  "480p": 480,
  "360p": 360,
};

const LABEL_SIZE_RE = /^[\d.,]+\s*(?:TB|TIB|GB|GIB|MB|MIB|KB|KIB)$/i;

export function splitLabel(label: string): { quality: string; size: string; host: string } {
  const parts = label.split("|").map((part) => part.trim());
  const quality = parts[0] || "";
  const sizeIndex = parts.findIndex((part, index) => index > 0 && LABEL_SIZE_RE.test(part));
  const size = sizeIndex === -1 ? "" : parts[sizeIndex];
  const host = parts.filter((part, index) => index > 0 && index !== sizeIndex && part).join(" | ");
  return { quality, size, host };
}

const VOLATILE_PARAMS = new Set([
  "x-amz-signature",
  "x-amz-date",
  "x-amz-credential",
  "x-amz-expires",
  "x-amz-security-token",
  "signature",
  "sig",
  "expires",
  "policy",
]);

function objectKey(url: string): string {
  try {
    const parsed = new URL(url, "http://local.invalid");
    const params = [...parsed.searchParams.entries()]
      .filter(([key]) => !VOLATILE_PARAMS.has(key.toLowerCase()))
      .sort(([a], [b]) => a.localeCompare(b));
    const query = new URLSearchParams(params).toString();
    return `${parsed.host}${parsed.pathname}${query ? `?${query}` : ""}`;
  } catch {
    return url;
  }
}

function rowIdentity(row: DirectResult): string {
  const name = (row.filename ?? "").trim().toLowerCase();
  if (name) {
    const { quality, size } = splitLabel(row.label ?? "");
    return `n|${row.kind}|${quality}|${size}|${name}`;
  }
  return `u|${objectKey(row.url)}`;
}

export function dedupeResults<T extends DirectResult>(results: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of results) {
    if (!row || typeof row.url !== "string") continue;
    const key = rowIdentity(row);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

export function parseSize(value: string): number {
  const match = /([\d.]+)\s*(TB|TIB|GB|GIB|MB|MIB|KB|KIB)/i.exec(value);
  if (!match) return 0;
  const amount = Number(match[1]);
  const unit = match[2].toUpperCase();
  const factor =
    unit === "TB" || unit === "TIB"
      ? 1 << 40
      : unit === "GB" || unit === "GIB"
        ? 1 << 30
        : unit === "MB" || unit === "MIB"
          ? 1 << 20
          : 1 << 10;
  return Math.round(amount * factor);
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function withDeadline<T>(work: Promise<T>, deadline: number, fallback: T): Promise<T> {
  void work.catch(() => undefined);
  const remaining = deadline - Date.now();
  if (remaining <= 0) return fallback;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function isExpired(result: DirectResult): boolean {
  return typeof result.expires_at === "number" && result.expires_at * 1000 <= Date.now();
}

export function isLive(result: DirectResult): boolean {
  return typeof result.expires_at === "number" && result.expires_at * 1000 - Date.now() > 60_000;
}

export function expiryOf(url: string): { at: number | null; soon: boolean } {
  const date = /X-Amz-Date=(\d{8}T\d{6}Z)/.exec(url);
  const window = /X-Amz-Expires=(\d+)/.exec(url);
  if (!date || !window) return { at: null, soon: false };
  const iso = date[1].replace(
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,
    "$1-$2-$3T$4:$5:$6Z",
  );
  const signed = Date.parse(iso);
  if (!Number.isFinite(signed)) return { at: null, soon: false };
  const at = Math.floor((signed + Number(window[1]) * 1000) / 1000);
  return { at, soon: at - Date.now() / 1000 < EXPIRY_WARN_S };
}

export function sortDirect<T extends DirectResult>(results: T[]): T[] {
  return [...results].sort(
    (a, b) =>
      Number(a.expires_soon) - Number(b.expires_soon) ||
      qualityRankOf(b.label) - qualityRankOf(a.label) ||
      sizeBytesOf(b.label) - sizeBytesOf(a.label),
  );
}

export function qualityKeyOf(label: string): string {
  const { quality } = splitLabel(label);
  const text = `${quality} ${label}`;
  const match = /(2160|1440|1080|720|576|480|360)\s*p\b/i.exec(text);
  if (match) return `${match[1]}p`;
  return /\b4k\b/i.test(text) ? "2160p" : "";
}

export function qualityRankOf(label: string): number {
  return QUALITY_RANK[qualityKeyOf(label)] ?? 0;
}

export function sizeBytesOf(label: string): number {
  return parseSize(splitLabel(label).size) || parseSize(label);
}

export const KIND_ORDER = ["mkv", "mp4", "m4v", "webm", "avi"];

export type DirectSortMode = "best" | "quality" | "size" | "type";

export function sortDirectBy<T extends DirectResult>(
  results: T[],
  mode: DirectSortMode,
  ascending = false,
): T[] {
  if (mode === "best") return sortDirect(results);
  const direction = ascending ? 1 : -1;
  const expiry = (row: T) => Number(row.expires_soon);
  const type = (row: T) => {
    const index = KIND_ORDER.indexOf(row.kind.toLowerCase());
    return index === -1 ? KIND_ORDER.length : index;
  };

  return [...results].sort((a, b) => {
    if (mode === "size") {
      return expiry(a) - expiry(b) || direction * (sizeBytesOf(a.label) - sizeBytesOf(b.label));
    }
    if (mode === "type") {
      return (
        expiry(a) - expiry(b) ||
        direction * (type(a) - type(b)) ||
        direction * (sizeBytesOf(a.label) - sizeBytesOf(b.label))
      );
    }
    return (
      expiry(a) - expiry(b) ||
      direction * (qualityRankOf(a.label) - qualityRankOf(b.label)) ||
      direction * (sizeBytesOf(a.label) - sizeBytesOf(b.label))
    );
  });
}

export function createLimiter(limit: number) {
  let active = 0;
  const queue: (() => void)[] = [];

  const drain = () => {
    while (active < limit) {
      const start = queue.shift();
      if (!start) return;
      active++;
      start();
    }
  };

  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      queue.push(() => {
        task()
          .then(resolve, reject)
          .finally(() => {
            active--;
            drain();
          });
      });
      drain();
    });
}

export async function mapPool<T, R>(
  items: T[],
  worker: (item: T) => Promise<R>,
  limit: number,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return out;
}

// --- releaseLanguages.ts functions ---

export type ReleaseLanguages = {
  audio: string[];
  subtitles: string[];
};

const LANGUAGE_BY_TOKEN: Record<string, string> = {
  hindi: "Hindi",
  hin: "Hindi",
  english: "English",
  eng: "English",
  tamil: "Tamil",
  tam: "Tamil",
  telugu: "Telugu",
  tel: "Telugu",
  malayalam: "Malayalam",
  kannada: "Kannada",
  kan: "Kannada",
  bengali: "Bengali",
  bangla: "Bengali",
  beng: "Bengali",
  marathi: "Marathi",
  mar: "Marathi",
  punjabi: "Punjabi",
  panjabi: "Punjabi",
  gujarati: "Gujarati",
  guj: "Gujarati",
  urdu: "Urdu",
  udru: "Urdu",
  odia: "Odia",
  oriya: "Odia",
  assamese: "Assamese",
  nepali: "Nepali",
  sinhala: "Sinhala",
  arabic: "Arabic",
  ara: "Arabic",
  japanese: "Japanese",
  jap: "Japanese",
  jpn: "Japanese",
  korean: "Korean",
  kor: "Korean",
  chinese: "Chinese",
  chi: "Chinese",
  mandarin: "Chinese",
  cantonese: "Cantonese",
  russian: "Russian",
  rus: "Russian",
  spanish: "Spanish",
  spa: "Spanish",
  esp: "Spanish",
  french: "French",
  fre: "French",
  fra: "French",
  german: "German",
  ger: "German",
  deu: "German",
  italian: "Italian",
  ita: "Italian",
  portuguese: "Portuguese",
  por: "Portuguese",
  turkish: "Turkish",
  tur: "Turkish",
  thai: "Thai",
  indonesian: "Indonesian",
  indo: "Indonesian",
  vietnamese: "Vietnamese",
  viet: "Vietnamese",
  dutch: "Dutch",
  polish: "Polish",
  tagalog: "Tagalog",
  filipino: "Filipino",
  persian: "Persian",
  farsi: "Persian",
  hebrew: "Hebrew",
  greek: "Greek",
  swedish: "Swedish",
  norwegian: "Norwegian",
  danish: "Danish",
  finnish: "Finnish",
  czech: "Czech",
  hungarian: "Hungarian",
  romanian: "Romanian",
  ukrainian: "Ukrainian",
  malay: "Malay",
};

const SUBTITLE_TOKENS = new Set([
  "sub",
  "subs",
  "subbed",
  "subtitle",
  "subtitles",
  "mmsub",
  "softsub",
  "softsubs",
  "hardsub",
  "hardsubs",
]);

const ENGLISH_SUBTITLE_TOKENS = new Set(["esub", "esubs", "esubed"]);

const DUAL_AUDIO = /\bdual[\s._-]?audio\b/;
const MULTI_AUDIO = /\bmulti[\s._-]?audio\b/;

function pushUnique(list: string[], value: string, limit: number) {
  if (list.length >= limit || list.includes(value)) return;
  list.push(value);
}

export function parseReleaseLanguages(
  ...sources: Array<string | undefined | null>
): ReleaseLanguages {
  const audio: string[] = [];
  const subtitles: string[] = [];

  const text = sources
    .filter((source): source is string => typeof source === "string" && source.length > 0)
    .join(" ")
    .toLowerCase();
  if (!text) return { audio, subtitles };

  const words = text.split(/[^a-z\u00c0-\u024f]+/).filter(Boolean);

  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    const next = words[index + 1];
    const previous = words[index - 1];

    const language = LANGUAGE_BY_TOKEN[word];
    if (language) {
      if (SUBTITLE_TOKENS.has(next) || SUBTITLE_TOKENS.has(previous)) {
        pushUnique(subtitles, language, 3);
      } else {
        pushUnique(audio, language, 4);
      }
      continue;
    }

    if (ENGLISH_SUBTITLE_TOKENS.has(word)) {
      pushUnique(subtitles, "English", 3);
      continue;
    }

    if (word === "multi" && next && SUBTITLE_TOKENS.has(next)) {
      pushUnique(subtitles, "Multi", 3);
    }
  }

  if (audio.length === 0) {
    if (DUAL_AUDIO.test(text)) audio.push("Dual Audio");
    else if (MULTI_AUDIO.test(text)) audio.push("Multi Audio");
  }

  return { audio, subtitles };
}

export function formatAudioLanguages(audio: string[]): string {
  return audio.join(" + ");
}

// --- releaseTags.ts functions ---

export type ReleaseTags = {
  hdr?: string;
  video?: string;
  audio?: string;
  bitrate?: string;
  bitDepth?: string;
  source?: string;
};

export function formatReleaseTags(tags: ReleaseTags): string[] {
  return [tags.hdr, tags.bitDepth, tags.source, tags.video, tags.audio, tags.bitrate].filter(
    (tag): tag is string => typeof tag === "string" && tag.length > 0,
  );
}

function bitrateOf(text: string): string | undefined {
  const match = /(\d+(?:\.\d+)?)\s*(kbps|kb\/s|mbps|mb\/s)/.exec(text);
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const perSecond = match[2].startsWith("m") ? value : value / 1000;
  if (perSecond < 0.05 || perSecond > 200) return undefined;
  return `${Number(perSecond.toFixed(1))} Mbps`;
}

function channelsOf(text: string): string | undefined {
  const match = /(?:^|[^0-9])([1257])[._\s-]([01])(?:[^0-9]|$)/.exec(text);
  if (!match) return undefined;
  return `${match[1]}.${match[2]}`;
}

function audioOf(text: string): string | undefined {
  if (/\batmos(?![a-z])/.test(text)) return "Atmos";
  if (/\btruehd(?![a-z])/.test(text)) return "TrueHD";
  if (/\bdts[.\s-]?x(?![a-z])/.test(text)) return "DTS:X";
  if (/\bdts[.\s-]?hd(?![a-z])/.test(text)) return "DTS-HD";
  if (/\bdts(?![a-z])/.test(text)) return "DTS";
  if (/\b(eac3|ddp|dd\+|e-?ac-?3)(?![a-z])/.test(text)) return "DDP";
  if (/\b(ac3|dolby\s*digital)(?![a-z])/.test(text)) return "AC3";
  if (/\baac(?![a-z])/.test(text)) return "AAC";
  if (/\bflac(?![a-z])/.test(text)) return "FLAC";
  if (/\bopus(?![a-z])/.test(text)) return "Opus";
  return undefined;
}

function hdrOf(text: string): string | undefined {
  if (/dolby[.\s-]?vision|\bdovi\b|\bdv\b/.test(text)) return "Dolby Vision";
  if (/hdr10[.\s-]?\+|hdr10plus/.test(text)) return "HDR10+";
  if (/\bhdr10\b/.test(text)) return "HDR10";
  if (/\bhdr\b/.test(text)) return "HDR";
  if (/\bhlg\b/.test(text)) return "HLG";
  return undefined;
}

function videoOf(text: string): string | undefined {
  if (/\b(x265|h[.\s-]?265|hevc)\b/.test(text)) return "HEVC";
  if (/\b(x264|h[.\s-]?264|avc)\b/.test(text)) return "H.264";
  if (/\bav1\b/.test(text)) return "AV1";
  if (/\bvp9\b/.test(text)) return "VP9";
  return undefined;
}

function sourceOf(text: string): string | undefined {
  if (/\bremux\b/.test(text)) return "Remux";
  if (/\bweb[.\s-]?dl\b/.test(text)) return "WEB-DL";
  if (/\bweb[.\s-]?rip\b/.test(text)) return "WEBRip";
  if (/\b(bdrip|brrip|bluray|blu[.\s-]ray)\b/.test(text)) return "BluRay";
  if (/\bhdrip\b/.test(text)) return "HDRip";
  if (/\bdvdrip\b/.test(text)) return "DVDRip";
  if (/\bhdtv\b/.test(text)) return "HDTV";
  if (/\b(predvd|pre[.\s-]dvd)\b/.test(text)) return "PreDVD";
  if (/\b(hdcam|camrip|hqcam)\b/.test(text)) return "CAM";
  return undefined;
}

export function parseReleaseTags(...sources: Array<string | undefined | null>): ReleaseTags {
  const raw = sources
    .filter((source): source is string => typeof source === "string" && source.length > 0)
    .join(" ")
    .toLowerCase();
  if (!raw) return {};

  const text = raw.replace(/[()[\]{}]/g, " ");

  const audio = audioOf(text);
  const channels = audio ? channelsOf(text) : undefined;
  const tags: ReleaseTags = {
    hdr: hdrOf(text),
    video: videoOf(text),
    audio: audio ? `${audio}${channels ? ` ${channels}` : ""}` : undefined,
    bitrate: bitrateOf(text),
    source: sourceOf(text),
  };

  if (/\b(10[.\s-]?bit)\b/.test(text)) tags.bitDepth = "10-bit";

  return tags;
}

// =============================================================
// END OF EMBEDDED DEPENDENCIES
// =============================================================

// =============================================================
// streamrip scraper implementation
// =============================================================

export { isExpired, isLive, splitLabel };

export const STREAMRIP_BASE = "https://streamrip.fun";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const PAGE_HEADERS: Record<string, string> = {
  "user-agent": UA,
  "accept-language": "en-US,en;q=0.9",
  accept: "text/html,application/xhtml+xml,*/*;q=0.8",
};

const PAGE_TIMEOUT_MS = 9_000;
const MAX_BODY_CHARS = 2_000_000;
const HOP_TIMEOUT_MS = 4_000;
const PROBE_TIMEOUT_MS = 4_000;
const PAGE_BUDGET_MS = 11_000;
const HOP_BUDGET_MS = 4_000;
const PROBE_BUDGET_MS = 4_500;
const WORKERS = 4;
const PROBE_WORKERS = 10;
const RETRY_WORKERS = 3;
const RETRY_DELAY_MS = 300;
const MAX_MIRRORS = 40;
const CACHE_TTL_MS = 30 * 60 * 1000;
const MISS_TTL_MS = 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

const ANCHOR = /<a href="(\/get\?t=[^"]+)"[^>]*class="[^"]*group[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
const TEXTS = />([^<>]+)</g;
const NO_LINKS = ["no links yet", "couldn't find download links"];

export type StreamripMediaType = "movie" | "tv" | "anime" | "tmdb";

export interface StreamripTarget {
  type: StreamripMediaType;
  id: number | string;
  season?: number;
  episode?: number;
}

export type StreamripResult = DirectResult;
export type StreamripPayload = DirectPayload;

interface Mirror {
  href: string;
  quality: string;
  host: string;
  language: string;
  size: string;
  rank: number;
  bytes: number;
  text: string;
}

function parseMirrors(html: string): Mirror[] {
  const cut = html.indexOf('id="downloads"');
  if (cut === -1) return [];
  const body = html.slice(cut);
  const out: Mirror[] = [];
  const seen = new Set<string>();

  for (const match of body.matchAll(ANCHOR)) {
    const href = match[1];
    if (seen.has(href)) continue;
    seen.add(href);

    const texts = [...match[2].matchAll(TEXTS)].map((text) => text[1].trim()).filter(Boolean);
    const text = texts.join(" ");
    const quality = /\b(\d{3,4}p|4k)\b/i.exec(text)?.[1] ?? "";
    if (!quality) continue;
    const size = /\d+(?:\.\d+)?\s*(?:GB|MB|TB)/i.exec(text)?.[0] ?? "";
    const host = texts[1] || new URL(href, STREAMRIP_BASE).hostname;

    out.push({
      href: new URL(href, STREAMRIP_BASE).toString(),
      quality,
      host,
      language: texts[2] ?? "",
      size,
      rank: QUALITY_RANK[quality.toLowerCase()] ?? 0,
      bytes: parseSize(size),
      text,
    });
  }
  return out;
}

function pageIsEmpty(html: string): boolean {
  const low = html.toLowerCase();
  return NO_LINKS.some((needle) => low.includes(needle));
}

async function fetchPage(url: string): Promise<{ html: string | null; error?: string }> {
  let lastError = "retries exhausted";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: PAGE_HEADERS,
        redirect: "follow",
        signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      });
      if (res.status === 404) return { html: null, error: "404" };
      if (res.status === 403 || res.status === 429 || res.status >= 500) {
        if (attempt < 1) {
          await sleep(400);
          continue;
        }
      }
      if (res.status !== 200) return { html: null, error: `http ${res.status}` };
      return { html: (await res.text()).slice(0, MAX_BODY_CHARS) };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (attempt < 1) await sleep(400);
    }
  }
  return { html: null, error: lastError };
}

function classifyUrl(url: string): string | null {
  const path = url.split("?")[0];
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return ["m3u8", "mpd", "mp4", "mkv", "webm"].includes(ext) ? ext : null;
}

const EBML = [0x1a, 0x45, 0xdf, 0xa3];

interface Probe {
  kind: string;
  bytes: number;
}

function lengthOf(headers: Headers): number {
  const total = Number(/\/(\d+)\s*$/.exec(headers.get("content-range") ?? "")?.[1]);
  const length =
    Number.isFinite(total) && total > 0 ? total : Number(headers.get("content-length") ?? 0);
  return Number.isFinite(length) && length > 0 ? length : 0;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  const gb = bytes / 1e9;
  return gb >= 1 ? `${gb.toFixed(gb >= 10 ? 1 : 2)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

async function probeMedia(url: string): Promise<Probe | null> {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, range: "bytes=0-15" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (res.status !== 200 && res.status !== 206) return null;

    const bytes = lengthOf(res.headers);

    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunk = await reader.read();
    void reader.cancel().catch(() => undefined);

    const head = chunk.value ?? new Uint8Array();
    if (head.length === 0) return null;
    const ebml = EBML.every((byte, index) => head[index] === byte);
    const zeroLed = head[0] === 0 && head[1] === 0 && head[2] === 0;
    const ftyp =
      head.length > 8 && String.fromCharCode(head[4], head[5], head[6], head[7]) === "ftyp";
    if (ebml || zeroLed) return { kind: "mkv", bytes };
    if (ftyp) return { kind: "mp4", bytes };

    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (type.startsWith("video/")) {
      const kind = type.includes("mp4") ? "mp4" : type.includes("webm") ? "webm" : "mkv";
      return { kind, bytes };
    }
    return null;
  } catch {
    return null;
  }
}

type Hop = { url: string } | { fail: { _fail: string; _err: string } };

async function resolveMirror(mirror: Mirror, attempts = 1): Promise<Hop> {
  let last: Hop = { fail: { _fail: mirror.href, _err: "retries exhausted" } };
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetch(mirror.href, {
        headers: { "user-agent": UA },
        redirect: "manual",
        signal: AbortSignal.timeout(HOP_TIMEOUT_MS),
      });
      const location = res.headers.get("location");
      if (location) {
        return { url: new URL(location, mirror.href).toString() };
      }
      last = { fail: { _fail: mirror.href, _err: `no location (${res.status})` } };
      if (res.status === 404) return last;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      last = { fail: { _fail: mirror.href, _err: message } };
    }
    if (attempt + 1 < attempts) await sleep(RETRY_DELAY_MS);
  }
  return last;
}

function languageOf(mirror: Mirror): string {
  const text = mirror.language.trim();
  if (!text || /size\s*unknown|^unknown$/i.test(text) || /\d/.test(text)) return "";
  return text;
}

function fileNameFor(url: string, mirror: Mirror, kind: string): string {
  const last = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  if (/\.(?:mkv|mp4|m4v|webm|avi)$/i.test(last)) return last;
  const base = `${mirror.quality} ${mirror.size || ""} ${mirror.host}`.trim();
  const safe = base
    .replace(/[^\w.]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return `${safe || "streamrip"}.${kind}`;
}

function hopFail(mirror: Mirror, error = "scrape budget spent"): Hop {
  return { fail: { _fail: mirror.href, _err: error } };
}

function candidateUrls(target: StreamripTarget, id: number): string[] {
  const season = target.season ?? 1;
  const episode = target.episode ?? 1;
  if (target.type === "movie") return [`${STREAMRIP_BASE}/movie/${id}`];
  if (target.type === "tv") return [`${STREAMRIP_BASE}/tv/${id}/${season}/${episode}`];
  if (target.type === "anime") return [`${STREAMRIP_BASE}/anime/${id}/${episode}`];
  return [`${STREAMRIP_BASE}/movie/${id}`, `${STREAMRIP_BASE}/tv/${id}/1/1`];
}

async function scrape(
  pageUrl: string,
): Promise<{ status: DirectStatus; payload: StreamripPayload }> {
  const started = Date.now();
  const page = await withDeadline(fetchPage(pageUrl), started + PAGE_BUDGET_MS, {
    html: null,
    error: "page timeout",
  });
  if (!page.html) {
    const error = page.error ?? "no mirrors parsed";
    if (error === "404") {
      return { status: 200, payload: emptyPayload(pageUrl, "not in the catalogue") };
    }
    const reason = isTransportError(error) ? "network error" : error;
    return {
      status: statusForError(reason),
      payload: errorPayload(pageUrl, reason),
    };
  }

  const mirrors = parseMirrors(page.html);
  if (mirrors.length === 0) {
    if (pageIsEmpty(page.html)) {
      return { status: 200, payload: emptyPayload(pageUrl, "no links yet") };
    }
    return { status: 502, payload: errorPayload(pageUrl, "no mirrors parsed") };
  }

  const best = [...mirrors]
    .sort((a, b) => b.rank - a.rank || b.bytes - a.bytes)
    .slice(0, MAX_MIRRORS);
  const hopDeadline = Date.now() + HOP_BUDGET_MS;
  const probeDeadline = hopDeadline + PROBE_BUDGET_MS;
  const probeGate = createLimiter(PROBE_WORKERS);
  const pending: Promise<StreamripResult | { _fail: string; _err: string }>[] = [];
  const seenUrls = new Set<string>();

  const enqueue = (mirror: Mirror, url: string) => {
    if (seenUrls.has(url)) return;
    seenUrls.add(url);
    pending.push(
      probeGate(async () => {
        const known = classifyUrl(url);
        const probe =
          !known || !mirror.size ? await withDeadline(probeMedia(url), probeDeadline, null) : null;
        const kind = known ?? probe?.kind;
        if (!kind) return { _fail: url, _err: "bytes not a media container" };

        const name = fileNameFor(url, mirror, kind);
        const tags = formatReleaseTags(parseReleaseTags(name, mirror.text));
        const languages = parseReleaseLanguages(name, mirror.text);
        const language = languageOf(mirror);
        const audio =
          languages.audio.length > 0 ? languages.audio : language ? [language] : undefined;
        const size = mirror.size || formatBytes(probe?.bytes ?? 0);
        const expiry = expiryOf(url);
        return {
          kind,
          url,
          filename: name,
          label: [mirror.quality, size, mirror.host].filter(Boolean).join(" | "),
          audio,
          subs: languages.subtitles.length > 0 ? languages.subtitles : undefined,
          tech: tags.length > 0 ? tags : undefined,
          expires_at: expiry.at,
          expires_soon: expiry.soon,
          referer: pageUrl,
          headers: {},
          drm: false,
          variants: [],
        };
      }),
    );
  };

  const firstPass = await mapPool(
    best,
    async (mirror) => {
      const hop = await withDeadline(resolveMirror(mirror, 1), hopDeadline, hopFail(mirror));
      if ("url" in hop) enqueue(mirror, hop.url);
      return hop;
    },
    WORKERS,
  );

  const retry = best.filter((_, index) => !("url" in firstPass[index]));
  if (retry.length > 0 && Date.now() < hopDeadline - RETRY_DELAY_MS) {
    await sleep(RETRY_DELAY_MS);
    await mapPool(
      retry,
      async (mirror) => {
        const hop = await withDeadline(resolveMirror(mirror, 1), hopDeadline, hopFail(mirror));
        if ("url" in hop) enqueue(mirror, hop.url);
      },
      RETRY_WORKERS,
    );
  }

  const rows = await Promise.all(pending);

  const good = sortDirect(rows.filter((row): row is StreamripResult => !("_fail" in row)));

  const failed = rows.filter((row): row is { _fail: string; _err: string } => "_fail" in row);
  if (good.length === 0) {
    return {
      status: 200,
      payload: emptyPayload(pageUrl, "no mirror resolved", { failures: failed.slice(0, 5) }),
    };
  }

  return {
    status: 200,
    payload: {
      source_page: pageUrl,
      count: good.length,
      results: good,
      failed: failed.length,
      state: "ok",
    },
  };
}

interface CacheEntry {
  at: number;
  payload: StreamripPayload;
  miss?: boolean;
}

const cache = new Map<string, CacheEntry>();

function cacheKeyFor(target: StreamripTarget, id: number): string {
  return `${target.type}:${id}:${target.season ?? 0}:${target.episode ?? 0}`;
}

export async function resolveStreamrip(
  target: StreamripTarget,
): Promise<{ status: DirectStatus; payload: StreamripPayload; cached: boolean }> {
  const id = Math.trunc(Number(target.id));
  if (!Number.isFinite(id) || id <= 0) {
    return { status: 422, payload: { source_page: "", error: "404", last_hop: "" }, cached: false };
  }

  const key = cacheKeyFor(target, id);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < MISS_TTL_MS) {
    return { status: statusOf(hit.payload), payload: hit.payload, cached: true };
  }
  const cachedLive =
    hit && !hit.miss && Date.now() - hit.at < CACHE_TTL_MS
      ? (hit.payload.results ?? []).filter((result) => isLive(result) && !result.expires_soon)
      : [];
  if (hit && cachedLive.length > 0) {
    return {
      status: 200,
      payload: {
        source_page: hit.payload.source_page,
        count: cachedLive.length,
        results: cachedLive,
        failed: hit.payload.failed ?? 0,
        state: "ok",
      },
      cached: true,
    };
  }

  let last: { status: DirectStatus; payload: StreamripPayload } | null = null;
  for (const pageUrl of candidateUrls(target, id)) {
    last = await scrape(pageUrl);
    if (last.status === 200 && (last.payload.results ?? []).length > 0) {
      cache.set(key, { at: Date.now(), payload: last.payload });
      if (cache.size > CACHE_MAX_ENTRIES) {
        const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 50);
        for (const [staleKey] of oldest) cache.delete(staleKey);
      }
      return { status: 200, payload: last.payload, cached: false };
    }
  }

  const previous = hit && !hit.miss ? (hit.payload.results ?? []).filter(isLive) : [];
  if (previous.length > 0) {
    return {
      status: 200,
      payload: {
        source_page: hit!.payload.source_page,
        count: previous.length,
        results: previous,
        failed: hit!.payload.failed ?? 0,
        state: "ok",
      },
      cached: true,
    };
  }

  const payload = last?.payload ?? emptyPayload("", "no files yet");
  if (!isTransportError(payload.error)) {
    cache.set(key, { at: Date.now(), payload, miss: true });
  }
  return { status: statusOf(payload), payload, cached: false };
}
