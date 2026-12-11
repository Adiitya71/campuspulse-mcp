/**
 * Minimal gzip for the host's own static text assets (HTML, JS, CSS, source maps). No dependency:
 * node:zlib, a cache keyed by file mtime, and an extension allow-list so streams (SSE) and
 * already-compressed files (woff2) are never touched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const cache = new Map<string, { mtime: number; body: Buffer }>();

/** Serve `<root>/<url>` gzipped when the client accepts it; otherwise fall through to the next handler. */
export function gzipStatic(root: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const type = TYPES[path.extname(req.path)];
    if (!type || req.method !== 'GET' || !acceptsGzip(req)) return next();
    const file = path.join(root, path.normalize(decodeURIComponent(req.path)));
    if (!file.startsWith(root + path.sep)) return next(); // path traversal guard
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      return next();
    }
    if (!st.isFile()) return next();
    let hit = cache.get(file);
    if (!hit || hit.mtime !== st.mtimeMs) {
      hit = { mtime: st.mtimeMs, body: gzipSync(fs.readFileSync(file), { level: 9 }) };
      cache.set(file, hit);
    }
    // index.html stamps app.js / styles.css with ?v=<build>, so a stamped URL never changes content.
    if (req.query.v) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.set({
      'Content-Type': type,
      'Content-Encoding': 'gzip',
      Vary: 'Accept-Encoding',
      'Content-Length': String(hit.body.length),
    });
    res.end(hit.body);
  };
}

/** True when the client accepts gzip. */
export const acceptsGzip = (req: Request): boolean => /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
