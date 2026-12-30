import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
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

test('P10: root vercel.json and web/vercel.json have aligned security headers, no secondary redirect, and rewrites', () => {
  const rootVercelRaw = fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8');
  const webVercelRaw = fs.readFileSync(path.join(WEB_DIR, 'vercel.json'), 'utf8');
  const appInitJs = fs.readFileSync(path.join(WEB_DIR, 'public', 'app-init.js'), 'utf8');

  assert.equal(rootVercelRaw.includes('aio-calander-mk2.vercel.app'), false, 'root vercel.json must not reference secondary domain');
  assert.equal(webVercelRaw.includes('aio-calander-mk2.vercel.app'), false, 'web/vercel.json must not reference secondary domain');
  assert.equal(appInitJs.includes('aio-calander-mk2.vercel.app'), false, 'app-init.js must not reference secondary domain');
  assert.equal(appInitJs.includes('window.location.replace'), false, 'app-init.js must not perform host redirect');
  assert.ok(appInitJs.includes("localStorage.getItem('aio-theme')"), 'app-init.js must keep dark-theme init');

  const rootVercel = JSON.parse(rootVercelRaw);
  const webVercel = JSON.parse(webVercelRaw);

  assert.deepEqual(rootVercel.headers, webVercel.headers);
  assert.equal(rootVercel.redirects, undefined, 'root vercel.json must not define redirects');
  assert.equal(webVercel.redirects, undefined, 'web/vercel.json must not define redirects');
  assert.deepEqual(rootVercel.rewrites, webVercel.rewrites);

  const globalRules = rootVercel.headers.filter((h) => h.source === '/(.*)');
  const authRules = rootVercel.headers.filter((h) => h.source === '/desktop-auth.html');
  assert.equal(globalRules.length, 1, 'Expected exactly one /(.*) header rule');
  assert.equal(authRules.length, 1, 'Expected exactly one /desktop-auth.html header rule');
  const globalRule = globalRules[0];
  const authRule = authRules[0];

  for (const rule of rootVercel.headers) {
    const seen = new Set();
    for (const entry of rule.headers) {
      const lower = entry.key.toLowerCase();
      assert.equal(seen.has(lower), false, `Duplicate header ${entry.key} in rule ${rule.source}`);
      seen.add(lower);
      if (rule.source !== '/desktop-auth.html') {
        assert.notEqual(lower, 'x-robots-tag', `Unexpected X-Robots-Tag in rule ${rule.source}`);
      }
    }
  }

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
  assert.equal(globalHeaders['X-Robots-Tag'], undefined);
  assert.ok(globalHeaders['Content-Security-Policy'].includes('upgrade-insecure-requests'));

  assert.equal(authHeaders['Referrer-Policy'], 'no-referrer');
  assert.equal(authHeaders['Cache-Control'], 'no-store');
  assert.equal(authHeaders['X-Robots-Tag'], 'noindex, nofollow');
  assert.ok(!authHeaders['Content-Security-Policy'].includes('upgrade-insecure-requests'));
  assert.ok(authHeaders['Content-Security-Policy'].includes("form-action 'none'"));
});

test('Crawler hygiene: web/public/robots.txt and web/dist/robots.txt allow / and disallow /desktop-auth.html', () => {
  const publicRobotsPath = path.join(WEB_DIR, 'public', 'robots.txt');
  const distRobotsPath = path.join(WEB_DIR, 'dist', 'robots.txt');

  assert.equal(fs.existsSync(publicRobotsPath), true, 'web/public/robots.txt must exist');
  assert.equal(fs.existsSync(distRobotsPath), true, 'web/dist/robots.txt must exist');

  const publicBuf = fs.readFileSync(publicRobotsPath);
  const distBuf = fs.readFileSync(distRobotsPath);
  assert.equal(Buffer.compare(distBuf, publicBuf), 0, 'web/dist/robots.txt must match web/public/robots.txt byte-for-byte');
  assert.equal(publicBuf.length >= 3 && publicBuf[0] === 0xef && publicBuf[1] === 0xbb && publicBuf[2] === 0xbf, false, 'web/public/robots.txt must not start with a UTF-8 BOM');

  const gscFile = 'googlef402d0277e947e89.html';
  const publicGscPath = path.join(WEB_DIR, 'public', gscFile);
  const distGscPath = path.join(WEB_DIR, 'dist', gscFile);
  assert.equal(fs.existsSync(publicGscPath), true, `web/public/${gscFile} must exist`);
  assert.equal(fs.existsSync(distGscPath), true, `web/dist/${gscFile} must exist`);
  assert.equal(fs.readFileSync(publicGscPath, 'utf8'), `google-site-verification: ${gscFile}`);
  assert.equal(Buffer.compare(fs.readFileSync(distGscPath), fs.readFileSync(publicGscPath)), 0);

  const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
  assert.ok(
    indexHtml.includes('<meta name="google-site-verification" content="lsGG3MJ_Bk7pJdcfsMMz-bjEO5GylLfG9E0PkbS4ut0" />'),
    'web/index.html must include Google Search Console verification meta tag'
  );

  const publicContent = publicBuf.toString('utf8');
  const lines = publicContent
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);

  // Minimal RFC 9309 group parser: reject directives before any User-agent line.
  const groups = new Map();
  let currentAgents = [];
  let sawRuleInGroup = false;
  for (const line of lines) {
    const colonIdx = line.indexOf(':');
    assert.ok(colonIdx > 0, `Invalid robots.txt line: ${line}`);
    const field = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();
    if (field === 'user-agent') {
      if (sawRuleInGroup) {
        currentAgents = [];
        sawRuleInGroup = false;
      }
      assert.ok(value.length > 0, 'User-agent value must not be empty');
      currentAgents.push(value);
      if (!groups.has(value)) groups.set(value, []);
    } else {
      assert.ok(currentAgents.length > 0, `Directive "${line}" appears before any User-agent line`);
      sawRuleInGroup = true;
      for (const agent of currentAgents) {
        groups.get(agent).push({ field, value });
      }
    }
  }

  assert.ok(groups.has('*'), 'robots.txt must define a User-agent: * group');
  const wildcardRules = groups.get('*');
  assert.ok(
    wildcardRules.some((r) => r.field === 'allow' && r.value === '/'),
    'User-agent: * must include Allow: /'
  );
  assert.ok(
    wildcardRules.some((r) => r.field === 'disallow' && r.value === '/desktop-auth.html'),
    'User-agent: * must include Disallow: /desktop-auth.html'
  );
  assert.equal(
    wildcardRules.some((r) => r.field === 'disallow' && (r.value === '/' || r.value === '/*' || r.value === '/index.html')),
    false,
    'User-agent: * must not block the entire site'
  );

  // Verify RFC 9309 longest-match-wins evaluation (with Allow winning ties).
  const isAllowed = (urlPath) => {
    let bestLen = -1;
    let allowed = true;
    for (const rule of wildcardRules) {
      if ((rule.field !== 'allow' && rule.field !== 'disallow') || rule.value === '') continue;
      if (urlPath.startsWith(rule.value)) {
        const len = rule.value.length;
        if (len > bestLen || (len === bestLen && rule.field === 'allow')) {
          bestLen = len;
          allowed = rule.field === 'allow';
        }
      }
    }
    return allowed;
  };

  assert.equal(isAllowed('/'), true);
  assert.equal(isAllowed('/index.html'), true);
  assert.equal(isAllowed('/about.html'), true);
  assert.equal(isAllowed('/privacy.html'), true);
  assert.equal(isAllowed('/favicon.svg'), true);
  assert.equal(isAllowed('/desktop-auth.html'), false);
  assert.equal(isAllowed('/desktop-auth.html?port=1234&state=abc'), false);
});

test('Public info pages: privacy.html, about.html, and info-page.css are CSP-compliant, synced to dist, and linked cleanly', () => {
  const distDir = path.join(WEB_DIR, 'dist');
  const publicDir = path.join(WEB_DIR, 'public');
  const staticAssets = ['about.html', 'privacy.html', 'info-page.css', 'app-init.js'];

  for (const name of staticAssets) {
    const pubPath = path.join(publicDir, name);
    const distPath = path.join(distDir, name);
    assert.equal(fs.existsSync(pubPath), true, `web/public/${name} must exist`);
    assert.equal(fs.existsSync(distPath), true, `web/dist/${name} must exist`);
    assert.equal(
      Buffer.compare(fs.readFileSync(distPath), fs.readFileSync(pubPath)),
      0,
      `web/dist/${name} must match web/public/${name} byte-for-byte`
    );
  }

  const aboutHtml = fs.readFileSync(path.join(publicDir, 'about.html'), 'utf8');
  const privacyHtml = fs.readFileSync(path.join(publicDir, 'privacy.html'), 'utf8');
  const infoCss = fs.readFileSync(path.join(publicDir, 'info-page.css'), 'utf8');

  assert.equal(FORBIDDEN_CDN_RE.test(infoCss), false, 'info-page.css must not reference third-party CDNs');
  assert.equal(infoCss.includes('aio-calander-mk2.vercel.app'), false);

  // Ensure explicit light mode is never overridden by OS dark prefers-color-scheme,
  // and dark OS preference applies to both vars and brand-link when JS is disabled.
  assert.equal(/@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{\s*:root\s*\{/i.test(infoCss), false, 'info-page.css must not unconditionally override :root under prefers-color-scheme: dark');
  assert.ok(infoCss.includes(':root:not(.light)'), 'info-page.css must scope prefers-color-scheme: dark variables to :root:not(.light)');
  assert.ok(infoCss.includes('html:not(.light) .brand-link'), 'info-page.css must scope dark brand-link gradient for no-JS dark OS');
  assert.ok(infoCss.includes('html.light'), 'info-page.css must explicitly define html.light tokens and color-scheme');
  assert.ok(infoCss.includes('html.dark'), 'info-page.css must explicitly define html.dark tokens and color-scheme');

  // Verify app-init.js behavior for dark default, explicit light, and throwing storage.
  const appInitJs = fs.readFileSync(path.join(publicDir, 'app-init.js'), 'utf8');
  const runAppInit = (getItemImpl) => {
    const classes = new Set();
    const sandbox = {
      localStorage: { getItem: getItemImpl },
      document: { documentElement: { classList: { add: (c) => classes.add(c) } } },
      console: { warn: () => {} },
    };
    vm.runInNewContext(appInitJs, sandbox);
    return classes;
  };
  assert.deepEqual([...runAppInit(() => null)], ['dark']);
  assert.deepEqual([...runAppInit(() => 'dark')], ['dark']);
  assert.deepEqual([...runAppInit(() => 'light')], ['light']);
  assert.deepEqual([...runAppInit(() => { throw new Error('blocked'); })], []);

  for (const [name, html] of [['about.html', aboutHtml], ['privacy.html', privacyHtml]]) {
    assertHtmlNoInlineOrCdn(`web/public/${name}`, html);
    assert.ok(html.includes('href="/info-page.css"'), `${name} must load /info-page.css`);
    assert.ok(html.includes('<script src="/app-init.js"></script>'), `${name} must load /app-init.js`);
    assert.ok(html.includes('href="/"'), `${name} must link back to /`);
    assert.ok(html.includes('href="https://github.com/devesh-chavda/AIO-Calender-MK2"'), `${name} must link to GitHub repo`);
    assert.equal(html.includes('aio-calander-mk2.vercel.app'), false, `${name} must not reference secondary domain`);
    assert.equal(/@gmail\.com/i.test(html), false, `${name} must not expose personal email addresses`);
    assert.equal(/\sstyle\s*=/i.test(html), false, `${name} must not contain inline style attributes`);
  }
  assert.ok(aboutHtml.includes('href="/privacy.html"'), 'about.html must link to /privacy.html');
  assert.ok(privacyHtml.includes('href="/about.html"'), 'privacy.html must link to /about.html');

  const appJsx = fs.readFileSync(path.join(WEB_DIR, 'src', 'App.jsx'), 'utf8');
  assert.ok(appJsx.includes('href="/about.html"'), 'App.jsx login card must link to /about.html');
  assert.ok(appJsx.includes('href="/privacy.html"'), 'App.jsx login card must link to /privacy.html');
  assert.ok(appJsx.includes('href="https://github.com/devesh-chavda/AIO-Calender-MK2"'), 'App.jsx login card must link to GitHub repo');

  const desktopAuthHtml = fs.readFileSync(path.join(WEB_DIR, 'desktop-auth.html'), 'utf8');
  assert.ok(
    /<a\b[^>]*href="\/privacy\.html"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>/i.test(desktopAuthHtml),
    'desktop-auth.html footer Privacy link must open in a new tab with rel="noopener noreferrer" to preserve active OAuth query params'
  );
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
  const baseName = path.basename(label);
  const isGscVerificationFile =
    /^google[0-9a-f]{16}\.html$/.test(baseName) &&
    html.trim() === `google-site-verification: ${baseName}`;
  if (!isGscVerificationFile) {
    assert.ok(scriptMatches.length > 0, `${label} must load external scripts`);
  }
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

