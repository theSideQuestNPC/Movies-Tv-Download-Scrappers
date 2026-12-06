<div align="center">

# Resolvers

**Standalone TypeScript resolvers for 4khdhub, streamrip and vidvault.**
Give it a TMDB or IMDb target, get back direct download links or HLS streams.

[![Node](https://img.shields.io/badge/node-%E2%89%A518-000?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-000?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-000?style=flat-square)](./LICENSE)

[Quick start](#quick-start) · [Resolvers](#resolvers-1) · [Docs](./MANUAL.md) · [Disclaimer](./DISCLAIMER.md)

</div>

---

## Why this exists

Three resolvers in one small package, with no framework and no app around them. Drop them into any Node backend and call them with a TMDB or IMDb ID.

- **Standalone:** plain TypeScript, runs on Node 18+
- **Simple input:** a TMDB or IMDb target
- **Useful output:** direct download links or HLS streams
- **Extras:** built-in cache, TMDB `fetchMeta`, and an optional file proxy (see the [manual](./MANUAL.md))

## Resolvers

| Resolver | File | Returns |
| --- | --- | --- |
| `resolveKhdhub` | `4khdhub.ts` | Direct download links |
| `resolveStreamrip` | `streamrip.ts` | Direct download links |
| `resolveVidvault` | `vidvault.ts` | Direct download links|

`index.ts` re-exports all three.

## Quick start

```bash
npm install
```

```ts
import { resolveKhdhub, resolveStreamrip, resolveVidvault } from "./index";
```

> **Server only.** Run the resolvers on your backend. Do not ship them to the browser.

## Documentation

Target formats, result shapes, caching, TMDB `fetchMeta` and the optional file proxy are all in **[MANUAL.md](./MANUAL.md)**.

Using an AI coding agent? Give it **[FOR_VIBE_CODER.md](./FOR_VIBE_CODER.md)**.

## Disclaimer

Read [DISCLAIMER.md](./DISCLAIMER.md) before using this project. You are responsible for how you use it and for following the laws and site terms that apply to you.

## License

MIT. See [LICENSE](./LICENSE).
