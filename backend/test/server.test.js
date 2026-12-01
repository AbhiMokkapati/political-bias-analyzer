// Regression tests for the issues found in the correctness audit. They drive
// the real Express app against a disposable in-memory MongoDB (no network, no
// real API keys). Run with: npm test (from backend/)
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const INTERNAL_KEY = 'test-internal-key';
const FAKE_GNEWS_KEY = 'FAKE_GNEWS_SECRET_DO_NOT_LEAK';

let mongod;
let server;
let base;
let Article;
let axios;

before(async () => {
  mongod = await MongoMemoryServer.create();
  // dotenv never overrides variables that are already set, so these win over
  // whatever a developer has in the repo-root .env.
  process.env.MONGODB_URI = mongod.getUri('audit-test');
  process.env.INTERNAL_API_KEY = INTERNAL_KEY;
  process.env.GNEWS_API_KEY = FAKE_GNEWS_KEY;

  const mod = require('../server.js');
  Article = mod.Article;
  axios = require('axios');
  server = mod.app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;

  const mongoose = require('mongoose');
  while (mongoose.connection.readyState !== 1) {
    await new Promise((r) => setTimeout(r, 50));
  }
});

after(async () => {
  // Not calling mongoose.disconnect(): server.js reconnects on every
  // 'disconnected' event, which would keep the process alive. The test script
  // runs with --test-force-exit instead.
  await new Promise((resolve) => server.close(resolve));
  await mongod.stop();
});

beforeEach(async () => {
  await Article.deleteMany({});
});

function article(overrides = {}) {
  return {
    title: 'Senate passes a bill',
    url: `http://example.test/${Math.random().toString(36).slice(2)}`,
    publishedAt: '2026-10-04T10:00:00Z',
    source: { name: 'The Guardian' },
    sentiment: { overall: 'neutral' },
    bias: { direction: 'liberal', strength: 0.5, liberalScore: 2, conservativeScore: 0 },
    ...overrides
  };
}

async function post(body, key = INTERNAL_KEY) {
  return fetch(`${base}/articles/analyzed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

test('rejects an article sync without the internal key', async () => {
  const res = await post(article(), null);
  assert.equal(res.status, 401);
  assert.equal(await Article.countDocuments(), 0);
});

test('GNews proxy routes require the internal key', async () => {
  for (const route of ['/fetch/search', '/fetch/headlines']) {
    const res = await fetch(`${base}${route}`);
    assert.equal(res.status, 401, route);
  }
});

test('article with an empty/invalid publishedAt is a 400, not a 500', async () => {
  for (const publishedAt of ['', 'not-a-date', undefined]) {
    const res = await post(article({ publishedAt }));
    assert.equal(res.status, 400, `publishedAt=${publishedAt}`);
  }
});

test('NYT-style +0000 timestamps are accepted', async () => {
  const res = await post(article({ publishedAt: '2026-09-30T12:00:00+0000' }));
  assert.equal(res.status, 201);
});

test('article url/title must be strings (no operator objects)', async () => {
  const res = await post(article({ url: { $ne: null } }));
  assert.equal(res.status, 400);
});

test('malformed JSON gets a JSON 400 with no stack trace or file path', async () => {
  const res = await post('{bad');
  assert.equal(res.status, 400);
  assert.match(res.headers.get('content-type'), /application\/json/);
  const text = await res.text();
  assert.doesNotMatch(text, /node_modules|\.js:\d+|SyntaxError/);
});

test('unknown routes get a JSON 404, not Express\'s HTML page', async () => {
  const res = await fetch(`${base}/does-not-exist`);
  assert.equal(res.status, 404);
  assert.match(res.headers.get('content-type'), /application\/json/);
});

test('query-operator injection on public filters is rejected', async () => {
  await post(article({ source: { name: 'The Guardian' } }));
  await post(article({ source: { name: 'NYT' } }));
  // Before the fix, source[$ne]=zzz returned every article (operator injected).
  for (const qs of ['source[$ne]=zzz', 'source[$regex]=^Guard', 'biasDirection[$ne]=liberal', 'sentiment[$ne]=x', 'search[$ne]=x', 'search=a&search=b']) {
    const res = await fetch(`${base}/articles?${qs}`);
    assert.equal(res.status, 400, qs);
  }
});

test('plain-string filters still work', async () => {
  await post(article({ source: { name: 'The Guardian' } }));
  await post(article({ source: { name: 'NYT' } }));
  const res = await fetch(`${base}/articles?source=NYT`);
  const body = await res.json();
  assert.equal(body.total, 1);
});

test('invalid startDate/endDate is a 400, not a 500', async () => {
  for (const qs of ['startDate=garbage', 'endDate=garbage']) {
    const res = await fetch(`${base}/articles?${qs}`);
    assert.equal(res.status, 400, qs);
  }
});

test('dashboard tolerates a non-numeric or huge days param', async () => {
  for (const days of ['abc', '', '-5', '0', '100000000']) {
    const res = await fetch(`${base}/stats/dashboard?days=${days}`);
    assert.equal(res.status, 200, `days=${days}`);
  }
});

test('an unexpected sentiment/direction value never produces NaN counts', async () => {
  await post(article({ sentiment: { overall: 'sarcastic' }, bias: { direction: 'weird', strength: 0.5 } }));
  await post(article());
  const res = await fetch(`${base}/stats/dashboard?days=7`);
  const { data } = await res.json();
  for (const group of [data.sentimentBreakdown, data.biasBreakdown]) {
    for (const [key, value] of Object.entries(group)) {
      assert.ok(Number.isFinite(value), `${key} is ${value}`);
    }
  }
  assert.ok(Number.isFinite(data.avgBiasScore));
});

test('upstream GNews failure never writes the API key to the logs or response', async () => {
  const original = axios.get;
  const logged = [];
  const originalError = console.error;
  axios.get = async () => {
    // Shape of a real AxiosError: the request config (with the apikey query
    // param) hangs off the error object.
    throw Object.assign(new Error('Request failed with status code 401'), {
      config: { params: { apikey: FAKE_GNEWS_KEY }, url: 'https://gnews.io/api/v4/search' },
      response: { status: 401 }
    });
  };
  console.error = (...args) => logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a, Object.getOwnPropertyNames(a ?? {})))).join(' '));
  try {
    const res = await fetch(`${base}/fetch/search`, { headers: { 'x-api-key': INTERNAL_KEY } });
    assert.equal(res.status, 500);
    assert.doesNotMatch(await res.text(), new RegExp(FAKE_GNEWS_KEY));
  } finally {
    axios.get = original;
    console.error = originalError;
  }
  assert.ok(logged.length > 0, 'expected the failure to be logged');
  assert.doesNotMatch(logged.join('\n'), new RegExp(FAKE_GNEWS_KEY));
});

test('rate limiting is per client behind a proxy (X-Forwarded-For), not one global bucket', async () => {
  const remaining = async (ip) => {
    const res = await fetch(`${base}/health`, { headers: { 'x-forwarded-for': ip } });
    return Number(res.headers.get('ratelimit-remaining'));
  };
  const a1 = await remaining('203.0.113.10');
  const a2 = await remaining('203.0.113.10');
  const b1 = await remaining('203.0.113.99');
  assert.equal(a2, a1 - 1);
  // Before `trust proxy` was set, every request shared the proxy's IP, so
  // client B's first request continued A's countdown instead of starting fresh.
  assert.equal(b1, a1);
});

// Role matrix (anonymous vs internal-key holder). Driven by the app's actual
// route table, so a newly added route that forgets requireInternalKey fails
// here until it is either protected or deliberately added to PUBLIC_ROUTES.
const PUBLIC_ROUTES = new Set([
  'GET /api/articles',
  'GET /api/articles/:id',
  'GET /api/stats/dashboard',
  'GET /api/stats/sources',
  'POST /api/stats/update', // intentionally public: the dashboard's Refresh button
  'GET /api/health'
]);

test('every route not on the public allow-list rejects anonymous callers', async () => {
  const { app } = require('../server.js');
  const routes = [];
  for (const layer of app._router.stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      routes.push({ method: method.toUpperCase(), path: layer.route.path });
    }
  }
  assert.ok(routes.length >= 8, `expected to discover the app's routes, found ${routes.length}`);

  const unprotected = [];
  for (const { method, path } of routes) {
    if (PUBLIC_ROUTES.has(`${method} ${path}`)) continue;
    const url = `http://127.0.0.1:${server.address().port}${path.replace(/:\w+/g, 'x')}`;
    const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
    if (res.status !== 401) unprotected.push(`${method} ${path} -> ${res.status}`);
  }
  assert.deepEqual(unprotected, []);
});

test('production refuses to boot without INTERNAL_API_KEY; development still boots', () => {
  const run = (nodeEnv) => spawnSync(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    // An empty string counts as "set" to dotenv, so the repo-root .env cannot
    // supply a key behind our back.
    env: { ...process.env, NODE_ENV: nodeEnv, INTERNAL_API_KEY: '', PORT: '0', MONGODB_URI: 'mongodb://127.0.0.1:1/none' },
    encoding: 'utf8',
    timeout: 2500
  });
  const prod = run('production');
  assert.equal(prod.status, 1);
  assert.match(prod.stderr, /Refusing to start/);
  // Development: the process keeps running (spawnSync kills it at the timeout).
  const dev = run('development');
  assert.notEqual(dev.status, 1);
  assert.match(dev.stdout + dev.stderr, /UNAUTHENTICATED/);
});
