const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const axios = require('axios');
const path = require('path');
// Shared .env lives at the repo root (also read by the analyzer/ Python
// pipeline and the frontend), not inside backend/ - point dotenv at it
// explicitly so this works regardless of the process's cwd.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const app = express();

// The backend runs behind a single reverse proxy (Render). Without this,
// req.ip is the proxy's address for every request, so the global rate limiter
// below would put all visitors (and the analyzer) in one shared bucket.
app.set('trust proxy', 1);

app.use(helmet());
app.disable('x-powered-by');

// Middleware
// FRONTEND_URL is a comma-separated allow-list (e.g. your Vercel deployment
// URL). Falls back to common local dev ports when unset.
const allowedOrigins = (process.env.FRONTEND_URL || 'http://localhost:3000,http://localhost:5173')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    // Allow non-browser requests (curl, server-to-server, the analyzer) which
    // don't send an Origin header at all.
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error(`Origin ${origin} not allowed by CORS`));
    }
  }
}));
app.use(express.json({ limit: '2mb' }));

// Applies to every route. Read-heavy dashboard usage from a single browser
// session stays well under this; it's here to blunt scraping/abuse.
app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false
}));

// ============================================
// Internal auth (analyzer -> backend sync, admin-ish routes)
// ============================================
// These routes are meant to be called by the Python analyzer / operator, not
// the public dashboard. Without this, anyone who finds the backend URL could
// POST fabricated "analyzed" articles (polluting the dataset the dashboard
// shows) or spam GNews search through the server using our API key/quota.
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY;
if (!INTERNAL_API_KEY) {
  // Fail closed in production: with no key the protected routes are open to
  // anyone (forged articles, spent GNews quota), so refuse to boot instead of
  // serving that. Local development keeps the warn-and-allow fallback.
  if (process.env.NODE_ENV === 'production') {
    console.error('❌ INTERNAL_API_KEY is not set. Refusing to start in production with unauthenticated /api/articles/analyzed and /api/fetch/* routes.');
    process.exit(1);
  }
  console.warn('⚠️  INTERNAL_API_KEY is not set - /api/articles/analyzed and /api/fetch/* are UNAUTHENTICATED. Set INTERNAL_API_KEY in .env before deploying publicly.');
}

function requireInternalKey(req, res, next) {
  if (!INTERNAL_API_KEY) return next(); // dev-mode fallback, see warning above
  const provided = req.get('x-api-key') || '';
  const expected = Buffer.from(INTERNAL_API_KEY);
  const actual = Buffer.from(provided);
  const match = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  if (!match) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }
  next();
}

// Log only the message/status, never the raw error object: axios errors embed
// the full request config and URL, which includes the GNews `apikey` query
// param, and Render's log stream is readable by far more people than the secret.
function logServerError(label, error) {
  const status = error?.response?.status;
  console.error(`${label}: ${error?.message || error}${status ? ` (upstream status ${status})` : ''}`);
}

// Query params can arrive as arrays/objects (?source[$ne]=x), which Mongoose
// would pass through as query operators. Only plain strings are valid filters.
function asString(value) {
  return typeof value === 'string' ? value : undefined;
}

function parseDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// MongoDB Connection
// A single failed connect() attempt (e.g. an Atlas IP whitelist change that
// hasn't propagated yet) otherwise leaves the app permanently disconnected
// until it's manually restarted - retry with backoff instead.
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/bias-analysis';

function connectToMongo(retryDelayMs = 5000) {
  mongoose.connect(MONGODB_URI)
    .then(() => console.log('✅ MongoDB connected successfully'))
    .catch(err => {
      console.error(`❌ MongoDB connection error: ${err.message} - retrying in ${retryDelayMs / 1000}s`);
      setTimeout(() => connectToMongo(Math.min(retryDelayMs * 2, 60000)), retryDelayMs);
    });
}
connectToMongo();

mongoose.connection.on('disconnected', () => {
  console.error('⚠️ MongoDB disconnected - attempting to reconnect');
  connectToMongo();
});

// Article Schema
const articleSchema = new mongoose.Schema({
  title: String,
  description: String,
  content: String,
  url: { type: String, unique: true, sparse: true },
  source: {
    name: String,
    url: String
  },
  publishedAt: Date,
  image: String,
  
  // Analysis fields
  sentiment: {
    overall: String,
    confidence: Number,
    positive: Number,
    negative: Number,
    neutral: Number
  },
  bias: {
    direction: String,
    strength: Number,
    liberalScore: Number,
    conservativeScore: Number,
    neutralScore: Number,
    indicators: Number
  },
  
  // Metadata
  analyzedAt: { type: Date, default: Date.now },
  fetchedAt: { type: Date, default: Date.now }
}, {
  timestamps: true
});

// Indexes for efficient queries
articleSchema.index({ publishedAt: -1 });
articleSchema.index({ 'source.name': 1 });
articleSchema.index({ 'bias.direction': 1 });
articleSchema.index({ 'sentiment.overall': 1 });

const Article = mongoose.model('Article', articleSchema);

// Aggregated Stats Schema
const statsSchema = new mongoose.Schema({
  date: { type: Date, required: true, unique: true },
  totalArticles: Number,
  avgBiasScore: Number,
  sentimentBreakdown: {
    positive: Number,
    negative: Number,
    neutral: Number
  },
  biasBreakdown: {
    liberal: Number,
    conservative: Number,
    neutral: Number,
    unknown: Number
  },
  sourceStats: [{
    source: String,
    count: Number,
    avgBias: Number
  }]
}, {
  timestamps: true
});

const Stats = mongoose.model('Stats', statsSchema);

// ============================================
// GNews API Integration
// ============================================

const GNEWS_API_KEY = process.env.GNEWS_API_KEY;
const GNEWS_BASE_URL = 'https://gnews.io/api/v4';

async function fetchGNewsArticles(query = 'politics', lang = 'en', max = 10) {
  try {
    const response = await axios.get(`${GNEWS_BASE_URL}/search`, {
      params: {
        q: query,
        lang: lang,
        max: max,
        apikey: GNEWS_API_KEY
      }
    });
    return response.data.articles;
  } catch (error) {
    console.error('Error fetching from GNews:', error.message);
    throw error;
  }
}

async function fetchGNewsTopHeadlines(category = 'general', lang = 'en', max = 10) {
  try {
    const response = await axios.get(`${GNEWS_BASE_URL}/top-headlines`, {
      params: {
        category: category,
        lang: lang,
        max: max,
        apikey: GNEWS_API_KEY
      }
    });
    return response.data.articles;
  } catch (error) {
    console.error('Error fetching top headlines:', error.message);
    throw error;
  }
}

// ============================================
// Analysis Functions (to be called from Python)
// ============================================

// These endpoints will receive analyzed data from Python
app.post('/api/articles/analyzed', requireInternalKey, async (req, res) => {
  try {
    const articleData = req.body;

    if (typeof articleData.title !== 'string' || typeof articleData.url !== 'string' || !articleData.title || !articleData.url) {
      return res.status(400).json({ success: false, error: 'Article must include a title and url' });
    }

    const publishedAt = parseDate(articleData.publishedAt);
    if (!publishedAt) {
      return res.status(400).json({ success: false, error: 'Article must include a valid publishedAt date' });
    }

    // Upsert on url so re-running the analyzer (e.g. GNews returning the same
    // story across multiple search queries) updates the existing record instead
    // of piling up duplicates.
    const article = await Article.findOneAndUpdate(
      { url: articleData.url },
      {
        title: articleData.title,
        description: articleData.description,
        content: articleData.content,
        url: articleData.url,
        source: articleData.source,
        publishedAt,
        image: articleData.image,
        sentiment: articleData.sentiment,
        bias: articleData.bias,
        analyzedAt: new Date()
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    // Update daily stats
    await updateDailyStats();

    res.status(201).json({ success: true, article });
  } catch (error) {
    logServerError('POST /api/articles/analyzed', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ============================================
// Stats Aggregation
// ============================================

async function updateDailyStats() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  
  const articles = await Article.find({
    analyzedAt: { $gte: today }
  }).select('sentiment bias source').lean();

  if (articles.length === 0) return;
  
  const sentimentBreakdown = {
    positive: 0,
    negative: 0,
    neutral: 0
  };
  
  const biasBreakdown = {
    liberal: 0,
    conservative: 0,
    neutral: 0,
    unknown: 0
  };
  
  const sourceMap = {};
  let totalBiasScore = 0;
  
  articles.forEach(article => {
    // Sentiment
    if (article.sentiment?.overall in sentimentBreakdown) {
      sentimentBreakdown[article.sentiment.overall]++;
    }

    // Bias
    if (article.bias?.direction in biasBreakdown) {
      biasBreakdown[article.bias.direction]++;
      totalBiasScore += Math.abs(article.bias.strength || 0);
    }
    
    // Source stats
    const sourceName = article.source?.name || 'Unknown';
    if (!sourceMap[sourceName]) {
      sourceMap[sourceName] = {
        source: sourceName,
        count: 0,
        totalBias: 0
      };
    }
    sourceMap[sourceName].count++;
    sourceMap[sourceName].totalBias += (article.bias?.liberalScore || 0) - (article.bias?.conservativeScore || 0);
  });
  
  const sourceStats = Object.values(sourceMap).map(s => ({
    source: s.source,
    count: s.count,
    avgBias: s.totalBias / s.count
  }));
  
  await Stats.findOneAndUpdate(
    { date: today },
    {
      date: today,
      totalArticles: articles.length,
      avgBiasScore: totalBiasScore / articles.length,
      sentimentBreakdown,
      biasBreakdown,
      sourceStats
    },
    { upsert: true, new: true }
  );
}

// ============================================
// API Routes
// ============================================

// Fetch articles from GNews. Not used by the dashboard - kept for manual/ops
// use, gated behind the internal key since it spends our GNews quota.
app.get('/api/fetch/search', requireInternalKey, async (req, res) => {
  try {
    const { query = 'politics', lang = 'en', max = 10 } = req.query;
    const articles = await fetchGNewsArticles(query, lang, parseInt(max));
    res.json({ success: true, articles });
  } catch (error) {
    logServerError('GET /api/fetch/search', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

app.get('/api/fetch/headlines', requireInternalKey, async (req, res) => {
  try {
    const { category = 'general', lang = 'en', max = 10 } = req.query;
    const articles = await fetchGNewsTopHeadlines(category, lang, parseInt(max));
    res.json({ success: true, articles });
  } catch (error) {
    logServerError('GET /api/fetch/headlines', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// Escapes regex metacharacters so user search input is matched literally.
// Without this, a crafted pattern (e.g. many nested groups) run against every
// title in the collection could cause catastrophic backtracking (ReDoS).
function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Get analyzed articles
app.get('/api/articles', async (req, res) => {
  try {
    const { limit = 50, skip = 0, startDate, endDate } = req.query;

    for (const key of ['source', 'biasDirection', 'sentiment', 'search']) {
      if (req.query[key] !== undefined && typeof req.query[key] !== 'string') {
        return res.status(400).json({ success: false, error: `${key} must be a single string` });
      }
    }
    const source = asString(req.query.source);
    const biasDirection = asString(req.query.biasDirection);
    const sentiment = asString(req.query.sentiment);
    const search = asString(req.query.search);

    // Clamp to sane bounds - unbounded limit/skip values let a caller force
    // the server to load and serialize the entire collection in one request.
    const safeLimit = Math.min(Math.max(parseInt(limit) || 50, 1), 100);
    const safeSkip = Math.max(parseInt(skip) || 0, 0);

    const query = {};

    if (source) query['source.name'] = source;
    if (biasDirection) query['bias.direction'] = biasDirection;
    if (sentiment) query['sentiment.overall'] = sentiment;
    if (search) query.title = { $regex: escapeRegExp(search), $options: 'i' };

    if (startDate || endDate) {
      const from = startDate ? parseDate(startDate) : null;
      const to = endDate ? parseDate(endDate) : null;
      if ((startDate && !from) || (endDate && !to)) {
        return res.status(400).json({ success: false, error: 'startDate/endDate must be valid dates' });
      }
      query.publishedAt = {};
      if (from) query.publishedAt.$gte = from;
      if (to) query.publishedAt.$lte = to;
    }

    const articles = await Article.find(query)
      .sort({ publishedAt: -1 })
      .limit(safeLimit)
      .skip(safeSkip);

    const total = await Article.countDocuments(query);

    res.json({
      success: true,
      articles,
      total,
      page: Math.floor(safeSkip / safeLimit) + 1,
      totalPages: Math.ceil(total / safeLimit)
    });
  } catch (error) {
    logServerError('GET /api/articles', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// Get article by ID
app.get('/api/articles/:id', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, error: 'Invalid article id' });
    }
    const article = await Article.findById(req.params.id);
    if (!article) {
      return res.status(404).json({ success: false, error: 'Article not found' });
    }
    res.json({ success: true, article });
  } catch (error) {
    logServerError('GET /api/articles/:id', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// Get dashboard stats
app.get('/api/stats/dashboard', async (req, res) => {
  try {
    // Clamp the window: an unparseable value used to produce an Invalid Date
    // (500), and an unbounded one loaded the entire collection into memory.
    const safeDays = Math.min(Math.max(parseInt(req.query.days) || 7, 1), 365);

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - safeDays);
    
    // Get recent stats
    const stats = await Stats.find({
      date: { $gte: startDate }
    }).sort({ date: -1 });
    
    // Get real-time article counts
    const articles = await Article.find({
      analyzedAt: { $gte: startDate }
    }).select('sentiment bias source').lean();

    // Calculate aggregated metrics
    const totalArticles = articles.length;
    let avgBiasScore = 0;
    const sentimentBreakdown = { positive: 0, negative: 0, neutral: 0 };
    const biasBreakdown = { liberal: 0, conservative: 0, neutral: 0, unknown: 0 };
    const sourceMap = {};
    
    articles.forEach(article => {
      if (article.sentiment?.overall in sentimentBreakdown) {
        sentimentBreakdown[article.sentiment.overall]++;
      }
      if (article.bias?.direction in biasBreakdown) {
        biasBreakdown[article.bias.direction]++;
        avgBiasScore += Math.abs(article.bias.strength || 0);
      }
      
      const sourceName = article.source?.name || 'Unknown';
      if (!sourceMap[sourceName]) {
        sourceMap[sourceName] = { source: sourceName, count: 0, totalBias: 0 };
      }
      sourceMap[sourceName].count++;
      sourceMap[sourceName].totalBias += (article.bias?.liberalScore || 0) - (article.bias?.conservativeScore || 0);
    });
    
    avgBiasScore = totalArticles > 0 ? avgBiasScore / totalArticles : 0;
    
    const sourceBreakdown = Object.values(sourceMap)
      .map(s => ({
        source: s.source,
        count: s.count,
        avgBias: s.totalBias / s.count
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    
    // Timeline data
    const timeline = stats.map(s => ({
      date: s.date.toISOString().split('T')[0],
      liberal: s.biasBreakdown.liberal,
      conservative: s.biasBreakdown.conservative,
      neutral: s.biasBreakdown.neutral
    }));
    
    res.json({
      success: true,
      data: {
        totalArticles,
        avgBiasScore,
        sentimentBreakdown,
        biasBreakdown,
        sourceBreakdown,
        timeline
      }
    });
  } catch (error) {
    logServerError('GET /api/stats/dashboard', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// Get source comparison
app.get('/api/stats/sources', async (req, res) => {
  try {
    const sources = await Article.aggregate([
      {
        $group: {
          _id: '$source.name',
          count: { $sum: 1 },
          avgBiasStrength: { $avg: '$bias.strength' },
          avgLiberalScore: { $avg: '$bias.liberalScore' },
          avgConservativeScore: { $avg: '$bias.conservativeScore' },
          liberalCount: {
            $sum: { $cond: [{ $eq: ['$bias.direction', 'liberal'] }, 1, 0] }
          },
          conservativeCount: {
            $sum: { $cond: [{ $eq: ['$bias.direction', 'conservative'] }, 1, 0] }
          },
          neutralCount: {
            $sum: { $cond: [{ $eq: ['$bias.direction', 'neutral'] }, 1, 0] }
          }
        }
      },
      {
        $project: {
          source: '$_id',
          count: 1,
          avgBiasScore: { $subtract: ['$avgLiberalScore', '$avgConservativeScore'] },
          avgBiasStrength: 1,
          distribution: {
            liberal: '$liberalCount',
            conservative: '$conservativeCount',
            neutral: '$neutralCount'
          }
        }
      },
      { $sort: { count: -1 } }
    ]);
    
    res.json({ success: true, sources });
  } catch (error) {
    logServerError('GET /api/stats/sources', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// Trigger manual stats update. Called directly by the public dashboard's
// "Refresh" button, so this is intentionally NOT behind requireInternalKey -
// it only recomputes aggregates from data already in the DB, it doesn't
// ingest anything new. Rate limiting (applied globally above) covers abuse.
app.post('/api/stats/update', async (req, res) => {
  try {
    await updateDailyStats();
    res.json({ success: true, message: 'Stats updated successfully' });
  } catch (error) {
    logServerError('POST /api/stats/update', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({ 
    success: true, 
    status: 'healthy',
    mongodb: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected'
  });
});

// Unknown routes: JSON like every other API response, not Express's HTML page.
app.use((req, res) => res.status(404).json({ success: false, error: 'Not found' }));

// CORS rejections land here instead of falling through to Express's default
// error handler (which would respond 500 with a stack trace).
// Express identifies error middleware by its 4-argument signature, so `next`
// must stay even though it's unused.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.message && err.message.includes('not allowed by CORS')) {
    return res.status(403).json({ success: false, error: 'Origin not allowed' });
  }
  // Malformed/oversized request bodies: answer with JSON, not Express's default
  // HTML page (which includes a stack trace and file paths outside production).
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, error: 'Malformed JSON body' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ success: false, error: 'Request body too large' });
  }
  logServerError('Unhandled error', err);
  res.status(500).json({ success: false, error: 'Internal server error' });
});

// Start server
const PORT = process.env.PORT || 3001;
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    console.log(`📊 MongoDB connected: ${mongoose.connection.readyState === 1}`);
  });
}

// Exported so backend/test can drive the real app against an in-memory Mongo.
module.exports = { app, Article };