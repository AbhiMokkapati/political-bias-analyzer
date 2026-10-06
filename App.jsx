// src/App.jsx - Dashboard with real API integration
import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { BarChart, Bar, PieChart, Pie, Cell, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { TrendingUp, Newspaper, Activity, Target, RefreshCw, AlertCircle, Search, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { COLORS, biasPieData, showTimelineDots } from './chartData.js';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

// Classifies a source's average bias score using the same thresholds
// everywhere it's shown, so the dashboard never disagrees with itself.
const LEAN_THRESHOLD = 0.2;
function classifyLean(avgBias) {
  if (avgBias > LEAN_THRESHOLD) return { label: 'Liberal', color: COLORS.liberal };
  if (avgBias < -LEAN_THRESHOLD) return { label: 'Conservative', color: COLORS.conservative };
  return { label: 'Neutral', color: COLORS.neutral };
}

const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

// StatCard component moved outside Dashboard
const StatCard = ({ title, value, icon: Icon, color, index }) => (
  <div
    className="press-in flex-1 min-w-[160px] py-5 px-5 border-t-4 sm:border-t-0 sm:border-l-4 border-ink bg-paper-raised sm:bg-transparent"
    style={{ borderColor: color, animationDelay: `${index * 80}ms` }}
  >
    <div className="flex items-center gap-2 mb-2">
      <Icon className="w-3.5 h-3.5" style={{ color }} />
      <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-soft">{title}</p>
    </div>
    <p className="font-display text-4xl font-semibold text-ink tabular-nums leading-none">{value}</p>
  </div>
);

// Headline diverging bar: net share of liberal vs. conservative articles,
// with neutral/unknown shown as the unfilled remainder. This is the single
// number readers of a bias tracker actually want at a glance.
const LeanBar = ({ biasBreakdown }) => {
  const liberal = biasBreakdown?.liberal || 0;
  const conservative = biasBreakdown?.conservative || 0;
  const neutral = biasBreakdown?.neutral || 0;
  const unknown = biasBreakdown?.unknown || 0;
  const total = liberal + conservative + neutral + unknown;

  if (total === 0) return null;

  const liberalPct = (liberal / total) * 100;
  const conservativePct = (conservative / total) * 100;
  const otherPct = 100 - liberalPct - conservativePct;

  return (
    <div className="press-in border-2 border-ink bg-paper-raised p-6 sm:p-8 mb-10">
      <div className="flex items-center justify-between mb-5 pb-3 border-b border-rule">
        <h2 className="font-display text-lg sm:text-xl font-semibold text-ink italic">The Overall Lean</h2>
        <div className="flex items-center gap-5 font-mono text-xs uppercase tracking-wide">
          <span className="flex items-center gap-1.5 font-semibold" style={{ color: COLORS.liberal }}>
            <span className="w-2.5 h-2.5" style={{ backgroundColor: COLORS.liberal }} />
            Liberal {liberalPct.toFixed(0)}%
          </span>
          <span className="flex items-center gap-1.5 font-semibold" style={{ color: COLORS.conservative }}>
            <span className="w-2.5 h-2.5" style={{ backgroundColor: COLORS.conservative }} />
            Conservative {conservativePct.toFixed(0)}%
          </span>
        </div>
      </div>
      <div className="flex h-4 overflow-hidden bg-paper border border-ink">
        <div style={{ width: `${liberalPct}%`, backgroundColor: COLORS.liberal }} />
        <div style={{ width: `${otherPct}%`, backgroundColor: COLORS.unknown }} />
        <div style={{ width: `${conservativePct}%`, backgroundColor: COLORS.conservative }} />
      </div>
    </div>
  );
};

const ARTICLES_PER_PAGE = 10;

const Dashboard = () => {
  const [stats, setStats] = useState(null);
  const [articles, setArticles] = useState([]);
  const [totalArticles, setTotalArticles] = useState(0);
  const [loading, setLoading] = useState(true);
  const [articlesLoading, setArticlesLoading] = useState(false);
  const [articlesError, setArticlesError] = useState(null);
const [error, setError] = useState(null);
  const [dateRange, setDateRange] = useState('7');
  const [refreshing, setRefreshing] = useState(false);

  // Article list filters
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [biasFilter, setBiasFilter] = useState('');
  const [sentimentFilter, setSentimentFilter] = useState('');
  const [page, setPage] = useState(0);

  // Monotonic request ids: when filters/pages/ranges change quickly, an older
  // (slower) response must not overwrite the result of the newer request.
  const statsRequestId = useRef(0);
  const articlesRequestId = useRef(0);

  // Fetch dashboard stats(separate from the article list so filtering/paging
  // articles doesn't re-fetch and re-render the charts)
  const fetchStats = async (days = '7') => {
    const requestId = ++statsRequestId.current;
    try {
      setLoading(true);
      setError(null);
      const statsRes = await axios.get(`${API_BASE_URL}/stats/dashboard?days=${days}`);
      if (requestId !== statsRequestId.current) return;
      if (statsRes.data.success) {
        setStats(statsRes.data.data);
      }
      setLoading(false);
    } catch (err) {
      if (requestId !== statsRequestId.current) return;
      console.error('Error fetching stats:', err);
      setError(err.response?.data?.error || 'Failed to fetch data. Make sure the backend is running.');
      setLoading(false);
    }
  };

  // Fetch the (filtered, paginated) article list
  const fetchArticles = async () => {
    const requestId = ++articlesRequestId.current;
    try {
      setArticlesLoading(true);
      setArticlesError(null);
      const params = {
        limit: ARTICLES_PER_PAGE,
        skip: page * ARTICLES_PER_PAGE
      };
      if (search) params.search = search;
      if (biasFilter) params.biasDirection = biasFilter;
      if (sentimentFilter) params.sentiment = sentimentFilter;

      const articlesRes = await axios.get(`${API_BASE_URL}/articles`, { params });
      if (requestId !== articlesRequestId.current) return;
      if (articlesRes.data.success) {
        setArticles(articlesRes.data.articles);
        setTotalArticles(articlesRes.data.total || 0);
      }
      setArticlesLoading(false);
    } catch (err) {
      if (requestId !== articlesRequestId.current) return;
      console.error('Error fetching articles:', err);
      // Without this the list fell through to "No articles yet", which reads as
      // an empty dataset rather than a failed request.
      setArticlesError(err.response?.data?.error || 'Could not load articles.');
      setArticlesLoading(false);
    }
  };

  // Trigger manual stats update
  const handleRefresh = async () => {
    try {
      setRefreshing(true);
      await axios.post(`${API_BASE_URL}/stats/update`);
      await Promise.all([fetchStats(dateRange), fetchArticles()]);
      setRefreshing(false);
    } catch (err) {
      console.error('Error refreshing:', err);
      setRefreshing(false);
    }
  };

  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setBiasFilter('');
    setSentimentFilter('');
    setPage(0);
  };

  const hasActiveFilters = search || biasFilter || sentimentFilter;

  useEffect(() => {
    fetchStats(dateRange);
  }, [dateRange]);

  useEffect(() => {
    fetchArticles();
  }, [page, search, biasFilter, sentimentFilter]);

  // Debounce the search box so we're not hitting the API on every keystroke
  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(0);
      setSearch(searchInput.trim());
    }, 400);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const totalPages = Math.max(1, Math.ceil(totalArticles / ARTICLES_PER_PAGE));

  if (loading) {
    return (
      <div className="min-h-screen bg-paper flex items-center justify-center">
        <div className="text-center">
          <Activity className="w-10 h-10 text-ink animate-spin mx-auto mb-4" />
          <p className="font-mono text-sm uppercase tracking-widest text-ink-soft">Loading analysis data&hellip;</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-paper flex items-center justify-center px-4">
        <div className="text-center max-w-md border-2 border-ink bg-paper-raised p-8">
          <AlertCircle className="w-10 h-10 text-conservative mx-auto mb-4" style={{ color: COLORS.conservative }} />
          <h2 className="font-display text-2xl font-semibold text-ink mb-2">Connection Error</h2>
          <p className="text-ink-soft mb-6">{error}</p>
          <button
            onClick={() => fetchStats(dateRange)}
            className="font-mono text-xs uppercase tracking-wide px-5 py-2.5 bg-ink text-paper-raised hover:bg-ink-soft transition"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (!stats) {
    return (
      <div className="min-h-screen bg-paper flex items-center justify-center">
        <div className="text-center">
          <Newspaper className="w-10 h-10 text-ink-faint mx-auto mb-4" />
          <p className="font-display text-xl text-ink">No data available yet.</p>
          <p className="font-mono text-xs uppercase tracking-wide text-ink-faint mt-2">Run the Python analyzer to populate data.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-paper">
      <header className="border-b-4 border-ink">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-8 pb-6">
          <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.18em] text-ink-soft border-b border-rule pb-3 mb-6">
            <span>Live Data Desk &middot; Automated Wire Analysis</span>
            <span className="hidden sm:inline">{today}</span>
          </div>

          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
            <div>
              <h1 className="font-display text-4xl sm:text-5xl font-black tracking-tight text-ink leading-[0.95]">
                Political Bias<br className="hidden sm:block" /> Analyzer
              </h1>
              <p className="font-mono text-xs sm:text-sm text-ink-soft mt-3 max-w-md">
                Sentiment and political-lean tracking, sourced continuously from GNews, The Guardian &amp; the NYT.
              </p>
            </div>
            <div className="flex gap-3">
              <select
                value={dateRange}
                aria-label="Date range"
                onChange={(e) => setDateRange(e.target.value)}
                className="font-mono text-xs uppercase tracking-wide px-4 py-2.5 border-2 border-ink bg-paper-raised text-ink focus:outline-none focus:ring-2 focus:ring-ink"
              >
                <option value="1">Last 24 Hours</option>
                <option value="7">Last 7 Days</option>
                <option value="30">Last 30 Days</option>
              </select>
              <button
                onClick={handleRefresh}
                disabled={refreshing}
                className="font-mono text-xs uppercase tracking-wide px-4 py-2.5 bg-ink text-paper-raised hover:bg-ink-soft transition flex items-center gap-2 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                {refreshing ? 'Refreshing' : 'Refresh'}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-10">
        <LeanBar biasBreakdown={stats.biasBreakdown} />

        <div className="flex flex-wrap border-2 border-ink divide-x-0 sm:divide-x divide-rule mb-10">
          <StatCard
            title="Total Articles"
            value={stats.totalArticles?.toLocaleString() || '0'}
            icon={Newspaper}
            color="#1c1a15"
            index={0}
          />
          <StatCard
            title="Avg Bias Strength"
            value={stats.avgBiasScore?.toFixed(2) || '0.00'}
            icon={Target}
            color="#6b4fae"
            index={1}
          />
          <StatCard
            title="Liberal Leaning"
            value={stats.biasBreakdown?.liberal || 0}
            icon={TrendingUp}
            color={COLORS.liberal}
            index={2}
          />
          <StatCard
            title="Conservative Leaning"
            value={stats.biasBreakdown?.conservative || 0}
            icon={TrendingUp}
            color={COLORS.conservative}
            index={3}
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-10">
          <div className="border-2 border-ink bg-paper-raised p-6">
            <h2 className="font-display text-lg font-semibold italic text-ink mb-4">Bias Distribution</h2>
            {stats.biasBreakdown && (
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie
                    data={biasPieData(stats.biasBreakdown)}
                    cx="50%"
                    cy="50%"
                    labelLine={false}
                    label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                    outerRadius={100}
                    dataKey="value"
                  >
                    {biasPieData(stats.biasBreakdown).map((slice) => (
                      <Cell key={slice.name} fill={slice.fill} />
                    ))}
                  </Pie>
                  <Legend />
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="border-2 border-ink bg-paper-raised p-6">
            <h2 className="font-display text-lg font-semibold italic text-ink mb-4">Sentiment Analysis</h2>
            {stats.sentimentBreakdown && (
              <ResponsiveContainer width="100%" height={300}>
                <BarChart
                  data={[
                    { sentiment: 'Positive', count: stats.sentimentBreakdown.positive },
                    { sentiment: 'Negative', count: stats.sentimentBreakdown.negative },
                    { sentiment: 'Neutral', count: stats.sentimentBreakdown.neutral }
                  ]}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#d8cfb8" vertical={false} />
                  <XAxis dataKey="sentiment" tickLine={false} axisLine={{ stroke: '#1c1a15' }} />
                  <YAxis tickLine={false} axisLine={{ stroke: '#1c1a15' }} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="count" radius={[0, 0, 0, 0]}>
                    <Cell fill={COLORS.positive} />
                    <Cell fill={COLORS.negative} />
                    <Cell fill={COLORS.neutral} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {stats.timeline && stats.timeline.length > 0 && (
          <div className="border-2 border-ink bg-paper-raised p-6 mb-10">
            <h2 className="font-display text-lg font-semibold italic text-ink mb-4">Bias Trend Over Time</h2>
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={stats.timeline}>
                <CartesianGrid strokeDasharray="3 3" stroke="#d8cfb8" vertical={false} />
                <XAxis dataKey="date" tickLine={false} axisLine={{ stroke: '#1c1a15' }} />
                <YAxis tickLine={false} axisLine={{ stroke: '#1c1a15' }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                <Line type="monotone" dataKey="liberal" stroke={COLORS.liberal} strokeWidth={2} dot={showTimelineDots(stats.timeline)} />
                <Line type="monotone" dataKey="conservative" stroke={COLORS.conservative} strokeWidth={2} dot={showTimelineDots(stats.timeline)} />
                <Line type="monotone" dataKey="neutral" stroke={COLORS.neutral} strokeWidth={2} dot={showTimelineDots(stats.timeline)} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}

        {stats.sourceBreakdown && stats.sourceBreakdown.length > 0 && (
          <div className="border-2 border-ink bg-paper-raised p-6 mb-10">
            <h2 className="font-display text-lg font-semibold italic text-ink mb-4">Source Breakdown</h2>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b-2 border-ink">
                    <th className="px-4 py-2 text-left font-mono text-[11px] font-medium text-ink-soft uppercase tracking-wide">Source</th>
                    <th className="px-4 py-2 text-left font-mono text-[11px] font-medium text-ink-soft uppercase tracking-wide">Articles</th>
                    <th className="px-4 py-2 text-left font-mono text-[11px] font-medium text-ink-soft uppercase tracking-wide">Avg Bias</th>
                    <th className="px-4 py-2 text-left font-mono text-[11px] font-medium text-ink-soft uppercase tracking-wide">Tendency</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule">
                  {stats.sourceBreakdown.map((source, idx) => {
                    const lean = classifyLean(source.avgBias);
                    return (
                      <tr key={idx} className="hover:bg-paper transition">
                        <td className="px-4 py-3 text-sm font-semibold text-ink">{source.source}</td>
                        <td className="px-4 py-3 text-sm font-mono text-ink-soft tabular-nums">{source.count}</td>
                        <td className="px-4 py-3 text-sm font-mono text-ink-soft tabular-nums">{source.avgBias.toFixed(2)}</td>
                        <td className="px-4 py-3">
                          <span
                            className="px-2 py-1 font-mono text-[11px] font-medium uppercase tracking-wide border"
                            style={{ borderColor: lean.color, color: lean.color }}
                          >
                            {lean.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="border-2 border-ink bg-paper-raised p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-5 pb-4 border-b border-rule">
            <h2 className="font-display text-xl font-semibold italic text-ink">Articles</h2>

            <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
              <div className="relative">
                <Search className="w-4 h-4 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchInput}
                  aria-label="Search article titles"
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search titles..."
                  className="pl-9 pr-3 py-2 border-2 border-ink bg-paper text-sm focus:outline-none focus:ring-2 focus:ring-ink w-full sm:w-56"
                />
              </div>

              <select
                value={biasFilter}
                aria-label="Filter by bias"
                onChange={(e) => { setBiasFilter(e.target.value); setPage(0); }}
                className="px-3 py-2 border-2 border-ink bg-paper font-mono text-xs uppercase tracking-wide focus:outline-none focus:ring-2 focus:ring-ink"
              >
                <option value="">All Bias</option>
                <option value="liberal">Liberal</option>
                <option value="conservative">Conservative</option>
                <option value="neutral">Neutral</option>
              </select>

              <select
                value={sentimentFilter}
                aria-label="Filter by sentiment"
                onChange={(e) => { setSentimentFilter(e.target.value); setPage(0); }}
                className="px-3 py-2 border-2 border-ink bg-paper font-mono text-xs uppercase tracking-wide focus:outline-none focus:ring-2 focus:ring-ink"
              >
                <option value="">All Sentiment</option>
                <option value="positive">Positive</option>
                <option value="negative">Negative</option>
                <option value="neutral">Neutral</option>
              </select>

              {hasActiveFilters && (
                <button
                  onClick={clearFilters}
                  className="flex items-center gap-1 px-3 py-2 font-mono text-xs uppercase tracking-wide text-ink-soft hover:text-ink"
                >
                  <X className="w-3.5 h-3.5" /> Clear
                </button>
              )}
            </div>
          </div>

          {articlesLoading ? (
            <div className="py-16 text-center">
              <Activity className="w-7 h-7 text-ink animate-spin mx-auto mb-3" />
              <p className="font-mono text-xs uppercase tracking-wide text-ink-soft">Loading articles&hellip;</p>
            </div>
          ) : articlesError ? (
            <div className="py-16 text-center">
              <AlertCircle className="w-9 h-9 mx-auto mb-3" style={{ color: COLORS.conservative }} />
              <p className="text-ink-soft mb-4">{articlesError}</p>
              <button
                onClick={fetchArticles}
                className="font-mono text-xs uppercase tracking-wide px-4 py-2 bg-ink text-paper-raised hover:bg-ink-soft transition"
              >
                Retry
              </button>
            </div>
          ) : articles.length === 0 ? (
            <div className="py-16 text-center">
              <Newspaper className="w-9 h-9 text-ink-faint mx-auto mb-3" />
              <p className="text-ink-soft">
                {hasActiveFilters ? 'No articles match your filters.' : 'No articles yet — run the Python analyzer to populate data.'}
              </p>
            </div>
          ) : (
            <>
              <div className="divide-y divide-rule">
                {articles.map((article, idx) => {
                  const biasDirection = article.bias?.direction || 'unknown';
                  const borderColor = COLORS[biasDirection] || COLORS.unknown;
                  const biasStrength = article.bias?.strength || 0;
                  const publishedDate = article.publishedAt
                    ? new Date(article.publishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
                    : null;

                  return (
                    <div key={article._id || idx} className="border-l-4 pl-4 pr-2 py-4 hover:bg-paper transition" style={{ borderColor }}>
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex-1 min-w-0">
                          <a
                            href={article.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-display text-lg font-semibold text-ink hover:italic block mb-1.5 leading-snug"
                          >
                            {article.title}
                          </a>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] uppercase tracking-wide text-ink-soft">
                            <span className="font-semibold text-ink">{article.source?.name || 'Unknown'}</span>
                            {publishedDate && <span>{publishedDate}</span>}
                            <span>Sentiment: {article.sentiment?.overall || 'N/A'}</span>
                          </div>
                          <div className="mt-2.5 flex items-center gap-2 max-w-[220px]">
                            <div className="flex-1 h-1.5 bg-paper border border-ink overflow-hidden">
                              <div
                                className="h-full"
                                style={{ width: `${Math.min(biasStrength, 1) * 100}%`, backgroundColor: borderColor }}
                              />
                            </div>
                            <span className="font-mono text-[11px] text-ink-faint whitespace-nowrap">{biasStrength.toFixed(2)}</span>
                          </div>
                        </div>
                        <span
                          className="px-3 py-1 font-mono text-[11px] font-medium uppercase tracking-wide border whitespace-nowrap"
                          style={{ borderColor, color: borderColor }}
                        >
                          {biasDirection}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between mt-6 pt-4 border-t border-rule">
                <p className="font-mono text-xs text-ink-soft">
                  Showing {page * ARTICLES_PER_PAGE + 1}-{Math.min((page + 1) * ARTICLES_PER_PAGE, totalArticles)} of {totalArticles}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setPage(p => Math.max(0, p - 1))}
                    disabled={page === 0}
                    aria-label="Previous page"
                    className="p-2 border-2 border-ink disabled:opacity-30 disabled:cursor-not-allowed hover:bg-ink hover:text-paper-raised transition"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="font-mono text-xs text-ink-soft">Page {page + 1} of {totalPages}</span>
                  <button
                    onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                    disabled={page >= totalPages - 1}
                    aria-label="Next page"
                    className="p-2 border-2 border-ink disabled:opacity-30 disabled:cursor-not-allowed hover:bg-ink hover:text-paper-raised transition"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
};

export default Dashboard;
