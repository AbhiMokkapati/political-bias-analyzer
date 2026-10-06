// Pure chart helpers, kept out of App.jsx so they can be unit-tested with
// `node --test` (no DOM/React needed) and so App.jsx only exports a component.

// Bias (liberal/conservative) is a diverging pair with a neutral ink-adjacent
// midpoint; sentiment reuses the same neutral but its own good/serious pair
// so it never visually collides with the bias colors when both charts are
// on screen together. Treated as real newsprint ink, not pastel SaaS tints.
export const COLORS = {
  liberal: '#2547c9',
  conservative: '#b5342a',
  neutral: '#8c8570',
  unknown: '#c9c0a4',
  positive: '#3f6b1f',
  negative: '#b5591f'
};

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
