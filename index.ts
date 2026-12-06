// =============================================================
// index.ts - Main entry point for Watchwave scrapers
//
// This file re-exports all scrapers and their types for easy importing.
// =============================================================

// 4khdhub scraper
export {
  resolveKhdhub,
  decodeGateway,
  KhdhubTarget,
  type KhdhubStatus,
} from './4khdhub';

export {
  KHDHUB_BASE,
  KHDHUB_REFERER,
} from './4khdhub';

// Streamrip scraper
export {
  resolveStreamrip,
  isExpired,
  isLive,
  splitLabel,
  StreamripTarget,
  StreamripResult,
  StreamripPayload,
  type StreamripMediaType,
} from './streamrip';

export {
  STREAMRIP_BASE,
} from './streamrip';

// Vidvault scraper
export {
  resolveVidvault,
  VidvaultTarget,
  type VidvaultMediaType,
} from './vidvault';

export {
  VIDVAULT_BASE,
  VIDVAULT_ORIGIN,
} from './vidvault';

// Shared types and utilities
export type {
  DirectResult,
  DirectPayload,
  DirectState,
  DirectStatus,
  DirectSortMode,
} from './4khdhub';

export {
  emptyPayload,
  errorPayload,
  statusForError,
  statusOf,
  isTransportError,
  QUALITY_RANK,
  splitLabel,
  parseSize,
  sleep,
  withDeadline,
  isExpired,
  isLive,
  expiryOf,
  sortDirect,
  sortDirectBy,
  qualityKeyOf,
  qualityRankOf,
  sizeBytesOf,
  KIND_ORDER,
  createLimiter,
  mapPool,
  dedupeResults,
} from './4khdhub';

export type {
  ReleaseLanguages,
} from './4khdhub';

export {
  parseReleaseLanguages,
  formatAudioLanguages,
} from './4khdhub';

export type {
  ReleaseTags,
} from './4khdhub';

export {
  formatReleaseTags,
  parseReleaseTags,
} from './4khdhub';
