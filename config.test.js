import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkApiUrl } from './buildGuard.js';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

// --- API URL build guard ---------------------------------------------------
test('a Vercel production build without VITE_API_URL fails', () => {
  const result = checkApiUrl({ mode: 'production', apiUrl: undefined, vercelEnv: 'production' });
  assert.equal(result.ok, false);
  assert.match(result.message, /VITE_API_URL/);
});

test('previews, local and CI builds only warn', () => {
  for (const vercelEnv of ['preview', 'development', undefined]) {
    const result = checkApiUrl({ mode: 'production', apiUrl: '', vercelEnv });
    assert.equal(result.ok, true, `vercelEnv=${vercelEnv}`);
    assert.match(result.warning, /localhost/);
  }
});

test('a configured API URL, or a dev-mode build, is never flagged', () => {
  assert.deepEqual(checkApiUrl({ mode: 'production', apiUrl: 'https://api.example/api', vercelEnv: 'production' }), { ok: true });
  assert.deepEqual(checkApiUrl({ mode: 'development', apiUrl: undefined, vercelEnv: undefined }), { ok: true });
});

// --- Security headers (vercel.json) ------------------------------------------
const headers = Object.fromEntries(
  JSON.parse(read('./vercel.json')).headers
    .find((h) => h.source === '/(.*)').headers
    .map((h) => [h.key, h.value])
);

test('security headers are set for every route', () => {
  for (const key of ['Content-Security-Policy', 'X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'Permissions-Policy']) {
    assert.ok(headers[key], `${key} missing`);
  }
});

test('CSP blocks inline/eval scripts, embedding and plugins', () => {
  const csp = headers['Content-Security-Policy'];
  const directive = (name) => csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) || '';
  assert.doesNotMatch(directive('script-src'), /unsafe-inline|unsafe-eval|\*/);
  assert.match(directive('frame-ancestors'), /'none'/);
  assert.match(directive('object-src'), /'none'/);
  assert.match(directive('default-src'), /'self'/);
});

test('CSP lets the app reach exactly what it uses', () => {
  const csp = headers['Content-Security-Policy'];
  // The deployed backend (render.yaml service) and Google Fonts (index.html).
  assert.match(csp, /connect-src[^;]*https:\/\/political-bias-backend\.onrender\.com/);
  assert.match(csp, /style-src[^;]*https:\/\/fonts\.googleapis\.com/);
  assert.match(csp, /font-src[^;]*https:\/\/fonts\.gstatic\.com/);
  assert.doesNotMatch(csp, /connect-src[^;]*\*/);
});

test('index.html loads no scripts or styles from origins the CSP does not allow', () => {
  const html = read('./index.html');
  const external = [...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map((m) => new URL(m[1]).origin);
  const allowed = new Set(['https://fonts.googleapis.com', 'https://fonts.gstatic.com', 'https://political-bias-analyzer.vercel.app']);
  for (const origin of external) assert.ok(allowed.has(origin), `unexpected external origin ${origin}`);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'inline <script> would be blocked by the CSP');
});

test('social preview image is an absolute PNG URL', () => {
  const html = read('./index.html');
  for (const tag of ['og:image', 'twitter:image']) {
    const match = html.match(new RegExp(`(?:property|name)="${tag}" content="([^"]+)"`));
    assert.ok(match, `${tag} missing`);
    assert.match(match[1], /^https:\/\/.+\.(png|jpe?g)$/);
  }
});
