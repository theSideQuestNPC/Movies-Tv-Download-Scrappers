# Scraper Manual

Standalone versions of three video scrapers. They run on their own with no extra app codebase.

Paste-ready agent instructions: [FOR_VIBE_CODER.md](./FOR_VIBE_CODER.md). Overview: [README.md](./README.md).

## 📁 Files Included

- **4khdhub.ts** - Scraper for 4khdhub.one (direct download links)
- **streamrip.ts** - Scraper for streamrip.fun (direct download links)
- **vidvault.ts** - Scraper for vidvault.to (HLS streaming)

## 🚀 Quick Start

### Prerequisites

- Node.js (v18 or higher recommended)
- TypeScript (or use the compiled JavaScript)
- Basic understanding of async/await and TypeScript types

### Installation

1. Copy the scraper file(s) you need to your project
2. Install TypeScript if you haven't already:
   ```bash
   npm install -D typescript
   ```

### Basic Usage

#### Using 4khdhub

```typescript
import { resolveKhdhub, KhdhubTarget } from './4khdhub';

async function getDownloadLinks() {
  const target: KhdhubTarget = {
    type: 'movie',
    id: '550', // TMDB ID
    title: 'Fight Club', // Optional: required if you don't have TMDB metadata
    year: 1999, // Optional
  };

  const result = await resolveKhdhub(target);

  if (result.status === 200 && result.payload.results) {
    console.log(`Found ${result.payload.count} download links:`);
    for (const link of result.payload.results) {
      console.log(`- ${link.label}: ${link.url}`);
    }
  } else {
    console.error('Error:', result.payload.error);
  }
}

getDownloadLinks();
```

#### Using Streamrip

```typescript
import { resolveStreamrip, StreamripTarget } from './streamrip';

async function getStreamripLinks() {
  const target: StreamripTarget = {
    type: 'movie',
    id: 550, // TMDB ID
  };

  const result = await resolveStreamrip(target);

  if (result.status === 200 && result.payload.results) {
    console.log(`Found ${result.payload.count} download links:`);
    for (const link of result.payload.results) {
      console.log(`- ${link.label}: ${link.url}`);
    }
  } else {
    console.error('Error:', result.payload.error);
  }
}

getStreamripLinks();
```

#### Using Vidvault

```typescript
import { resolveVidvault, VidvaultTarget } from './vidvault';

async function getVidvaultLinks() {
  const target: VidvaultTarget = {
    type: 'movie',
    id: '550', // TMDB ID (supports tt... format too)
  };

  const result = await resolveVidvault(target);

  if (result.status === 200 && result.payload.results) {
    console.log(`Found ${result.payload.count} streaming links:`);
    for (const link of result.payload.results) {
      console.log(`- ${link.label}: ${link.url}`);
    }
  } else {
    console.error('Error:', result.payload.error);
  }
}

getVidvaultLinks();
```

## 📖 Detailed Usage

### Target Types

#### 4khdhub Target

```typescript
interface KhdhubTarget {
  type: 'movie' | 'tv';
  id: string | number;  // TMDB ID or IMDb ID (tt...)
  title?: string;       // Required if no TMDB metadata available
  year?: number;        // Optional year for disambiguation
  season?: number;      // Required for TV shows
  episode?: number;     // Required for TV shows
}
```

**Important:** 4khdhub requires a title to search. If you only have a TMDB ID, you need to implement the `fetchMeta()` function (see below).

#### Streamrip Target

```typescript
interface StreamripTarget {
  type: 'movie' | 'tv' | 'anime' | 'tmdb';
  id: number | string;
  season?: number;      // Required for TV shows
  episode?: number;     // Required for TV shows
}
```

#### Vidvault Target

```typescript
interface VidvaultTarget {
  type: 'movie' | 'tv';
  id: string | number;  // TMDB ID or IMDb ID (tt...)
  season?: number;      // Required for TV shows
  episode?: number;     // Required for TV shows
}
```

### Result Format

All scrapers return a consistent result format:

```typescript
interface DirectResult {
  kind: string;           // File type: 'mkv', 'mp4', 'ts', etc.
  url: string;            // Download/stream URL
  filename?: string;       // Suggested filename
  label: string;           // Display label: "1080p | 1.5 GB | Host"
  audio?: string[];        // Audio languages: ["Hindi", "English"]
  subs?: string[];         // Subtitle languages: ["English"]
  tech?: string[];         // Technical tags: ["HDR10", "HEVC", "DDP 5.1"]
  expires_at: number | null;   // Unix timestamp (if URL expires)
  expires_soon: boolean;   // True if URL expires soon
  referer: string;         // Required referer header
  headers: Record<string, string>; // Additional headers
  drm: boolean;           // Always false for these sources
  variants: unknown[];     // Alternative quality variants
}
```

### Response Format

```typescript
{
  status: 200 | 403 | 404 | 422 | 451 | 502 | 503,
  payload: {
    source_page: string,   // The page that was scraped
    count?: number,        // Number of results
    results?: DirectResult[],
    failed?: number,       // Number of failed mirrors
    error?: string,        // Error message if failed
    last_hop?: string,     // Last URL tried
    state?: 'ok' | 'empty' | 'error'
  },
  cached: boolean          // True if result came from cache
}
```

## ⚙️ Configuration

### Caching

All scrapers include built-in caching to avoid repeated requests:

- **Cache TTL:** 30 minutes for successful results
- **Miss TTL:** 60 seconds for "no results" responses
- **Max Entries:** 200 cached entries

The cache is in-memory and resets when your application restarts.

### Timeouts

Each scraper has configurable timeouts. To modify them, edit the constants at the top of each file:

- `TIMEOUT_MS` - Individual request timeout
- `PAGE_BUDGET_MS` - Total time allowed for page fetch
- `HOP_BUDGET_MS` - Total time allowed for redirect hops
- `PROBE_BUDGET_MS` - Total time allowed for media probes

### Concurrency

Scraper concurrency is controlled by:

- `WORKERS` - Number of parallel page/hop requests
- `PROBE_WORKERS` - Number of parallel media probes

Adjust these based on your server capacity and rate limits.

## 🔧 Customization

### Implementing TMDB Metadata (4khdhub)

The 4khdhub scraper needs to fetch title/year from TMDB when only an ID is provided. The stub function looks like this:

```typescript
async function fetchMeta(
  type: "movie" | "tv",
  id: string,
  base?: string,
): Promise<{ title?: string; year?: number }> {
  // STUB: Replace with your own TMDB API implementation
  console.warn("[4khdhub] fetchMeta() is a stub - implement your own TMDB metadata fetcher");
  return {};
}
```

**Example implementation:**

```typescript
async function fetchMeta(
  type: "movie" | "tv",
  id: string,
  base?: string,
): Promise<{ title?: string; year?: number }> {
  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey) {
    console.error("TMDB_API_KEY not set");
    return {};
  }

  try {
    const res = await fetch(
      `https://api.themoviedb.org/3/${type}/${id}?api_key=${apiKey}`
    );
    const data = await res.json();
    const title = data.title ?? data.name;
    const date = data.release_date ?? data.first_air_date;
    const year = date ? Number(date.slice(0, 4)) : NaN;
    return {
      title,
      year: Number.isFinite(year) ? year : undefined,
    };
  } catch (error) {
    console.error("TMDB fetch error:", error);
    return {};
  }
}
```

Replace this function in the 4khdhub.ts file with your implementation.

### Implementing a Download Proxy (Optional)

The original implementation proxies all downloads through `/api/download-file` to handle:

- Origin/Referer headers required by some hosts
- HLS playlist rewriting (for vidvault)
- URL signature preservation

**For standalone use, you have two options:**

#### Option 1: Use Direct URLs (Simpler)

The scrapers already return direct URLs. You can use them directly, but you may need to:

1. Add appropriate headers when fetching:
   ```typescript
   const res = await fetch(url, {
     headers: {
       'Referer': result.referer,
       'User-Agent': 'Mozilla/5.0 ...',
     },
   });
   ```

2. Handle HLS playlists manually (for vidvault)

#### Option 2: Implement a Proxy (Recommended for Production)

If you want the full proxy functionality, implement `/api/download-file` with this contract:

**Query Parameters:**
- `u` - Target URL
- `name` - Suggested filename
- `hls=1` - Enable HLS playlist rewriting

**Behavior:**

For HLS playlists (`hls=1`):
1. Fetch the URL with `Origin: https://vidvault.to/` and `Referer: https://vidvault.to/`
2. Rewrite all URIs in the playlist (variants, segments, media) to point back through this proxy
3. Return with `Content-Type: application/vnd.apple.mpegurl`

For direct files:
1. Fetch the URL with required headers
2. Stream the response through
3. Preserve `Content-Length`, `Content-Range`, and support `Range` requests

**Example implementation (Node.js/Express):**

```typescript
import express from 'express';
import fetch from 'node-fetch';

const app = express();

app.get('/api/download-file', async (req, res) => {
  const { u, name, hls } = req.query;

  if (!u || typeof u !== 'string') {
    return res.status(400).send('Missing URL');
  }

  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 ...',
  };

  // Add vidvault-specific headers if needed
  if (u.includes('vercetti.org')) {
    headers['Origin'] = 'https://vidvault.to/';
    headers['Referer'] = 'https://vidvault.to/';
  }

  try {
    const response = await fetch(u, { headers });

    if (hls === '1') {
      // HLS playlist rewriting
      const content = await response.text();
      const baseUrl = u.slice(0, u.lastIndexOf('/') + 1);
      const rewritten = content.replace(
        /(URI=|")(https?:\/\/[^"'\s]+)/g,
        (match, prefix, url) => {
          const absolute = url.startsWith('http') ? url : baseUrl + url;
          return `${prefix}/api/download-file?u=${encodeURIComponent(absolute)}&hls=1`;
        }
      );
      res.set('Content-Type', 'application/vnd.apple.mpegurl');
      return res.send(rewritten);
    }

    // Direct file streaming
    res.set('Content-Type', response.headers.get('Content-Type') || 'application/octet-stream');
    res.set('Content-Length', response.headers.get('Content-Length') || '');
    if (name) res.set('Content-Disposition', `attachment; filename="${name}"`);

    response.body?.pipe(res);
  } catch (error) {
    console.error('Proxy error:', error);
    res.status(502).send('Proxy error');
  }
});

app.listen(3000);
```

### Modifying isProxyableUrl (4khdhub)

The 4khdhub scraper has a relaxed `isProxyableUrl()` check for standalone use. If you want to enforce strict allowlisting:

1. Copy the full `fileHosts.ts` from the original project
2. Replace the `isProxyableUrl()` function in 4khdhub.ts with the original implementation
3. Implement the `/api/download-file` proxy

## 🎯 Use Cases

### Example 1: Simple Movie Search

```typescript
import { resolveKhdhub, KhdhubTarget } from './4khdhub';

async function searchMovie(title: string, year?: number) {
  const target: KhdhubTarget = {
    type: 'movie',
    title,
    year,
  };

  const result = await resolveKhdhub(target);

  if (result.status === 200 && result.payload.results) {
    return result.payload.results;
  }
  return [];
}

const links = await searchMovie('Inception', 2010);
console.log(links);
```

### Example 2: TV Show Episode

```typescript
import { resolveStreamrip, StreamripTarget } from './streamrip';

async function getEpisode(tmdbId: number, season: number, episode: number) {
  const target: StreamripTarget = {
    type: 'tv',
    id: tmdbId,
    season,
    episode,
  };

  const result = await resolveStreamrip(target);

  if (result.status === 200 && result.payload.results) {
    return result.payload.results;
  }
  return [];
}

const links = await getEpisode(1396, 1, 1); // Breaking Bad S1E1
console.log(links);
```

### Example 3: Streaming with HLS Player

```typescript
import { resolveVidvault, VidvaultTarget } from './vidvault';

async function streamMovie(tmdbId: string) {
  const target: VidvaultTarget = {
    type: 'movie',
    id: tmdbId,
  };

  const result = await resolveVidvault(target);

  if (result.status === 200 && result.payload.results?.[0]) {
    const stream = result.payload.results[0];
    console.log(`Stream URL: ${stream.url}`);
    console.log(`Qualities: ${stream.variants.map(v => v.label).join(', ')}`);
    return stream;
  }
  return null;
}

const stream = await streamMovie('550');
```

## 🐛 Troubleshooting

### Common Issues

**Issue: "no title to search" error (4khdhub)**
- **Cause:** You provided only an ID without implementing `fetchMeta()`
- **Fix:** Either provide a `title` in the target, or implement the `fetchMeta()` function

**Issue: "network error" or timeout**
- **Cause:** Network connectivity issues or scraper blocked
- **Fix:** Check your internet connection, verify the scraper's base URL is accessible

**Issue: "not in the catalogue"**
- **Cause:** The content doesn't exist on the scraper's site
- **Fix:** Try a different scraper or verify the TMDB ID is correct

**Issue: Vidvault URLs return 403 Forbidden**
- **Cause:** Missing Origin/Referer headers
- **Fix:** Implement the proxy route or add headers when fetching

**Issue: Cached results expire**
- **Cause:** Presigned URLs have expiration times
- **Fix:** The scrapers automatically re-scrape when URLs expire

### Debug Mode

Each scraper has a `DEBUG` constant at the top. Set it to `true` to enable detailed logging:

```typescript
const DEBUG = true; // In each scraper file
```

## 📊 Performance Tips

1. **Reuse instances:** The scrapers maintain internal caches. Don't recreate them for each request.
2. **Adjust concurrency:** Lower `WORKERS` if you hit rate limits, increase for faster scraping.
3. **Use cache:** The built-in cache significantly reduces load on source sites.
4. **Batch requests:** When scraping multiple titles, use Promise.all() with appropriate concurrency limits.

## 🔒 Security Considerations

- These scrapers fetch content from third-party sites
- Always validate and sanitize URLs before using them
- Implement rate limiting on your API endpoints
- Don't expose these scrapers directly to untrusted clients
- Consider implementing authentication/authorization on your proxy route

## 📝 License

See [LICENSE](./LICENSE) for usage terms.

## 🤝 Contributing

If you find bugs or improvements:

1. Test against the live sites
2. Check if the site's structure has changed
3. Update the regex patterns if markup changed
4. Adjust timeouts/budgets if site slowed down

## 📞 Support

For issues specific to these standalone scrapers, please open an issue the repository with a clear description of the problem.
