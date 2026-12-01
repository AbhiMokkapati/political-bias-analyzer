// Dashboard. Layout and tokens are documented in DESIGN.md (Editorial direction).
import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { BarChart, Bar, PieChart, Pie, Cell, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { RefreshCw, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { COLORS, NEUTRAL_TEXT, biasPieData, showTimelineDots, leanTextColor, classifyLean, leanSummary } from './chartData.js';
import { useApi } from './useApi.js';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';
const ARTICLES_PER_PAGE = 10;

const AXIS_TICK = { fontSize: 14, fill: NEUTRAL_TEXT };

// Recharts colors label/legend text with the series color by default, which
// leaves pale series (Unknown, Neutral) unreadable. Keep text in ink; the swatch
// carries the color.
const legendText = (value) => <span style={{ color: NEUTRAL_TEXT }}>{value}</span>;
const PieLabel = ({ x, y, textAnchor, name, percent }) => (
  <text x={x} y={y} textAnchor={textAnchor} dominantBaseline="central" fill={NEUTRAL_TEXT} fontSize={14}>
    {`${name} ${(percent * 100).toFixed(0)}%`}
  </text>
);
const CONTROL = 'min-h-11 rounded-md border border-control bg-paper px-3 text-sm text-ink';
const BUTTON_PRIMARY = 'inline-flex min-h-11 items-center gap-2 rounded-md bg-ink px-4 text-sm font-semibold text-paper hover:bg-ink-soft disabled:opacity-50';
const BUTTON_QUIET = 'inline-flex min-h-11 items-center gap-1 rounded-md border border-control px-3 text-sm font-medium text-ink hover:bg-ink hover:text-paper disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink';

const Figure = ({ label, value }) => (
  <div>
    <dt className="text-sm text-ink-soft">{label}</dt>
    <dd className="mt-1 font-display text-4xl font-semibold tabular-nums leading-none">{value}</dd>
  </div>
);

// Lead statement + one thin bar: the single thing a reader of a bias tracker
// wants at a glance, written as a sentence rather than a dashboard widget.
const OverallLean = ({ biasBreakdown }) => {
  const summary = leanSummary(biasBreakdown);
  if (!summary) return null;
  const { total, liberalPct, conservativePct, otherPct } = summary;
  const description = `${liberalPct.toFixed(0)}% liberal, ${conservativePct.toFixed(0)}% conservative, ${otherPct.toFixed(0)}% neutral or unknown`;

  return (
    <section aria-labelledby="lean-heading">
      <h2 id="lean-heading" className="text-sm font-semibold text-ink-soft">The overall lean</h2>
      <p className="mt-3 max-w-3xl font-display text-3xl font-semibold leading-tight sm:text-4xl">
        Of {total.toLocaleString()} articles,{' '}
        <span style={{ color: COLORS.liberal }}>{liberalPct.toFixed(0)}% lean liberal</span> and{' '}
        <span style={{ color: COLORS.conservative }}>{conservativePct.toFixed(0)}% lean conservative</span>.
      </p>
      <p className="mt-2 text-ink-soft">The rest read as neutral or could not be classified.</p>
      <div role="img" aria-label={description} className="mt-6 flex h-3 overflow-hidden rounded-full bg-rule">
        <div style={{ width: `${liberalPct}%`, backgroundColor: COLORS.liberal }} />
        <div style={{ width: `${otherPct}%`, backgroundColor: COLORS.unknown }} />
        <div style={{ width: `${conservativePct}%`, backgroundColor: COLORS.conservative }} />
      </div>
    </section>
  );
};

const LoadingSkeleton = () => (
  <div aria-busy="true" aria-live="polite" className="space-y-12">
    {/* The backend sleeps when idle (Render free tier); the first load can take up to a minute. */}
    <p className="text-sm text-ink-soft">Loading the latest analysis. The first visit in a while can take up to a minute while the server wakes up.</p>
    <div className="space-y-4">
      <div className="h-4 w-32 rounded bg-rule motion-safe:animate-pulse" />
      <div className="h-10 w-full max-w-3xl rounded bg-rule motion-safe:animate-pulse" />
      <div className="h-3 w-full rounded-full bg-rule motion-safe:animate-pulse" />
    </div>
    <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
      {[0, 1, 2, 3].map((i) => <div key={i} className="h-16 rounded bg-rule motion-safe:animate-pulse" />)}
    </div>
  </div>
);

const Dashboard = () => {
  const [dateRange, setDateRange] = useState('7');
  const [reloadToken, setReloadToken] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [biasFilter, setBiasFilter] = useState('');
  const [sentimentFilter, setSentimentFilter] = useState('');
  const [page, setPage] = useState(0);

  // Stats and the article list are separate requests so filtering/paging the
  // list never re-fetches or re-renders the charts.
  const statsQuery = useApi(`${API_BASE_URL}/stats/dashboard`, { days: dateRange }, reloadToken, 'Could not load the analysis. The server may still be waking up; try again in a minute.');
  const articlesParams = { limit: ARTICLES_PER_PAGE, skip: page * ARTICLES_PER_PAGE };
  if (search) articlesParams.search = search;
  if (biasFilter) articlesParams.biasDirection = biasFilter;
  if (sentimentFilter) articlesParams.sentiment = sentimentFilter;
  const articlesQuery = useApi(`${API_BASE_URL}/articles`, articlesParams, reloadToken, 'Could not load articles.');

  const stats = statsQuery.data?.data;
  const articles = articlesQuery.data?.articles || [];
  const totalArticles = articlesQuery.data?.total || 0;
  const totalPages = Math.max(1, Math.ceil(totalArticles / ARTICLES_PER_PAGE));
  const hasActiveFilters = Boolean(search || biasFilter || sentimentFilter);

  // Debounce the search box so we're not hitting the API on every keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(0);
      setSearch(searchInput.trim());
    }, 400);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const retry = () => setReloadToken((n) => n + 1);

  // Recompute today's aggregates on the server, then re-fetch everything.
  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await axios.post(`${API_BASE_URL}/stats/update`);
    } catch (err) {
      console.error('Error refreshing:', err.message);
    }
    retry();
    setRefreshing(false);
  };

  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setBiasFilter('');
    setSentimentFilter('');
    setPage(0);
  };

  const showMain = stats && !statsQuery.error;

  return (
    <div className="min-h-screen">
      <header className="mx-auto max-w-5xl px-4 pb-4 pt-12 sm:px-6">
        <div className="flex flex-col justify-between gap-8 md:flex-row md:items-end">
          <div>
            <h1 className="font-display text-4xl font-bold leading-tight tracking-tight sm:text-5xl">Political Bias Analyzer</h1>
            <p className="mt-3 max-w-xl text-lg text-ink-soft">
              How the news leans and how it sounds: political lean and sentiment for articles from GNews, The Guardian and the New York Times, re-scored every six hours.
            </p>
          </div>
          <div className="flex gap-3">
            <select
              value={dateRange}
              aria-label="Date range"
              onChange={(e) => setDateRange(e.target.value)}
              className={CONTROL}
            >
              <option value="1">Last 24 hours</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
            </select>
            <button onClick={handleRefresh} disabled={refreshing} className={BUTTON_PRIMARY}>
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
              {refreshing ? 'Refreshing' : 'Refresh'}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pb-16 pt-12 sm:px-6">
        {statsQuery.error && (
          <div role="alert" className="max-w-md py-16">
            <h2 className="font-display text-2xl font-semibold">Can&rsquo;t reach the data</h2>
            <p className="mt-2 text-ink-soft">{statsQuery.error}</p>
            <button onClick={retry} className={`${BUTTON_PRIMARY} mt-6`}>Try again</button>
          </div>
        )}

        {!statsQuery.error && !stats && statsQuery.loading && <LoadingSkeleton />}

        {!statsQuery.error && !stats && !statsQuery.loading && (
          <div className="max-w-md py-16">
            <h2 className="font-display text-2xl font-semibold">No analysis yet</h2>
            <p className="mt-2 text-ink-soft">Run the Python analyzer to populate data.</p>
          </div>
        )}

        {showMain && (
          <div aria-busy={statsQuery.loading} className={`space-y-16 transition-opacity ${statsQuery.loading ? 'opacity-60' : ''}`}>
            <OverallLean biasBreakdown={stats.biasBreakdown} />

            <dl className="grid grid-cols-2 gap-x-8 gap-y-8 sm:grid-cols-4">
              <Figure label="Articles analyzed" value={stats.totalArticles?.toLocaleString() || '0'} />
              <Figure label="Average bias strength" value={stats.avgBiasScore?.toFixed(2) || '0.00'} />
              <Figure label="Leaning liberal" value={stats.biasBreakdown?.liberal || 0} />
              <Figure label="Leaning conservative" value={stats.biasBreakdown?.conservative || 0} />
            </dl>

            <div className="grid grid-cols-1 gap-12 lg:grid-cols-2">
              <section aria-labelledby="distribution-heading">
                <h2 id="distribution-heading" className="font-display text-2xl font-semibold">Bias distribution</h2>
                {stats.biasBreakdown && (
                  <ResponsiveContainer width="100%" height={300}>
                    <PieChart>
                      <Pie
                        data={biasPieData(stats.biasBreakdown)}
                        cx="50%"
                        cy="50%"
                        labelLine={false}
                        label={PieLabel}
                        outerRadius={100}
                        dataKey="value"
                        stroke="none"
                      >
                        {biasPieData(stats.biasBreakdown).map((slice) => (
                          <Cell key={slice.name} fill={slice.fill} />
                        ))}
                      </Pie>
                      <Legend formatter={legendText} />
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                )}
              </section>

              <section aria-labelledby="sentiment-heading">
                <h2 id="sentiment-heading" className="font-display text-2xl font-semibold">Sentiment</h2>
                {stats.sentimentBreakdown && (
                  <ResponsiveContainer width="100%" height={300}>
                    <BarChart
                      data={[
                        { sentiment: 'Positive', count: stats.sentimentBreakdown.positive },
                        { sentiment: 'Negative', count: stats.sentimentBreakdown.negative },
                        { sentiment: 'Neutral', count: stats.sentimentBreakdown.neutral }
                      ]}
                    >
                      <CartesianGrid stroke="#e3ded0" vertical={false} />
                      <XAxis dataKey="sentiment" tick={AXIS_TICK} tickLine={false} axisLine={false} />
                      <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} allowDecimals={false} />
                      <Tooltip />
                      <Bar dataKey="count" radius={[3, 3, 0, 0]}>
                        <Cell fill={COLORS.positive} />
                        <Cell fill={COLORS.negative} />
                        <Cell fill={COLORS.neutral} />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </section>
            </div>

            {stats.timeline && stats.timeline.length > 0 && (
              <section aria-labelledby="trend-heading">
                <h2 id="trend-heading" className="font-display text-2xl font-semibold">Bias trend over time</h2>
                <ResponsiveContainer width="100%" height={300}>
                  <LineChart data={stats.timeline}>
                    <CartesianGrid stroke="#e3ded0" vertical={false} />
                    <XAxis dataKey="date" tick={AXIS_TICK} tickLine={false} axisLine={false} />
                    <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} allowDecimals={false} />
                    <Tooltip />
                    <Legend formatter={legendText} />
                    <Line type="monotone" dataKey="liberal" name="Liberal" stroke={COLORS.liberal} strokeWidth={2} dot={showTimelineDots(stats.timeline)} />
                    <Line type="monotone" dataKey="conservative" name="Conservative" stroke={COLORS.conservative} strokeWidth={2} dot={showTimelineDots(stats.timeline)} />
                    <Line type="monotone" dataKey="neutral" name="Neutral" stroke={COLORS.neutral} strokeWidth={2} dot={showTimelineDots(stats.timeline)} />
                  </LineChart>
                </ResponsiveContainer>
              </section>
            )}

            {stats.sourceBreakdown && stats.sourceBreakdown.length > 0 && (
              <section aria-labelledby="sources-heading">
                <h2 id="sources-heading" className="font-display text-2xl font-semibold">Sources</h2>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[32rem] text-left">
                    <caption className="sr-only">Article count and average lean by source</caption>
                    <thead>
                      <tr className="border-b border-rule text-sm text-ink-soft">
                        <th scope="col" className="py-3 pr-4 font-medium">Source</th>
                        <th scope="col" className="py-3 pr-4 text-right font-medium">Articles</th>
                        <th scope="col" className="py-3 pr-4 text-right font-medium">Average bias</th>
                        <th scope="col" className="py-3 font-medium">Tendency</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule">
                      {stats.sourceBreakdown.map((source) => {
                        const lean = classifyLean(source.avgBias);
                        return (
                          <tr key={source.source}>
                            <th scope="row" className="py-3 pr-4 font-semibold">{source.source}</th>
                            <td className="py-3 pr-4 text-right tabular-nums text-ink-soft">{source.count}</td>
                            <td className="py-3 pr-4 text-right tabular-nums text-ink-soft">{source.avgBias.toFixed(2)}</td>
                            <td className="py-3 font-semibold" style={{ color: lean.color }}>{lean.label}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        )}

        <section aria-labelledby="articles-heading" className="mt-16">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div>
              <h2 id="articles-heading" className="font-display text-2xl font-semibold">Articles</h2>
              <p className="mt-1 text-sm text-ink-soft">All analyzed articles, newest first. The date range above applies to the figures and charts only.</p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" aria-hidden="true" />
                <input
                  type="search"
                  value={searchInput}
                  aria-label="Search article titles"
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search titles"
                  className={`${CONTROL} w-full pl-9 placeholder:text-ink-faint sm:w-56`}
                />
              </div>
              <select
                value={biasFilter}
                aria-label="Filter by bias"
                onChange={(e) => { setBiasFilter(e.target.value); setPage(0); }}
                className={CONTROL}
              >
                <option value="">All bias</option>
                <option value="liberal">Liberal</option>
                <option value="conservative">Conservative</option>
                <option value="neutral">Neutral</option>
              </select>
              <select
                value={sentimentFilter}
                aria-label="Filter by sentiment"
                onChange={(e) => { setSentimentFilter(e.target.value); setPage(0); }}
                className={CONTROL}
              >
                <option value="">All sentiment</option>
                <option value="positive">Positive</option>
                <option value="negative">Negative</option>
                <option value="neutral">Neutral</option>
              </select>
              {hasActiveFilters && (
                <button onClick={clearFilters} className="min-h-11 px-2 text-sm font-medium text-ink-soft underline underline-offset-4 hover:text-ink">
                  Clear filters
                </button>
              )}
            </div>
          </div>

          <div className="mt-6" aria-busy={articlesQuery.loading}>
            {articlesQuery.error ? (
              <div role="alert" className="py-12">
                <p className="text-ink-soft">{articlesQuery.error}</p>
                <button onClick={retry} className={`${BUTTON_PRIMARY} mt-4`}>Try again</button>
              </div>
            ) : !articlesQuery.data && articlesQuery.loading ? (
              <p className="py-12 text-ink-soft">Loading articles&hellip;</p>
            ) : articles.length === 0 ? (
              <p className="py-12 text-ink-soft">
                {hasActiveFilters ? 'No articles match your filters.' : 'No articles yet. Run the Python analyzer to populate data.'}
              </p>
            ) : (
              <>
                <ul className={`divide-y divide-rule border-y border-rule transition-opacity ${articlesQuery.loading ? 'opacity-60' : ''}`}>
                  {articles.map((article) => {
                    const direction = article.bias?.direction || 'unknown';
                    const strength = article.bias?.strength || 0;
                    const publishedDate = article.publishedAt
                      ? new Date(article.publishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
                      : null;
                    return (
                      <li key={article._id || article.url} className="py-5">
                        <a
                          href={article.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-display text-xl font-semibold leading-snug underline-offset-4 hover:underline"
                        >
                          {article.title}
                        </a>
                        <p className="mt-1 text-sm text-ink-soft">
                          <span className="font-semibold text-ink">{article.source?.name || 'Unknown source'}</span>
                          {publishedDate && <> &middot; {publishedDate}</>}
                          {' '}&middot; Sentiment: {article.sentiment?.overall || 'not available'}
                        </p>
                        <p className="mt-2 flex items-center gap-3 text-sm">
                          <span className="font-semibold capitalize" style={{ color: leanTextColor(direction) }}>{direction}</span>
                          <span aria-hidden="true" className="h-1.5 w-28 overflow-hidden rounded-full bg-rule">
                            <span className="block h-full" style={{ width: `${Math.min(strength, 1) * 100}%`, backgroundColor: COLORS[direction] || COLORS.unknown }} />
                          </span>
                          <span className="tabular-nums text-ink-soft">Strength {strength.toFixed(2)}</span>
                        </p>
                      </li>
                    );
                  })}
                </ul>

                <nav aria-label="Article pages" className="mt-6 flex flex-wrap items-center justify-between gap-4">
                  <p className="text-sm text-ink-soft">
                    Showing {page * ARTICLES_PER_PAGE + 1}&ndash;{Math.min((page + 1) * ARTICLES_PER_PAGE, totalArticles)} of {totalArticles}
                  </p>
                  <div className="flex items-center gap-3">
                    <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} className={BUTTON_QUIET}>
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Previous
                    </button>
                    <span className="text-sm text-ink-soft">Page {page + 1} of {totalPages}</span>
                    <button onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1} className={BUTTON_QUIET}>
                      Next <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </nav>
              </>
            )}
          </div>
        </section>

        <footer className="mt-24 max-w-2xl border-t border-rule pt-6 text-sm text-ink-soft">
          Lean is estimated by matching language patterns in each article&rsquo;s title and opening text (the first 80 words), and sentiment comes from a language model. Treat both as signals about wording, not verdicts on a source&rsquo;s accuracy.
        </footer>
      </main>
    </div>
  );
};

export default Dashboard;
