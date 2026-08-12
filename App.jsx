// src/App.jsx - Dashboard with real API integration
import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { BarChart, Bar, PieChart, Pie, Cell, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { TrendingUp, Newspaper, Activity, Target, RefreshCw, AlertCircle, Search, ChevronLeft, ChevronRight, X } from 'lucide-react';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

// Bias (liberal/conservative) is a diverging pair with a neutral gray
// midpoint; sentiment reuses the same neutral gray but its own good/serious
// pair so it never visually collides with the bias colors when both charts
// are on screen together.
const COLORS = {
  liberal: '#2a78d6',
  conservative: '#e34948',
  neutral: '#898781',
  unknown: '#c3c2b7',
  positive: '#0ca30c',
  negative: '#eb6834'
};

// Classifies a source's average bias score using the same thresholds
// everywhere it's shown, so the dashboard never disagrees with itself.
const LEAN_THRESHOLD = 0.2;
function classifyLean(avgBias) {
  if (avgBias > LEAN_THRESHOLD) return { label: 'Liberal', color: COLORS.liberal };
  if (avgBias < -LEAN_THRESHOLD) return { label: 'Conservative', color: COLORS.conservative };
  return { label: 'Neutral', color: COLORS.neutral };
}

// StatCard component moved outside Dashboard
const StatCard = ({ title, value, icon: Icon, color }) => (
  <div className="bg-white rounded-xl shadow-sm ring-1 ring-gray-900/5 p-6">
    <div className="flex items-center justify-between">
      <div>
        <p className="text-sm text-gray-500 mb-1">{title}</p>
        <p className="text-2xl font-bold text-gray-900 tabular-nums">{value}</p>
      </div>
      <div className="p-3 rounded-full" style={{ backgroundColor: `${color}1a` }}>
        <Icon className="w-6 h-6" style={{ color }} />
      </div>
    </div>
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
    <div className="bg-white rounded-xl shadow-sm ring-1 ring-gray-900/5 p-6 mb-8">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Overall Lean</h2>
        <div className="flex items-center gap-4 text-sm">
          <span className="flex items-center gap-1.5 font-medium" style={{ color: COLORS.liberal }}>
            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: COLORS.liberal }} />
            Liberal {liberalPct.toFixed(0)}%
          </span>
          <span className="flex items-center gap-1.5 font-medium" style={{ color: COLORS.conservative }}>
            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: COLORS.conservative }} />
            Conservative {conservativePct.toFixed(0)}%
          </span>
        </div>
      </div>
      <div className="flex h-3 rounded-full overflow-hidden bg-gray-100">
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
  const [error, setError] = useState(null);
  const [dateRange, setDateRange] = useState('7');
  const [refreshing, setRefreshing] = useState(false);

  // Article list filters
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [biasFilter, setBiasFilter] = useState('');
  const [sentimentFilter, setSentimentFilter] = useState('');
  const [page, setPage] = useState(0);

  // Fetch dashboard stats (separate from the article list so filtering/paging
  // articles doesn't re-fetch and re-render the charts)
  const fetchStats = async (days = '7') => {
    try {
      setLoading(true);
      setError(null);
      const statsRes = await axios.get(`${API_BASE_URL}/stats/dashboard?days=${days}`);
      if (statsRes.data.success) {
        setStats(statsRes.data.data);
      }
      setLoading(false);
    } catch (err) {
      console.error('Error fetching stats:', err);
      setError(err.response?.data?.error || 'Failed to fetch data. Make sure the backend is running.');
      setLoading(false);
    }
  };

  // Fetch the (filtered, paginated) article list
  const fetchArticles = async () => {
    try {
      setArticlesLoading(true);
      const params = {
        limit: ARTICLES_PER_PAGE,
        skip: page * ARTICLES_PER_PAGE
      };
      if (search) params.search = search;
      if (biasFilter) params.biasDirection = biasFilter;
      if (sentimentFilter) params.sentiment = sentimentFilter;

      const articlesRes = await axios.get(`${API_BASE_URL}/articles`, { params });
      if (articlesRes.data.success) {
        setArticles(articlesRes.data.articles);
        setTotalArticles(articlesRes.data.total || 0);
      }
      setArticlesLoading(false);
    } catch (err) {
      console.error('Error fetching articles:', err);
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
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <Activity className="w-12 h-12 text-blue-600 animate-spin mx-auto mb-4" />
          <p className="text-gray-600">Loading analysis data...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center max-w-md">
          <AlertCircle className="w-12 h-12 text-red-600 mx-auto mb-4" />
          <h2 className="text-xl font-bold text-gray-900 mb-2">Connection Error</h2>
          <p className="text-gray-600 mb-4">{error}</p>
          <button
            onClick={() => fetchStats(dateRange)}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (!stats) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <Newspaper className="w-12 h-12 text-gray-400 mx-auto mb-4" />
          <p className="text-gray-600">No data available yet.</p>
          <p className="text-sm text-gray-500 mt-2">Run the Python analyzer to populate data.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b border-gray-200">
        <div className="max-w-7xl mx-auto px-4 py-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-gray-900">
                <Activity className="w-6 h-6 text-white" />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Political Bias Analysis</h1>
                <p className="text-sm text-gray-500 mt-0.5">Automated sentiment and bias tracking across news sources</p>
              </div>
            </div>
            <div className="flex gap-3">
              <select
                value={dateRange}
                onChange={(e) => setDateRange(e.target.value)}
                className="px-4 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-gray-900 focus:border-transparent"
              >
                <option value="1">Last 24 Hours</option>
                <option value="7">Last 7 Days</option>
                <option value="30">Last 30 Days</option>
              </select>
              <button
                onClick={handleRefresh}
                disabled={refreshing}
                className="px-4 py-2 bg-gray-900 text-white rounded-lg text-sm font-medium hover:bg-gray-800 transition flex items-center gap-2 disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                {refreshing ? 'Refreshing...' : 'Refresh'}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-8">
        <LeanBar biasBreakdown={stats.biasBreakdown} />

        <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
          <StatCard
            title="Total Articles"
            value={stats.totalArticles?.toLocaleString() || '0'}
            icon={Newspaper}
            color="#0b0b0b"
          />
          <StatCard
            title="Avg Bias Strength"
            value={stats.avgBiasScore?.toFixed(2) || '0.00'}
            icon={Target}
            color="#4a3aa7"
          />
          <StatCard
            title="Liberal Leaning"
            value={stats.biasBreakdown?.liberal || 0}
            icon={TrendingUp}
            color={COLORS.liberal}
          />
          <StatCard
            title="Conservative Leaning"
            value={stats.biasBreakdown?.conservative || 0}
            icon={TrendingUp}
            color={COLORS.conservative}
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
          <div className="bg-white rounded-xl shadow-sm ring-1 ring-gray-900/5 p-6">
            <h2 className="text-base font-semibold text-gray-900 mb-4">Bias Distribution</h2>
            {stats.biasBreakdown && (
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie
                    data={[
                      { name: 'Liberal', value: stats.biasBreakdown.liberal },
                      { name: 'Conservative', value: stats.biasBreakdown.conservative },
                      { name: 'Neutral', value: stats.biasBreakdown.neutral },
                      { name: 'Unknown', value: stats.biasBreakdown.unknown || 0 }
                    ].filter(d => d.value > 0)}
                    cx="50%"
                    cy="50%"
                    labelLine={false}
                    label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                    outerRadius={100}
                    dataKey="value"
                  >
                    <Cell fill={COLORS.liberal} />
                    <Cell fill={COLORS.conservative} />
                    <Cell fill={COLORS.neutral} />
                    <Cell fill={COLORS.unknown} />
                  </Pie>
                  <Legend />
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="bg-white rounded-xl shadow-sm ring-1 ring-gray-900/5 p-6">
            <h2 className="text-base font-semibold text-gray-900 mb-4">Sentiment Analysis</h2>
            {stats.sentimentBreakdown && (
              <ResponsiveContainer width="100%" height={300}>
                <BarChart
                  data={[
                    { sentiment: 'Positive', count: stats.sentimentBreakdown.positive },
                    { sentiment: 'Negative', count: stats.sentimentBreakdown.negative },
                    { sentiment: 'Neutral', count: stats.sentimentBreakdown.neutral }
                  ]}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e1e0d9" vertical={false} />
                  <XAxis dataKey="sentiment" tickLine={false} axisLine={{ stroke: '#c3c2b7' }} />
                  <YAxis tickLine={false} axisLine={{ stroke: '#c3c2b7' }} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="count" radius={[4, 4, 0, 0]}>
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
          <div className="bg-white rounded-xl shadow-sm ring-1 ring-gray-900/5 p-6 mb-8">
            <h2 className="text-base font-semibold text-gray-900 mb-4">Bias Trend Over Time</h2>
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={stats.timeline}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e1e0d9" vertical={false} />
                <XAxis dataKey="date" tickLine={false} axisLine={{ stroke: '#c3c2b7' }} />
                <YAxis tickLine={false} axisLine={{ stroke: '#c3c2b7' }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                <Line type="monotone" dataKey="liberal" stroke={COLORS.liberal} strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="conservative" stroke={COLORS.conservative} strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="neutral" stroke={COLORS.neutral} strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}

        {stats.sourceBreakdown && stats.sourceBreakdown.length > 0 && (
          <div className="bg-white rounded-xl shadow-sm ring-1 ring-gray-900/5 p-6 mb-8">
            <h2 className="text-base font-semibold text-gray-900 mb-4">Source Breakdown</h2>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Source</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Articles</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Avg Bias</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Tendency</th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {stats.sourceBreakdown.map((source, idx) => {
                    const lean = classifyLean(source.avgBias);
                    return (
                      <tr key={idx} className="hover:bg-gray-50">
                        <td className="px-6 py-4 text-sm font-medium text-gray-900">{source.source}</td>
                        <td className="px-6 py-4 text-sm text-gray-500 tabular-nums">{source.count}</td>
                        <td className="px-6 py-4 text-sm text-gray-500 tabular-nums">{source.avgBias.toFixed(2)}</td>
                        <td className="px-6 py-4">
                          <span
                            className="px-2 py-1 text-xs font-medium rounded-full"
                            style={{ backgroundColor: `${lean.color}1a`, color: lean.color }}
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

        <div className="bg-white rounded-xl shadow-sm ring-1 ring-gray-900/5 p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
            <h2 className="text-base font-semibold text-gray-900">Articles</h2>

            <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
              <div className="relative">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search titles..."
                  className="pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent w-full sm:w-56"
                />
              </div>

              <select
                value={biasFilter}
                onChange={(e) => { setBiasFilter(e.target.value); setPage(0); }}
                className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="">All Bias</option>
                <option value="liberal">Liberal</option>
                <option value="conservative">Conservative</option>
                <option value="neutral">Neutral</option>
              </select>

              <select
                value={sentimentFilter}
                onChange={(e) => { setSentimentFilter(e.target.value); setPage(0); }}
                className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="">All Sentiment</option>
                <option value="positive">Positive</option>
                <option value="negative">Negative</option>
                <option value="neutral">Neutral</option>
              </select>

              {hasActiveFilters && (
                <button
                  onClick={clearFilters}
                  className="flex items-center gap-1 px-3 py-2 text-sm text-gray-600 hover:text-gray-900"
                >
                  <X className="w-4 h-4" /> Clear
                </button>
              )}
            </div>
          </div>

          {articlesLoading ? (
            <div className="py-16 text-center">
              <Activity className="w-8 h-8 text-blue-600 animate-spin mx-auto mb-3" />
              <p className="text-gray-500 text-sm">Loading articles...</p>
            </div>
          ) : articles.length === 0 ? (
            <div className="py-16 text-center">
              <Newspaper className="w-10 h-10 text-gray-300 mx-auto mb-3" />
              <p className="text-gray-500">
                {hasActiveFilters ? 'No articles match your filters.' : 'No articles yet — run the Python analyzer to populate data.'}
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-3">
                {articles.map((article, idx) => {
                  const biasDirection = article.bias?.direction || 'unknown';
                  const borderColor = COLORS[biasDirection] || COLORS.unknown;
                  const biasStrength = article.bias?.strength || 0;
                  const publishedDate = article.publishedAt
                    ? new Date(article.publishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
                    : null;

                  return (
                    <div key={article._id || idx} className="border-l-4 rounded-r-lg pl-4 pr-2 py-3 hover:bg-gray-50 transition" style={{ borderColor }}>
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex-1 min-w-0">
                          <a
                            href={article.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-semibold text-gray-900 hover:text-blue-600 hover:underline block mb-1"
                          >
                            {article.title}
                          </a>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
                            <span className="font-medium text-gray-700">{article.source?.name || 'Unknown'}</span>
                            {publishedDate && <span>{publishedDate}</span>}
                            <span className="capitalize">Sentiment: {article.sentiment?.overall || 'N/A'}</span>
                          </div>
                          <div className="mt-2 flex items-center gap-2 max-w-[220px]">
                            <div className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                              <div
                                className="h-full rounded-full"
                                style={{ width: `${Math.min(biasStrength, 1) * 100}%`, backgroundColor: borderColor }}
                              />
                            </div>
                            <span className="text-xs text-gray-400 whitespace-nowrap">{biasStrength.toFixed(2)}</span>
                          </div>
                        </div>
                        <span
                          className="px-3 py-1 text-xs font-medium rounded-full whitespace-nowrap capitalize"
                          style={{ backgroundColor: `${borderColor}20`, color: borderColor }}
                        >
                          {biasDirection}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between mt-6 pt-4 border-t border-gray-100">
                <p className="text-sm text-gray-500">
                  Showing {page * ARTICLES_PER_PAGE + 1}-{Math.min((page + 1) * ARTICLES_PER_PAGE, totalArticles)} of {totalArticles}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setPage(p => Math.max(0, p - 1))}
                    disabled={page === 0}
                    className="p-2 border border-gray-300 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-50"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="text-sm text-gray-600">Page {page + 1} of {totalPages}</span>
                  <button
                    onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
                    disabled={page >= totalPages - 1}
                    className="p-2 border border-gray-300 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-50"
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