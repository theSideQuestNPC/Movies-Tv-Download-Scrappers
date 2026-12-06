// =============================================================
// vidvault.ts — vidvault.to resolver (STANDALONE VERSION)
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
// THE SITE WAS REBUILT. The old model is gone:
//   ✗ GET /download-link/{type}/{id}[/{s}/{e}]/{q}   → "Cannot GET …"
//   ✗ POST /start-conversion/…                       → gone
//   ✗ GET /job/{jobId}                               → gone
//   ✗ <div id="item-1080p"> blocks and "(21.55 GB)"  → gone from the HTML
// There is no server-side .mkv and no conversion step. Downloads are now
// performed in-browser: the page pulls an HLS playlist, transcodes segments with
// ffmpeg.wasm and hands the user a blob. A resolver can only do the first part.
//
// What exists now, verified against the live host:
//   GET /resolve/movie/{id}                    → { url, qualities[], title, backdrop, poster }
//   GET /resolve/tv/{id}/{s}/{e}               → same + seasons[], currentSeason, currentEpisode, tvId
//   GET /resolve/subs/{type}/{id}[/{s}/{e}]    → [ { label, file } ]  (VTT on cache.vdrk.site)
//
//   • `url` is an HLS MASTER playlist on vercetti.org, path-tokened:
//     https://vercetti.org/movie/<token>/bigtits.m3u8
//   • `qualities` is a label list ("1080p","720p","360p") — NOT urls. The master
//     is shared and the rendition is chosen client-side, exactly as the site's
//     own pickQualityAndDownload() does by matching a RESOLUTION label.
//   • `title` carries the episode identity for TV: "Game of Thrones (2011) S1E1".
//   • A miss is HTTP 200 with {"error":"API returned 404"} — status alone lies.
//   • vercetti.org is ORIGIN-GATED. A bare server fetch answers
//     "Forbidden / Origin: (none)". So the playlist is read server-side with an
//     Origin/Referer of vidvault.to, and every URL handed to the UI points at our
//     own streaming route (/api/download-file), never at vercetti.org directly —
//     a browser navigating there sends the wrong origin and gets Forbidden.
//   • /proxy?url= does not exist on vidvault.to, so the route is ours.
//
// WATCHWAVE-SPECIFIC CODE REMOVED:
// The original Watchwave implementation proxies all URLs through
// /api/download-file to handle the origin-gating and HLS rewriting.
//
// For standalone use, you have two options:
// 1. Implement your own /api/download-file proxy route with the same contract
//    (see PROXY ROUTE CONTRACT below)
// 2. Modify the code to use direct URLs (but be aware that vercetti.org requires
//    specific Origin/Referer headers and will reject requests without them)
//
// PROXY ROUTE CONTRACT (/api/download-file) — required for this resolver:
//   u     target url
//   name  suggested filename
//   hls=1 playlist mode:
//           fetch `u` with  Origin: https://vidvault.to/
//                           Referer: https://vidvault.to/
//           rewrite EVERY uri in the body (variant URIs, EXT-X-MEDIA URI=,
//           segment URIs) to an absolute url wrapped back through this same
//           route with hls=1 preserved, then return with
//           content-type: application/vnd.apple.mpegurl
//         A relative uri must be resolved against `u` BEFORE rewriting, or the
//         player will ask this route for a path it does not serve.
//   otherwise: stream the bytes through with the same two headers, honouring
//           Range, and pass through content-length/content-range.
//
// 200 → { source_page, count, results[], failed, state, cached }
// 422 → unusable input (handled by the route)
// 502 → { source_page, error, state: "error" } the source itself failed
// =============================================================

// =============================================================
// EMBEDDED DEPENDENCIES (from directLinks.ts)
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

// =============================================================
// END OF EMBEDDED DEPENDENCIES
// =============================================================

// =============================================================
// vidvault scraper implementation
// =============================================================

export const VIDVAULT_BASE = "https://vidvault.to";
export const VIDVAULT_ORIGIN = `${VIDVAULT_BASE}/`;

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const API_HEADERS: Record<string, string> = {
  "user-agent": UA,
  accept: "application/json, text/plain, */*",
  "accept-language": "en-US,en;q=0.9",
  referer: VIDVAULT_ORIGIN,
  origin: VIDVAULT_BASE,
};

const STREAM_HEADERS: Record<string, string> = {
  "user-agent": UA,
  accept: "*/*",
  "accept-language": "en-US,en;q=0.9",
  origin: VIDVAULT_BASE,
  referer: VIDVAULT_ORIGIN,
};

const API_TIMEOUT_MS = 10_000;
const MASTER_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 250;
const MAX_BODY_CHARS = 2_000_000;
const MAX_QUALITIES = 100;
const CACHE_TTL_MS = 15 * 60 * 1000;
const MISS_TTL_MS = 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

const RE_ID = /^(tt\d{5,9}|\d{1,9})$/i;
const RE_VARIANT = /#EXT-X-STREAM-INF:([^\n]*)\n\s*([^\s#][^\n]*)/g;
const RE_RESOLUTION = /RESOLUTION=(\d{2,5})x(\d{2,5})/i;
const RE_BANDWIDTH = /BANDWIDTH=(\d{4,12})/i;

export type VidvaultMediaType = "movie" | "tv";

export interface VidvaultTarget {
  type: VidvaultMediaType;
  id: string | number;
  season?: number;
  episode?: number;
}

interface Resolved {
  url: string;
  qualities: string[];
  title: string;
  backdrop: string;
  poster: string;
}

interface Variant {
  label: string;
  url: string;
  bandwidth: number;
}

function tailFor(target: VidvaultTarget): string {
  return target.type === "tv" ? `/${target.season ?? 1}/${target.episode ?? 1}` : "";
}

function resolveUrl(target: VidvaultTarget, id: string): string {
  return `${VIDVAULT_BASE}/resolve/${target.type}/${id}${tailFor(target)}`;
}

function subsUrl(target: VidvaultTarget, id: string): string {
  return `${VIDVAULT_BASE}/resolve/subs/${target.type}/${id}${tailFor(target)}`;
}

// WATCHWAVE-SPECIFIC CODE MODIFIED:
// The original Watchwave streamHref() pointed to /api/download-file for HLS proxying
// For standalone use, you can:
// 1. Implement your own /api/download-file proxy (recommended for HLS)
// 2. Use direct URLs (but you'll need to handle Origin/Referer headers)
function streamHref(url: string, name: string, hls = false): string {
  // Option 1: Use direct URL (you'll need to handle headers in your fetch)
  return url;

  // Option 2: Use proxy (uncomment and implement /api/download-file)
  // const query = new URLSearchParams({ u: url, name });
  // if (hls) query.set("hls", "1");
  // return `/api/download-file?${query.toString()}`;
}

function filenameFor(title: string, quality: string): string {
  const base = (title || "video")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const tag = quality ? ` ${quality}` : "";
  return `${base || "video"}${tag}.mp4`;
}

async function getText(
  url: string,
  options: { headers?: Record<string, string>; timeout?: number; attempts?: number } = {},
): Promise<{ status: number; body: string }> {
  const { headers = API_HEADERS, timeout = API_TIMEOUT_MS, attempts = 2 } = options;
  let last = { status: 0, body: "network error" };

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers,
        redirect: "follow",
        signal: AbortSignal.timeout(timeout),
      });
      last = { status: res.status, body: (await res.text()).slice(0, MAX_BODY_CHARS) };
      if (res.status === 200 || res.status === 404 || res.status === 403) return last;
    } catch (error) {
      last = { status: 0, body: error instanceof Error ? error.message : String(error) };
    }
    if (attempt + 1 < attempts) await sleep(RETRY_DELAY_MS);
  }
  return last;
}

const asStringList = (input: unknown): string[] =>
  Array.isArray(input)
    ? input.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];

async function resolveTarget(target: VidvaultTarget, id: string): Promise<Resolved | null> {
  const res = await getText(resolveUrl(target, id), { attempts: 1 });
  if (res.status !== 200) return null;

  let json: Record<string, unknown>;
  try {
    json = JSON.parse(res.body) as Record<string, unknown>;
  } catch {
    return null;
  }

  const url = typeof json.url === "string" ? json.url : "";
  if (!url) return null;

  return {
    url,
    qualities: asStringList(json.qualities),
    title: typeof json.title === "string" ? json.title : "",
    backdrop: typeof json.backdrop === "string" ? json.backdrop : "",
    poster: typeof json.poster === "string" ? json.poster : "",
  };
}

async function readMaster(master: string): Promise<Variant[]> {
  const res = await getText(master, {
    headers: STREAM_HEADERS,
    timeout: MASTER_TIMEOUT_MS,
    attempts: 1,
  });
  if (res.status !== 200 || !res.body.includes("#EXT")) return [];

  const base = master.slice(0, master.lastIndexOf("/") + 1);
  const variants: Variant[] = [];
  RE_VARIANT.lastIndex = 0;

  for (const match of res.body.matchAll(RE_VARIANT)) {
    const attrs = match[1] ?? "";
    const uri = (match[2] ?? "").trim();
    if (!uri) continue;

    const resolution = RE_RESOLUTION.exec(attrs);
    const bandwidth = RE_BANDWIDTH.exec(attrs);
    const label = resolution ? `${resolution[2]}p` : "";
    const absolute = uri.startsWith("http") ? uri : base + uri;

    variants.push({ label, url: absolute, bandwidth: bandwidth ? Number(bandwidth[1]) : 0 });
  }

  return variants.sort((a, b) => b.bandwidth - a.bandwidth);
}

const SIZE_DEADLINE_MS = 8_000;

function sizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 1 : 2)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

interface VariantStats {
  seconds: number;
  bps: number;
}

const NO_STATS: VariantStats = { seconds: 0, bps: 0 };

async function readVariantStats(media: string): Promise<VariantStats> {
  const res = await getText(media, {
    headers: STREAM_HEADERS,
    timeout: MASTER_TIMEOUT_MS,
    attempts: 1,
  });
  if (res.status !== 200) return NO_STATS;

  const entries: { url: string; duration: number }[] = [];
  let pending = 0;
  let total = 0;
  for (const raw of res.body.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF:")) {
      pending = Number.parseFloat(line.slice(8)) || 0;
      continue;
    }
    if (!line || line.startsWith("#")) continue;
    if (pending > 0) {
      entries.push({ url: line, duration: pending });
      total += pending;
      pending = 0;
    }
  }
  if (entries.length === 0 || total <= 0) return NO_STATS;

  const picks = [...new Set([1, Math.floor(entries.length / 2), entries.length - 2])]
    .map((index) => entries[index])
    .filter(Boolean);

  const sampled = await Promise.all(
    picks.map(async (entry) => {
      try {
        const head = await fetch(new URL(entry.url, media).toString(), {
          method: "HEAD",
          headers: STREAM_HEADERS,
          redirect: "follow",
          signal: AbortSignal.timeout(3_500),
        });
        const length = Number(head.headers.get("content-length") ?? "");
        if (!head.ok || !Number.isFinite(length) || length <= 0) return null;
        return { bytes: length, seconds: entry.duration };
      } catch {
        return null;
      }
    }),
  );

  let bytes = 0;
  let seconds = 0;
  for (const sample of sampled) {
    if (!sample) continue;
    bytes += sample.bytes;
    seconds += sample.seconds;
  }
  if (bytes <= 0 || seconds <= 0) return NO_STATS;
  return { seconds: total, bps: bytes / seconds };
}

async function readSubs(target: VidvaultTarget, id: string): Promise<{ label: string; url: string }[]> {
  const res = await getText(subsUrl(target, id), { attempts: 1 });
  if (res.status !== 200) return [];
  try {
    const json = JSON.parse(res.body) as unknown;
    if (!Array.isArray(json)) return [];
    return json
      .filter(
        (item): item is { label: string; file: string } =>
          !!item &&
          typeof (item as { label?: unknown }).label === "string" &&
          typeof (item as { file?: unknown }).file === "string",
      )
      .map((item) => ({
        label: item.label,
        url: streamHref(item.file, `${item.label}.vtt`),
      }));
  } catch {
    return [];
  }
}

async function scrape(
  page: string,
  target: VidvaultTarget,
  id: string,
): Promise<{ status: DirectStatus; payload: DirectPayload }> {
  const resolved = await resolveTarget(target, id);

  if (!resolved) {
    const probe = await getText(resolveUrl(target, id), { attempts: 1 });
    if (probe.status === 0) {
      return { status: 502, payload: errorPayload(page, "network error") };
    }
    if (probe.status === 404) {
      return { status: 200, payload: emptyPayload(page, "not in the catalogue") };
    }
    if (probe.status === 403) {
      return { status: 403, payload: errorPayload(page, "page http 403") };
    }
    if (probe.status !== 200) {
      const reason = `page http ${probe.status}`;
      return { status: statusForError(reason), payload: errorPayload(page, reason) };
    }
    if (/"error"/.test(probe.body)) {
      return { status: 200, payload: emptyPayload(page, "not in the catalogue") };
    }
    return { status: 200, payload: emptyPayload(page, "no files yet") };
  }

  const [variants, subs] = await Promise.all([readMaster(resolved.url), readSubs(target, id)]);
  const subtitleLabels = subs.map((sub) => sub.label);

  const declared = resolved.qualities.slice(0, MAX_QUALITIES);

  const rows: Variant[] = variants.length
    ? variants
    : declared.length
      ? declared.map((quality) => ({ label: quality, url: resolved.url, bandwidth: 0 }))
      : [{ label: "", url: resolved.url, bandwidth: 0 }];

  const seen = new Set<string>();
  const results: DirectResult[] = [];
  const stats = variants.length
    ? await Promise.race([
        Promise.all(rows.map((row) => readVariantStats(row.url))),
        sleep(SIZE_DEADLINE_MS).then(() => rows.map(() => NO_STATS)),
      ]).catch(() => rows.map(() => NO_STATS))
    : rows.map(() => NO_STATS);
  const measured = rows
    .map((row, index) => ({ row, stats: stats[index] }))
    .find((item) => item.stats.seconds > 0 && item.row.bandwidth > 0);
  const sizes = rows.map((row, index) => {
    const own = stats[index];
    if (own.seconds > 0) return sizeLabel(own.bps * own.seconds);
    if (!measured || row.bandwidth <= 0) return "";
    const ratio = row.bandwidth / measured.row.bandwidth;
    return sizeLabel(measured.stats.bps * ratio * measured.stats.seconds);
  });

  rows.forEach((row, index) => {
    const fingerprint = `${row.label}|${row.url}`;
    if (seen.has(fingerprint)) return;
    seen.add(fingerprint);

    const quality = row.label || "auto";
    const expiry = expiryOf(row.url);
    const title = resolved.title || "video";

    results.push({
      kind: "ts",
      url: streamHref(row.url, filenameFor(title, quality === "auto" ? "" : quality), true),
      filename: filenameFor(title, quality === "auto" ? "" : quality),
      label: [quality, sizes[index], title, "VidVault"].filter(Boolean).join(" | "),
      audio: [],
      subs: subtitleLabels,
      tech: [],
      expires_at: expiry.at,
      expires_soon: expiry.soon,
      referer: VIDVAULT_ORIGIN,
      headers: {},
      drm: false,
      variants: rows.map((variant) => ({
        label: variant.label || "auto",
        url: streamHref(variant.url, filenameFor(title, variant.label || ""), true),
      })),
    });
  });

  return {
    status: 200,
    payload: {
      source_page: page,
      count: results.length,
      results: sortDirect(results),
      failed: 0,
      state: "ok",
    },
  };
}

interface CacheEntry {
  at: number;
  payload: DirectPayload;
  miss?: boolean;
}

const cache = new Map<string, CacheEntry>();

function isLiveRow(result: DirectResult): boolean {
  return typeof result.expires_at !== "number" || result.expires_at * 1000 - Date.now() > 60_000;
}

function trimCache() {
  if (cache.size <= CACHE_MAX_ENTRIES) return;
  const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 50);
  for (const [key] of oldest) cache.delete(key);
}

export async function resolveVidvault(
  target: VidvaultTarget,
): Promise<{ status: DirectStatus; payload: DirectPayload; cached: boolean }> {
  const id = String(target.id ?? "")
    .trim()
    .toLowerCase();

  if (!RE_ID.test(id)) {
    return { status: 422, payload: { source_page: "", error: "404", last_hop: "" }, cached: false };
  }

  if (target.type === "tv" && (!target.season || !target.episode)) {
    return {
      status: 422,
      payload: { source_page: "", error: "vidvault tv needs season + episode", last_hop: "" },
      cached: false,
    };
  }

  const key = `${target.type}:${id}:${target.season ?? 0}:${target.episode ?? 0}`;
  const hit = cache.get(key);

  if (hit && Date.now() - hit.at < MISS_TTL_MS) {
    return { status: statusOf(hit.payload), payload: hit.payload, cached: true };
  }

  const cachedLive =
    hit && !hit.miss && Date.now() - hit.at < CACHE_TTL_MS
      ? (hit.payload.results ?? []).filter((row) => isLiveRow(row) && !row.expires_soon)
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

  const page = `${VIDVAULT_BASE}/${target.type}/${id}${tailFor(target)}`;
  const fresh = await scrape(page, target, id);

  if (fresh.status === 200 && (fresh.payload.results ?? []).length > 0) {
    cache.set(key, { at: Date.now(), payload: fresh.payload });
    trimCache();
    return { status: 200, payload: fresh.payload, cached: false };
  }

  const previous = hit && !hit.miss ? (hit.payload.results ?? []).filter(isLiveRow) : [];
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

  if (!isTransportError(fresh.payload.error)) {
    cache.set(key, { at: Date.now(), payload: fresh.payload, miss: true });
    trimCache();
  }
  return { status: statusOf(fresh.payload), payload: fresh.payload, cached: false };
}
