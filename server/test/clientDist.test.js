// Regression coverage for locating the built SPA (client/dist) independently
// of process.cwd(). Run with: npm --prefix server test

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const {
  REPO_ROOT,
  cleanPathValue,
  hasIndexHtml,
  expectedClientDist,
  resolveClientDist,
} = require('../src/utils/clientDist');

const SERVER_ROOT = path.join(__dirname, '..');

function fakeFs(present, empty = new Set()) {
  return (dir) => present.has(path.normalize(dir)) && !empty.has(path.normalize(dir));
}

test('repo root is derived from the source file, not cwd', () => {
  assert.equal(path.basename(SERVER_ROOT), 'server');
  assert.equal(path.basename(REPO_ROOT), path.basename(path.join(SERVER_ROOT, '..')));
  assert.equal(expectedClientDist(undefined, REPO_ROOT), path.join(REPO_ROOT, 'client', 'dist'));
});

test('finds <repo>/client/dist when cwd is the repo root', () => {
  const canonical = path.join(REPO_ROOT, 'client', 'dist');
  const result = resolveClientDist({
    envDist: '',
    cwd: REPO_ROOT,
    repoRoot: REPO_ROOT,
    exists: fakeFs(new Set([canonical])),
  });
  assert.equal(result.found, true);
  assert.equal(result.dir, canonical);
  assert.ok(result.checked.includes(canonical));
});

test('finds <repo>/client/dist when cwd is server/ (misconfigured Root Directory)', () => {
  const canonical = path.join(REPO_ROOT, 'client', 'dist');
  const result = resolveClientDist({
    envDist: '',
    cwd: SERVER_ROOT,
    repoRoot: REPO_ROOT,
    exists: fakeFs(new Set([canonical])),
  });
  assert.equal(result.found, true);
  assert.equal(result.dir, canonical);
});

test('finds a build written under the working directory (cwd/client/dist and cwd/dist)', () => {
  const otherRoot = path.resolve(REPO_ROOT, '..', 'other-checkout');
  for (const dir of [path.join(otherRoot, 'client', 'dist'), path.join(otherRoot, 'dist')]) {
    const result = resolveClientDist({
      envDist: '',
      cwd: otherRoot,
      repoRoot: otherRoot,
      exists: fakeFs(new Set([dir])),
    });
    assert.equal(result.found, true, `expected to find ${dir}`);
    assert.equal(result.dir, dir);
  }
});

test('CLIENT_DIST_DIR override wins, relative to repo root or absolute, quotes stripped', () => {
  const custom = path.join(REPO_ROOT, 'build', 'web');
  const relative = resolveClientDist({
    envDist: '  "build/web"  ',
    cwd: REPO_ROOT,
    repoRoot: REPO_ROOT,
    exists: fakeFs(new Set([custom, path.join(REPO_ROOT, 'client', 'dist')])),
  });
  assert.equal(relative.found, true);
  assert.equal(relative.dir, custom);
  assert.equal(relative.checked[0], custom);

  const absolute = resolveClientDist({
    envDist: `'${custom}'`,
    cwd: SERVER_ROOT,
    repoRoot: REPO_ROOT,
    exists: fakeFs(new Set([custom])),
  });
  assert.equal(absolute.found, true);
  assert.equal(absolute.dir, custom);
  assert.equal(cleanPathValue(" 'build/web' "), 'build/web');
});

test('missing build reports the expected path and the full checked list', () => {
  const result = resolveClientDist({
    envDist: '',
    cwd: REPO_ROOT,
    repoRoot: REPO_ROOT,
    exists: () => false,
  });
  assert.equal(result.found, false);
  assert.equal(result.dir, path.join(REPO_ROOT, 'client', 'dist'));
  assert.ok(result.checked.length >= 3);
  assert.ok(result.checked.includes(path.join(REPO_ROOT, 'client', 'dist')));
});

test('an empty or directory-named index.html does not count as a build', () => {
  const canonical = path.join(REPO_ROOT, 'client', 'dist');
  const result = resolveClientDist({
    envDist: '',
    cwd: REPO_ROOT,
    repoRoot: REPO_ROOT,
    exists: fakeFs(new Set([canonical]), new Set([canonical])),
  });
  assert.equal(result.found, false);
  assert.equal(hasIndexHtml(path.join(REPO_ROOT, 'does-not-exist')), false);
});
