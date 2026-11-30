# Political Bias Analyzer

Fetches political news from GNews, The Guardian, and the NYT Archive API, scores each article for sentiment and political-lean bias, and serves the results through a dashboard.

## Structure

```
.
├── analyzer/           # Python: fetches + analyzes articles, syncs to backend
│   ├── analyzer.py
│   ├── relevance.py    # drops non-political articles before analysis
│   ├── tests/
│   └── requirements.txt
├── backend/            # Node/Express API + MongoDB models
│   ├── server.js
│   └── scripts/start-local-mongo.js   # disposable local Mongo for dev
├── App.jsx, main.jsx,  # React/Vite frontend dashboard (repo root)
├── index.html, vite.config.js, ...
├── scripts/launch.js   # one-shot local orchestrator (npm run launch)
├── .github/workflows/  # scheduled analyzer run (production)
├── vercel.json          # frontend deploy config
├── render.yaml          # backend deploy config
├── .env.example         # template - copy to .env
└── .env                 # shared config for all three (gitignored)
```

## Setup

1. Copy `.env.example` to `.env` and fill in your API keys (see comments in the file for where to get free keys for GNews, NYT, and Guardian).
2. Install each piece's dependencies:
   ```bash
   npm install                 # frontend (repo root)
   cd backend && npm install   # backend
   pip install -r analyzer/requirements.txt   # analyzer
   ```

## Running locally

The easiest way is the one-shot launcher, which starts a disposable local Mongo, the backend, seeds fresh data via the analyzer, and starts the frontend:

```bash
npm run launch          # full run, seeds fresh data
npm run launch:fast     # skip the analyzer, reuse whatever data already exists
```

Or run each piece by hand:

```bash
node backend/scripts/start-local-mongo.js   # throwaway local Mongo (dev only)
node backend/server.js                      # backend API
npm run dev                                 # frontend dashboard
python analyzer/analyzer.py                 # fetch + analyze articles
```

## Testing

CI (`.github/workflows/ci.yml`) runs all of this on every push and pull request.

```bash
npm run lint && npm test              # frontend: lint, contrast/design tokens, charts, build guard, security headers
cd backend && npm test                # API, against a disposable in-memory MongoDB
pip install -r analyzer/requirements-test.txt && pytest analyzer/tests   # analyzer (model is stubbed)
```

UI conventions (palette, type, spacing, structure rules) are documented in [DESIGN.md](DESIGN.md).

## Deploying

Recommended stack: **MongoDB Atlas** (free tier) for the database, **Vercel** for the frontend, **Render** for the backend, and a **GitHub Actions cron job** to refresh data on a schedule (the analyzer is too heavy/slow for Vercel's serverless functions). Config files for all four are already in the repo (`render.yaml`, `vercel.json`, `.github/workflows/run-analyzer.yml`) - what's left is account-side setup:

1. **MongoDB Atlas**: create a free cluster at [mongodb.com/cloud/atlas](https://www.mongodb.com/cloud/atlas), create a database user, allow network access from anywhere (0.0.0.0/0, since Render's IPs aren't static on the free tier), and copy the connection string.
2. **Render**: create a new Blueprint from this repo (Render auto-detects `render.yaml`). When prompted, set `MONGODB_URI` (from step 1), `FRONTEND_URL` (your Vercel URL from step 3, can add after), and `INTERNAL_API_KEY` (a random secret - generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) as env vars. Note the resulting backend URL.
3. **Vercel**: import this repo as a project (it auto-detects `vercel.json`). Set the env var `VITE_API_URL` to `https://<your-render-url>/api` for the **Production** environment - a production deploy fails the build if it's missing (previews and local builds only warn). `vercel.json` also sets security headers; its Content-Security-Policy `connect-src` lists the backend origin, so if you change the Render URL, update it there too (`npm test` checks the list).
4. Go back to Render and set `FRONTEND_URL` to your Vercel URL, so the backend's CORS allow-list accepts it.
5. **GitHub Actions**: in the repo's Settings → Secrets and variables → Actions, add `GNEWS_API_KEY`, `NYT_API_KEY`, `GUARDIAN_API_KEY`, `BACKEND_URL` (step 2, no trailing `/api`), and `INTERNAL_API_KEY` (the same value you set on Render in step 2 - without it, every sync is rejected with 401, the run fails, and the dashboard never updates). The analyzer writes through the backend, so it does not need `MONGODB_URI`. The `run-analyzer` workflow will then refresh data every 6 hours automatically (or trigger it manually from the Actions tab).
