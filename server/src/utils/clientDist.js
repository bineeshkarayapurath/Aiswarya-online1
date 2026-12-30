// Resolve the built SPA (client/dist) without depending on process.cwd().
//
// Render's checkout directory is /opt/render/project/src, so a log line saying
// "No client build at /opt/render/project/src/client/dist" does NOT by itself
// mean Root Directory was set to a nested path — that IS the repo root on
// Render. It means the build command did not produce client/dist before the
// process started (usually because Root Directory was set to server/ and the
// build command only installed server deps, or because the client build was
// omitted entirely).
//
// The canonical path is anchored to this file's own location (<repo>/client/dist),
// so starting `node server/server.js` from the repo root, from server/, or from
// any other cwd finds the same bundle. A small ordered fallback list covers
// hosts that run the build with a different working directory, and an explicit
// CLIENT_DIST_DIR override still wins when set.

const path = require('path');
const fs = require('fs');

const SERVER_ROOT = path.join(__dirname, '..', '..'); // server/
const REPO_ROOT = path.join(SERVER_ROOT, '..');       // repo root

// Environment values copied from a dashboard can carry whitespace or quotes.
function cleanPathValue(value) {
  return String(value || '')
    .trim()
    .replace(/^["'](.*)["']$/, '$1')
    .trim();
}

function hasIndexHtml(dir) {
  if (!dir) return false;
  try {
    const index = path.join(dir, 'index.html');
    const stat = fs.statSync(index);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

function uniquePaths(paths) {
  return Array.from(new Set(paths.map((p) => path.normalize(p))));
}

// The path reported in the 503 diagnostic when no build is found. Explicit
// CLIENT_DIST_DIR wins (absolute as-is, relative to the repo root); otherwise
// the canonical <repo>/client/dist.
function expectedClientDist(envDist = process.env.CLIENT_DIST_DIR, repoRoot = REPO_ROOT) {
  const raw = cleanPathValue(envDist);
  if (!raw) return path.join(repoRoot, 'client', 'dist');
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(repoRoot, raw);
}

/**
 * Find the directory containing a non-empty index.html.
 *
 * Order: explicit CLIENT_DIST_DIR (repo-root-relative, then cwd-relative when
 * different), canonical <repo>/client/dist, then cwd-relative candidates that
 * cover a host running commands inside client/ or server/.
 *
 * @returns {{ found: boolean, dir: string, checked: string[] }}
 *   `dir` is the matching directory when found, otherwise the expected path
 *   to name in the 503 message. `checked` is the deduplicated search list.
 */
function resolveClientDist({
  envDist = process.env.CLIENT_DIST_DIR,
  cwd = process.cwd(),
  repoRoot = REPO_ROOT,
  exists = hasIndexHtml,
} = {}) {
  const raw = cleanPathValue(envDist);
  const candidates = [];

  if (raw) {
    candidates.push(path.isAbsolute(raw) ? raw : path.resolve(repoRoot, raw));
    candidates.push(path.resolve(cwd, raw));
  }
  candidates.push(
    path.join(repoRoot, 'client', 'dist'),
    path.resolve(cwd, 'client', 'dist'),
    path.resolve(cwd, 'dist'),
    path.resolve(cwd, '..', 'client', 'dist')
  );

  const checked = uniquePaths(candidates);
  for (const dir of checked) {
    if (exists(dir)) return { found: true, dir, checked };
  }
  return { found: false, dir: expectedClientDist(raw, repoRoot), checked };
}

module.exports = {
  REPO_ROOT,
  cleanPathValue,
  hasIndexHtml,
  expectedClientDist,
  resolveClientDist,
};
