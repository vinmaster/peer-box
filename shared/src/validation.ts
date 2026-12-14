import { MAX_PEER_NAME_LENGTH, PIN_MAX_LENGTH, PIN_MIN_LENGTH } from './constants.js';

const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Sanitizes an untrusted filename from a peer:
 * - strips path traversal sequences and directory prefixes
 * - removes null bytes, control chars, and Windows-illegal filename chars
 * - caps length while preserving extension
 */
export function sanitizeFilename(rawName: string): string {
  if (typeof rawName !== 'string') return 'shared-file';

  // Take only final path segment across POSIX and Windows separators
  const segments = rawName.split(/[/\\]+/);
  let name = segments[segments.length - 1] ?? '';

  // Strip control characters (0x00-0x1F, 0x7F) and illegal filesystem chars
  name = name.replace(/[\x00-\x1f\x7f<>:"|?*]/g, '');

  // Strip any remaining '..' traversal fragments
  name = name.replace(/\.{2,}/g, '.');

  // Trim whitespace and leading/trailing dots
  name = name.trim().replace(/^\.+|\.+$/g, '').trim();

  if (!name || name === '.' || name === '..') {
    return 'shared-file';
  }

  if (WINDOWS_RESERVED_NAMES.test(name)) {
    name = `_${name}`;
  }

  if (name.length > 200) {
    const dotIdx = name.lastIndexOf('.');
    if (dotIdx > 0 && name.length - dotIdx <= 16) {
      const ext = name.slice(dotIdx);
      name = name.slice(0, 200 - ext.length) + ext;
    } else {
      name = name.slice(0, 200);
    }
  }

  return name;
}

export interface DetectedLink {
  raw: string;
  url: string;
  host: string;
}

export type TextSegment =
  | { type: 'text'; text: string }
  | { type: 'link'; text: string; url: string; host: string };

const COMMON_WEB_TLDS = new Set([
  'com', 'org', 'net', 'edu', 'gov', 'mil', 'int',
  'io', 'dev', 'app', 'ai', 'co', 'me', 'tv', 'gg', 'ly', 'be', 'fm', 'so', 'to', 'im', 'is', 'it',
  'us', 'uk', 'ca', 'de', 'fr', 'jp', 'au', 'in', 'nl', 'se', 'no', 'fi', 'dk', 'ch', 'at', 'es',
  'pt', 'pl', 'cz', 'eu', 'kr', 'tw', 'hk', 'sg', 'nz', 'mx', 'br', 'ar', 'za',
  'info', 'biz', 'xyz', 'site', 'online', 'tech', 'cloud', 'store', 'blog', 'wiki', 'news', 'live',
  'link', 'page', 'design', 'tools', 'space', 'club', 'pro', 'name', 'mobi', 'asia', 'fyi', 'run',
  'art', 'top', 'vip', 'work', 'zone',
]);

const URL_CANDIDATE_RE =
  /https?:\/\/[^\s<>"'`]+|www\.[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?::\d{1,5})?(?:[/?#][^\s<>"'`]*)?|localhost(?::\d{1,5}(?:[/?#][^\s<>"'`]*)?|\/[^\s<>"'`]*)|(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5}(?:[/?#][^\s<>"'`]*)?|\/[^\s<>"'`]*)|(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,24}(?::\d{1,5})?(?:[/?#][^\s<>"'`]*)?/gi;

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isValidIpv4(host: string): boolean {
  const m = IPV4_RE.exec(host);
  if (!m) return false;
  return m.slice(1, 5).every((part) => Number(part) <= 255);
}

function trimTrailingPunctuation(candidate: string): string {
  let s = candidate;
  while (s.length > 0) {
    const last = s[s.length - 1]!;
    if (/[.,!?;:'"`>]/.test(last)) {
      s = s.slice(0, -1);
      continue;
    }
    if (last === ')' || last === ']' || last === '}') {
      const open = last === ')' ? '(' : last === ']' ? '[' : '{';
      const openCount = s.split(open).length - 1;
      const closeCount = s.split(last).length - 1;
      if (closeCount > openCount) {
        s = s.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return s;
}

function parseDetectedUrl(candidate: string): DetectedLink | null {
  const lower = candidate.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    const normalized = extractHttpUrl(candidate);
    if (!normalized) return null;
    try {
      const parsed = new URL(normalized);
      return { raw: candidate, url: normalized, host: parsed.hostname };
    } catch {
      return null;
    }
  }

  // Hostname portion before port or path/query/hash
  const hostPort = candidate.split(/[/?#]/, 1)[0] ?? '';
  const hostname = hostPort.split(':', 1)[0]?.toLowerCase() ?? '';
  if (!hostname) return null;

  const isLocal = hostname === 'localhost' || isValidIpv4(hostname);
  if (IPV4_RE.test(hostname) && !isValidIpv4(hostname)) {
    return null;
  }

  if (!isLocal && !lower.startsWith('www.')) {
    const labels = hostname.split('.');
    const tld = labels[labels.length - 1] ?? '';
    if (labels.length < 2 || !COMMON_WEB_TLDS.has(tld)) {
      return null;
    }
  }

  const scheme = isLocal ? 'http://' : 'https://';
  const normalized = extractHttpUrl(`${scheme}${candidate}`);
  if (!normalized) return null;
  try {
    const parsed = new URL(normalized);
    return { raw: candidate, url: normalized, host: parsed.hostname };
  } catch {
    return null;
  }
}

/**
 * Splits message text into plain text segments and safe detected HTTP(S) links
 * (supports explicit http/https URLs as well as bare domains like example.com or www.example.com).
 */
export function tokenizeTextWithUrls(raw: string): TextSegment[] {
  if (!raw || typeof raw !== 'string') return [];

  const segments: TextSegment[] = [];
  let cursor = 0;
  URL_CANDIDATE_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = URL_CANDIDATE_RE.exec(raw)) !== null) {
    const matchIndex = match.index;
    const prevChar = matchIndex > 0 ? raw[matchIndex - 1]! : '';
    if (prevChar && /[A-Za-z0-9_@/:.\-+]/.test(prevChar)) {
      continue;
    }

    const trimmed = trimTrailingPunctuation(match[0]);
    if (!trimmed) continue;

    const detected = parseDetectedUrl(trimmed);
    if (!detected) continue;

    if (matchIndex > cursor) {
      segments.push({ type: 'text', text: raw.slice(cursor, matchIndex) });
    }
    segments.push({
      type: 'link',
      text: trimmed,
      url: detected.url,
      host: detected.host,
    });
    cursor = matchIndex + trimmed.length;
    URL_CANDIDATE_RE.lastIndex = cursor;
  }

  if (cursor < raw.length) {
    segments.push({ type: 'text', text: raw.slice(cursor) });
  }

  return segments;
}

/**
 * Extracts unique, validated HTTP(S) links from arbitrary message text.
 */
export function extractUrlsFromText(raw: string): DetectedLink[] {
  const seen = new Set<string>();
  const links: DetectedLink[] = [];
  for (const seg of tokenizeTextWithUrls(raw)) {
    if (seg.type === 'link' && !seen.has(seg.url)) {
      seen.add(seg.url);
      links.push({ raw: seg.text, url: seg.url, host: seg.host });
    }
  }
  return links;
}

/**
 * Validates that a string is strictly an http: or https: URL.
 * Rejects javascript:, data:, file:, vbscript:, etc.
 */
export function isSafeHttpUrl(raw: string): boolean {
  return extractHttpUrl(raw) !== null;
}

/**
 * If the trimmed input is a single valid http: or https: URL, returns the normalized URL; otherwise null.
 */
export function extractHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Normalizes a room code to digits only.
 */
export function normalizeRoomCode(raw: string): string {
  return raw.replace(/\D/g, '');
}

/**
 * Checks whether an optional room PIN meets length and character rules.
 */
export function isValidPin(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < PIN_MIN_LENGTH || trimmed.length > PIN_MAX_LENGTH) {
    return false;
  }
  return /^[A-Za-z0-9_-]+$/.test(trimmed);
}

/**
 * Sanitizes a peer's display name for safe UI rendering.
 */
export function sanitizePeerName(raw: string | undefined): string {
  if (!raw || typeof raw !== 'string') return 'Peer';
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, MAX_PEER_NAME_LENGTH);
  return cleaned || 'Peer';
}
