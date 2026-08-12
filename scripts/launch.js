// Orchestrates a full local run: local MongoDB -> backend API -> (optional)
// analyzer seed -> frontend dev server. Ctrl+C tears everything down cleanly.
//
// Usage:
//   node scripts/launch.js              # full run, seeds fresh data
//   node scripts/launch.js --skip-seed  # skip the analyzer (reuse existing data)
import { spawn, execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const BACKEND_DIR = path.join(ROOT, 'backend');
const ANALYZER_DIR = path.join(ROOT, 'analyzer');

const SKIP_SEED = process.argv.includes('--skip-seed');
const BACKEND_PORT = process.env.PORT || '3001';

const children = [];

function log(label, msg) {
  console.log(`[${label}] ${msg}`);
}

function spawnTracked(label, command, args, opts) {
  // stdio: 'inherit' leaves proc.stdout/stderr as null, which breaks
  // waitForLog's ability to watch for a readiness line - pipe instead and
  // forward the output ourselves so we get both live output and the ability
  // to inspect it.
  const proc = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  proc.stdout.on('data', (chunk) => process.stdout.write(`[${label}] ${chunk}`));
  proc.stderr.on('data', (chunk) => process.stderr.write(`[${label}] ${chunk}`));
  children.push({ label, proc });
  proc.on('exit', (code, signal) => {
    if (!shuttingDown) {
      log(label, `exited unexpectedly (code=${code} signal=${signal})`);
    }
  });
  return proc;
}

function waitForLog(proc, pattern, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: timed out waiting for readiness`)), timeoutMs);
    const onData = (chunk) => {
      if (pattern.test(chunk.toString())) {
        clearTimeout(timer);
        proc.stdout.off('data', onData);
        resolve();
      }
    };
    proc.stdout.on('data', onData);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`${label}: process exited early (code=${code})`));
    });
  });
}

function waitForHttp(url, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      http.get(url, (res) => {
        res.resume();
        resolve();
      }).on('error', () => {
        if (Date.now() > deadline) {
          reject(new Error(`${label}: timed out waiting for ${url}`));
        } else {
          setTimeout(attempt, 500);
        }
      });
    };
    attempt();
  });
}

function runToCompletion(label, command, args, opts) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, { stdio: 'inherit', ...opts });
    proc.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${label}: exited with code ${code}`));
    });
    proc.on('error', reject);
  });
}

let shuttingDown = false;

function killTree(pid) {
  if (process.platform === 'win32') {
    try { execSync(`taskkill /pid ${pid} /T /F`, { stdio: 'ignore' }); } catch { /* already dead */ }
  } else {
    try { process.kill(-pid, 'SIGTERM'); } catch { /* already dead */ }
  }
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\nShutting down...');
  for (const { label, proc } of children.reverse()) {
    log(label, 'stopping');
    if (proc.pid) killTree(proc.pid);
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

async function main() {
  log('mongo', 'starting local MongoDB...');
  const mongo = spawnTracked('mongo', 'node', ['scripts/start-local-mongo.js'], { cwd: BACKEND_DIR });
  await waitForLog(mongo, /MONGO_READY/, 60000, 'mongo');
  log('mongo', 'ready');

  log('backend', 'starting API server...');
  spawnTracked('backend', 'node', ['server.js'], { cwd: BACKEND_DIR });
  await waitForHttp(`http://localhost:${BACKEND_PORT}/api/health`, 30000, 'backend');
  log('backend', `ready on port ${BACKEND_PORT}`);

  if (SKIP_SEED) {
    log('analyzer', 'skipped (--skip-seed)');
  } else {
    log('analyzer', 'fetching + analyzing articles (this can take a few minutes)...');
    try {
      await runToCompletion('analyzer', 'python', ['-u', 'analyzer.py'], { cwd: ANALYZER_DIR });
      log('analyzer', 'done seeding data');
    } catch (err) {
      log('analyzer', `failed (${err.message}) - continuing with whatever data exists`);
    }
  }

  log('frontend', 'starting dev server...');
  spawnTracked('frontend', 'npm', ['run', 'dev'], { cwd: ROOT, shell: process.platform === 'win32' });

  log('launch', 'all services started. Press Ctrl+C to stop everything.');
}

main().catch((err) => {
  console.error(err);
  shutdown();
});
