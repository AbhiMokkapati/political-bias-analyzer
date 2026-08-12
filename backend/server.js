const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const axios = require('axios');
const path = require('path');
// Shared .env lives at the repo root (also read by the analyzer/ Python
// pipeline and the frontend), not inside backend/ - point dotenv at it
// explicitly so this works regardless of the process's cwd.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const app = express();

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
app.use(express.json());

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
app.post('/api/articles/analyzed', async (req, res) => {
  try {
    const articleData = req.body;

    if (!articleData.title || !articleData.url) {
      return res.status(400).json({ success: false, error: 'Article must include a title and url' });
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
        publishedAt: new Date(articleData.publishedAt),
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
    res.status(500).json({ success: false, error: error.message });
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
  });
  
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
    if (article.sentiment?.overall) {
      sentimentBreakdown[article.sentiment.overall]++;
    }
    
    // Bias
    if (article.bias?.direction) {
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

// Fetch articles from GNews
app.get('/api/fetch/search', async (req, res) => {
  try {
    const { query = 'politics', lang = 'en', max = 10 } = req.query;
    const articles = await fetchGNewsArticles(query, lang, parseInt(max));
    res.json({ success: true, articles });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/fetch/headlines', async (req, res) => {
  try {
    const { category = 'general', lang = 'en', max = 10 } = req.query;
    const articles = await fetchGNewsTopHeadlines(category, lang, parseInt(max));
    res.json({ success: true, articles });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get analyzed articles
app.get('/api/articles', async (req, res) => {
  try {
    const {
      limit = 50,
      skip = 0,
      source,
      biasDirection,
      sentiment,
      startDate,
      endDate,
      search
    } = req.query;

    const query = {};

    if (source) query['source.name'] = source;
    if (biasDirection) query['bias.direction'] = biasDirection;
    if (sentiment) query['sentiment.overall'] = sentiment;
    if (search) query.title = { $regex: search, $options: 'i' };

    if (startDate || endDate) {
      query.publishedAt = {};
      if (startDate) query.publishedAt.$gte = new Date(startDate);
      if (endDate) query.publishedAt.$lte = new Date(endDate);
    }
    
    const articles = await Article.find(query)
      .sort({ publishedAt: -1 })
      .limit(parseInt(limit))
      .skip(parseInt(skip));
    
    const total = await Article.countDocuments(query);
    
    res.json({ 
      success: true, 
      articles, 
      total,
      page: Math.floor(skip / limit) + 1,
      totalPages: Math.ceil(total / limit)
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get article by ID
app.get('/api/articles/:id', async (req, res) => {
  try {
    const article = await Article.findById(req.params.id);
    if (!article) {
      return res.status(404).json({ success: false, error: 'Article not found' });
    }
    res.json({ success: true, article });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get dashboard stats
app.get('/api/stats/dashboard', async (req, res) => {
  try {
    const { days = 7 } = req.query;
    
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - parseInt(days));
    
    // Get recent stats
    const stats = await Stats.find({
      date: { $gte: startDate }
    }).sort({ date: -1 });
    
    // Get real-time article counts
    const articles = await Article.find({
      analyzedAt: { $gte: startDate }
    });
    
    // Calculate aggregated metrics
    const totalArticles = articles.length;
    let avgBiasScore = 0;
    const sentimentBreakdown = { positive: 0, negative: 0, neutral: 0 };
    const biasBreakdown = { liberal: 0, conservative: 0, neutral: 0, unknown: 0 };
    const sourceMap = {};
    
    articles.forEach(article => {
      if (article.sentiment?.overall) {
        sentimentBreakdown[article.sentiment.overall]++;
      }
      if (article.bias?.direction) {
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
    res.status(500).json({ success: false, error: error.message });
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
    res.status(500).json({ success: false, error: error.message });
  }
});

// Trigger manual stats update
app.post('/api/stats/update', async (req, res) => {
  try {
    await updateDailyStats();
    res.json({ success: true, message: 'Stats updated successfully' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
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

// CORS rejections land here instead of falling through to Express's default
// error handler (which would respond 500 with a stack trace).
app.use((err, req, res, next) => {
  if (err && err.message && err.message.includes('not allowed by CORS')) {
    return res.status(403).json({ success: false, error: 'Origin not allowed' });
  }
  next(err);
});

// Start server
const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`📊 MongoDB connected: ${mongoose.connection.readyState === 1}`);
});