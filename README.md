# Political Bias Analyzer

Fetches political news from GNews, The Guardian, and the NYT Archive API, scores each article for sentiment and political-lean bias, and serves the results through a dashboard.

## Structure

```
.
├── analyzer/           # Python: fetches + analyzes articles, syncs to backend
│   ├── analyzer.py
│   └── requirements.txt
├── backend/            # Node/Express API + MongoDB models
│   ├── server.js
│   └── scripts/start-local-mongo.js   # disposable local Mongo for dev
├── App.jsx, main.jsx,  # React/Vite frontend dashboard (repo root)
├── index.html, vite.config.js, ...
└── .env                # shared config for all three (see below)
```

## Setup

1. Copy your API keys into the root `.env` (see comments in the file for where to get free keys for GNews, NYT, and Guardian).
2. Install each piece's dependencies:
   ```bash
   npm install                 # frontend (repo root)
   cd backend && npm install   # backend
   pip install -r analyzer/requirements.txt   # analyzer
   ```

## Running

```bash
# 1. MongoDB (use a real MongoDB/Atlas URI in .env for anything persistent;
#    this spins up a throwaway local instance for dev/testing)
node backend/scripts/start-local-mongo.js

# 2. Backend API
node backend/server.js

# 3. Frontend dashboard
npm run dev

# 4. Fetch + analyze articles (run whenever you want fresh data)
python analyzer/analyzer.py
```
