import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(WEB_DIR, '..');

test('P05 & P16: web/index.html and web/desktop-auth.html have zero inline scripts/styles and zero external third-party logos/SDK CDNs', () => {
  assert.equal(fs.existsSync(path.join(WEB_DIR, 'public', 'desktop-auth.html')), false);
  assert.equal(fs.existsSync(path.join(WEB_DIR, 'desktop-auth.html')), true);
  assert.equal(fs.existsSync(path.join(WEB_DIR, 'public', 'app-init.js')), true);

  const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
  const desktopAuthHtml = fs.readFileSync(path.join(WEB_DIR, 'desktop-auth.html'), 'utf8');
  const appJsx = fs.readFileSync(path.join(WEB_DIR, 'src', 'App.jsx'), 'utf8');

  for (const [name, html] of [['index.html', indexHtml], ['desktop-auth.html', desktopAuthHtml]]) {
    assert.ok(!/<style[\s>]/i.test(html), `${name} must not contain inline <style>`);
    const scriptMatches = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scriptMatches.length > 0, `${name} must load external scripts`);
    for (const [, attrs, body] of scriptMatches) {
      assert.ok(/\bsrc\s*=/i.test(attrs), `${name} <script> must use src attribute`);
      assert.equal(body.trim(), '', `${name} <script> body must be empty`);
    }
    assert.ok(!html.includes('upload.wikimedia.org'), `${name} must not reference wikimedia`);
    assert.ok(!html.includes('gstatic.com'), `${name} must not reference gstatic.com`);
  }

  assert.ok(indexHtml.includes('<script src="/app-init.js"></script>'));
  assert.ok(desktopAuthHtml.includes('<script type="module" src="/src/desktop-auth.js"></script>'));
  assert.ok(desktopAuthHtml.includes('<svg class="google-icon"'));

  assert.ok(!appJsx.includes('upload.wikimedia.org'));
  assert.ok(!appJsx.includes('gstatic.com'));
  assert.ok(appJsx.includes('viewBox="0 0 24 24"'));
});

test('P10: root vercel.json and web/vercel.json have aligned security headers, redirects, and rewrites', () => {
  const rootVercel = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8'));
  const webVercel = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'vercel.json'), 'utf8'));

  assert.deepEqual(rootVercel.headers, webVercel.headers);
  assert.deepEqual(rootVercel.redirects, webVercel.redirects);
  assert.deepEqual(rootVercel.rewrites, webVercel.rewrites);
  assert.equal(rootVercel.redirects[0].permanent, true);

  const globalRule = rootVercel.headers.find((h) => h.source === '/(.*)');
  const authRule = rootVercel.headers.find((h) => h.source === '/desktop-auth.html');
  assert.ok(globalRule, 'Missing /(.*) header rule');
  assert.ok(authRule, 'Missing /desktop-auth.html header rule');

  const toMap = (arr) => Object.fromEntries(arr.map((x) => [x.key, x.value]));
  const globalHeaders = toMap(globalRule.headers);
  const authHeaders = toMap(authRule.headers);

  for (const headers of [globalHeaders, authHeaders]) {
    assert.equal(headers['X-Frame-Options'], 'DENY');
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
    assert.ok(headers['Permissions-Policy']);
    assert.ok(headers['Content-Security-Policy'].includes("frame-ancestors 'none'"));
    assert.ok(headers['Content-Security-Policy'].includes("object-src 'none'"));
    assert.ok(!headers['Content-Security-Policy'].includes('upload.wikimedia.org'));
    assert.ok(!headers['Content-Security-Policy'].includes('gstatic.com'));
  }

  assert.equal(globalHeaders['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.ok(globalHeaders['Content-Security-Policy'].includes('upgrade-insecure-requests'));

  assert.equal(authHeaders['Referrer-Policy'], 'no-referrer');
  assert.equal(authHeaders['Cache-Control'], 'no-store');
  assert.ok(!authHeaders['Content-Security-Policy'].includes('upgrade-insecure-requests'));
  assert.ok(authHeaders['Content-Security-Policy'].includes("form-action 'none'"));
});

const FORBIDDEN_CDN_RE = /upload\.wikimedia\.org|gstatic\.com|11\.3\.1|firebasejs|unpkg|jsdelivr|cdnjs/i;
const CAPACITOR_STUB_FILES = new Set(['cordova.js', 'cordova_plugins.js']);

function collectRelativeFiles(dirPath, baseDir = dirPath) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectRelativeFiles(fullPath, baseDir));
    } else if (entry.isFile()) {
      files.push(path.relative(baseDir, fullPath).split(path.sep).join('/'));
    }
  }
  return files.sort();
}

function assertHtmlNoInlineOrCdn(label, html) {
  assert.ok(!/<style[\s>]/i.test(html), `${label} must not contain inline <style>`);
  const scriptMatches = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length > 0, `${label} must load external scripts`);
  for (const [, attrs, body] of scriptMatches) {
    assert.ok(/\bsrc\s*=/i.test(attrs), `${label} <script> must use src attribute`);
    assert.equal(body.trim(), '', `${label} <script> body must be empty`);
  }
  assert.equal(FORBIDDEN_CDN_RE.test(html), false, `${label} must not reference third-party CDN/logo URLs`);
}

test('P16: web/src/desktop-auth.js uses bundled Firebase Auth with zero external CDN/logo URLs', () => {
  const desktopAuthJsPath = path.join(WEB_DIR, 'src', 'desktop-auth.js');
  assert.equal(fs.existsSync(desktopAuthJsPath), true);
  const src = fs.readFileSync(desktopAuthJsPath, 'utf8');

  assert.equal(FORBIDDEN_CDN_RE.test(src), false, 'desktop-auth.js must not reference wikimedia/gstatic/CDNs');
  assert.equal(/https?:\/\//i.test(src), false, 'desktop-auth.js must not contain hardcoded http/https CDN URLs');
  assert.ok(src.includes("from 'firebase/app'"));
  assert.ok(src.includes("from 'firebase/auth'"));
});

test('P16: built web/dist/** assets have zero third-party CDN/logo strings and zero inline HTML scripts/styles', () => {
  const distDir = path.join(WEB_DIR, 'dist');
  assert.equal(fs.existsSync(distDir), true, 'web/dist/ must exist');

  const relFiles = collectRelativeFiles(distDir);
  const htmlFiles = relFiles.filter((f) => f.endsWith('.html'));
  const assetScanFiles = relFiles.filter((f) => /\.(html|js|css)$/i.test(f));

  assert.ok(htmlFiles.includes('index.html'), 'web/dist/index.html missing');
  assert.ok(htmlFiles.includes('desktop-auth.html'), 'web/dist/desktop-auth.html missing');
  assert.ok(assetScanFiles.some((f) => f.endsWith('.js')), 'web/dist/ must contain JS bundles');
  assert.ok(assetScanFiles.some((f) => f.endsWith('.css')), 'web/dist/ must contain CSS bundles');

  for (const relPath of assetScanFiles) {
    const content = fs.readFileSync(path.join(distDir, relPath), 'utf8');
    assert.equal(FORBIDDEN_CDN_RE.test(content), false, `web/dist/${relPath} contains forbidden CDN/logo string`);
    if (relPath.endsWith('.html')) {
      assertHtmlNoInlineOrCdn(`web/dist/${relPath}`, content);
    }
  }
});

test('P05 & P16: desktop/src-tauri/tauri.conf.json enforces strict CSP, withGlobalTauri=false, and zero CDN URLs', () => {
  const tauriConfPath = path.join(ROOT_DIR, 'desktop', 'src-tauri', 'tauri.conf.json');
  assert.equal(fs.existsSync(tauriConfPath), true);
  const raw = fs.readFileSync(tauriConfPath, 'utf8');
  assert.equal(FORBIDDEN_CDN_RE.test(raw), false, 'tauri.conf.json must not reference wikimedia/gstatic/CDNs');

  const conf = JSON.parse(raw);
  assert.equal(conf.build?.frontendDist, '../../web/dist');
  assert.equal(conf.app?.withGlobalTauri, false);

  const csp = conf.app?.security?.csp;
  assert.ok(csp && typeof csp === 'object' && !Array.isArray(csp), 'tauri.conf.json must define strict object CSP');
  assert.deepEqual(csp['default-src'], ["'none'"]);
  assert.deepEqual(csp['script-src'], ["'self'"]);
  assert.deepEqual(csp['style-src'], ["'self'"]);
  assert.deepEqual(csp['frame-src'], ["'none'"]);
  assert.deepEqual(csp['object-src'], ["'none'"]);
  assert.deepEqual(csp['base-uri'], ["'none'"]);
  assert.deepEqual(csp['form-action'], ["'none'"]);
  assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
});

test('P16: mobile/android/app/src/main/assets/public/ is freshly synced with web/dist/ and free of CDN/inline regressions', () => {
  const distDir = path.join(WEB_DIR, 'dist');
  const mobilePublicDir = path.join(ROOT_DIR, 'mobile', 'android', 'app', 'src', 'main', 'assets', 'public');
  assert.equal(fs.existsSync(distDir), true, 'web/dist/ must exist');
  assert.equal(fs.existsSync(mobilePublicDir), true, 'mobile/android/app/src/main/assets/public/ must exist');

  const distFiles = collectRelativeFiles(distDir);
  const mobileAllFiles = collectRelativeFiles(mobilePublicDir);
  const mobileSyncedFiles = mobileAllFiles.filter((f) => !CAPACITOR_STUB_FILES.has(f));

  assert.deepEqual(
    mobileSyncedFiles,
    distFiles,
    'mobile/android/app/src/main/assets/public/ file list does not match web/dist/ (stale Capacitor sync)'
  );

  for (const relPath of mobileAllFiles.filter((f) => /\.(html|js|css)$/i.test(f))) {
    const content = fs.readFileSync(path.join(mobilePublicDir, relPath), 'utf8');
    assert.equal(
      FORBIDDEN_CDN_RE.test(content),
      false,
      `mobile/android/app/src/main/assets/public/${relPath} contains forbidden CDN/logo string`
    );
    if (relPath.endsWith('.html')) {
      assertHtmlNoInlineOrCdn(`mobile/android/app/src/main/assets/public/${relPath}`, content);
    }
  }

  for (const relPath of distFiles) {
    const distBuf = fs.readFileSync(path.join(distDir, relPath));
    const mobileBuf = fs.readFileSync(path.join(mobilePublicDir, relPath));
    assert.equal(
      Buffer.compare(mobileBuf, distBuf),
      0,
      `mobile/android/app/src/main/assets/public/${relPath} content differs from web/dist/${relPath}`
    );
  }
});

test('P23: desktop/src-tauri/capabilities/default.json scopes core:default to main window without notification:default', () => {
  const capPath = path.join(ROOT_DIR, 'desktop', 'src-tauri', 'capabilities', 'default.json');
  assert.equal(fs.existsSync(capPath), true, 'capabilities/default.json must exist');

  const cap = JSON.parse(fs.readFileSync(capPath, 'utf8'));
  assert.deepEqual(cap.windows, ['main']);
  assert.deepEqual(cap.permissions, ['core:default']);
  assert.equal(cap.permissions.includes('notification:default'), false);
});

test('P25: web/dist/assets JS chunks stay under 500 kB, desktop-auth.html excludes Firestore, and chunk DAG is acyclic', () => {
  const distDir = path.join(WEB_DIR, 'dist');
  const assetsDir = path.join(distDir, 'assets');
  assert.equal(fs.existsSync(assetsDir), true, 'web/dist/assets/ must exist');

  const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js')).sort();
  assert.ok(jsFiles.length > 0, 'web/dist/assets/ must contain built JS chunks');

  const adjacency = new Map();
  for (const fileName of jsFiles) {
    const filePath = path.join(assetsDir, fileName);
    const stat = fs.statSync(filePath);
    assert.ok(
      stat.size < 500_000,
      `Chunk ${fileName} is ${stat.size} bytes (>= 500,000 byte Vite threshold)`
    );

    const code = fs.readFileSync(filePath, 'utf8');
    const deps = new Set();
    for (const match of code.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)) {
      deps.add(match[1]);
    }
    for (const match of code.matchAll(/import\(\s*["']\.\/([^"']+\.js)["']\s*\)/g)) {
      deps.add(match[1]);
    }
    adjacency.set(fileName, [...deps].filter((dep) => jsFiles.includes(dep)));
  }

  const desktopAuthHtml = fs.readFileSync(path.join(distDir, 'desktop-auth.html'), 'utf8');
  assert.equal(
    /firebase-firestore/i.test(desktopAuthHtml),
    false,
    'desktop-auth.html must not preload or reference firebase-firestore chunks'
  );

  // Also ensure the entry chunk referenced by desktop-auth.html does not transitively import firebase-firestore
  const desktopEntryMatches = [
    ...desktopAuthHtml.matchAll(/(?:src|href)=["']\/assets\/([^"']+\.js)["']/g),
  ].map((m) => m[1]);
  assert.ok(desktopEntryMatches.length > 0, 'desktop-auth.html must reference built JS assets');
  const seenFromDesktop = new Set();
  const stack = [...desktopEntryMatches];
  while (stack.length > 0) {
    const node = stack.pop();
    if (seenFromDesktop.has(node)) continue;
    seenFromDesktop.add(node);
    assert.equal(
      /firebase-firestore/i.test(node),
      false,
      `desktop-auth.html must not transitively depend on ${node}`
    );
    for (const dep of adjacency.get(node) || []) {
      stack.push(dep);
    }
  }

  // DFS 3-color cycle detection across all JS chunks
  const state = new Map(); // 0=unvisited, 1=visiting, 2=visited
  const hasCycle = (node) => {
    const s = state.get(node) || 0;
    if (s === 1) return true;
    if (s === 2) return false;
    state.set(node, 1);
    for (const dep of adjacency.get(node) || []) {
      if (hasCycle(dep)) return true;
    }
    state.set(node, 2);
    return false;
  };
  for (const fileName of jsFiles) {
    assert.equal(hasCycle(fileName), false, `Circular chunk import detected involving ${fileName}`);
  }
});

