// Pure chart/label helpers, kept out of App.jsx so they can be unit-tested with
// `node --test` (no DOM/React needed) and so App.jsx only exports a component.
// Hex values for text/borders live in tailwind.config.js; these are the colors
// the SVG charts need as plain values (a test keeps the two in sync).

// Bias (liberal/conservative) is a diverging pair with a quiet neutral between;
// sentiment uses its own good/serious pair so the two charts never share a hue.
export const COLORS = {
  liberal: '#2547c9',
  conservative: '#b5342a',
  neutral: '#7a7768',
  unknown: '#c4bba0',
  positive: '#3f6b1f',
  negative: '#b5591f'
};

// Neutral/unknown marks are too light to read as text, so text that names them
// uses ink-soft; only liberal/conservative carry a hue in running text.
export const NEUTRAL_TEXT = '#4d483d';

export function leanTextColor(direction) {
  if (direction === 'liberal') return COLORS.liberal;
  if (direction === 'conservative') return COLORS.conservative;
  return NEUTRAL_TEXT;
}

// Classifies a source's average bias score (liberal minus conservative) using
// the same threshold everywhere it is shown, so the dashboard never disagrees
// with itself.
export const LEAN_THRESHOLD = 0.2;
export function classifyLean(avgBias) {
  if (avgBias > LEAN_THRESHOLD) return { label: 'Liberal', color: COLORS.liberal };
  if (avgBias < -LEAN_THRESHOLD) return { label: 'Conservative', color: COLORS.conservative };
  return { label: 'Neutral', color: NEUTRAL_TEXT };
}

// Slices for the Bias Distribution pie. Each slice carries its own color:
// zero-count categories are dropped, so colors cannot be assigned by position
// (dropping "Conservative" used to repaint the Neutral slice conservative-red).
export function biasPieData(biasBreakdown) {
  const b = biasBreakdown || {};
  return [
    { name: 'Liberal', value: b.liberal || 0, fill: COLORS.liberal },
    { name: 'Conservative', value: b.conservative || 0, fill: COLORS.conservative },
    { name: 'Neutral', value: b.neutral || 0, fill: COLORS.neutral },
    { name: 'Unknown', value: b.unknown || 0, fill: COLORS.unknown }
  ].filter((slice) => slice.value > 0);
}

// A line chart with a single data point draws nothing unless dots are shown
// (e.g. the "Last 24 Hours" range yields one day of stats).
export function showTimelineDots(timeline) {
  return !Array.isArray(timeline) || timeline.length < 3;
}

// Headline numbers for the lead sentence. Percentages are of all classified and
// unclassified articles; the remainder is neutral or unknown.
export function leanSummary(biasBreakdown) {
  const b = biasBreakdown || {};
  const liberal = b.liberal || 0;
  const conservative = b.conservative || 0;
  const neutral = b.neutral || 0;
  const unknown = b.unknown || 0;
  const total = liberal + conservative + neutral + unknown;
  if (total === 0) return null;
  const pct = (n) => (n / total) * 100;
  return {
    total,
    liberalPct: pct(liberal),
    conservativePct: pct(conservative),
    otherPct: pct(neutral + unknown)
  };
}
