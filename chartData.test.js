import { test } from 'node:test';
import assert from 'node:assert/strict';
import { biasPieData, showTimelineDots, COLORS, NEUTRAL_TEXT, leanTextColor, classifyLean, leanSummary } from './chartData.js';
import tailwind from './tailwind.config.js';

test('every pie slice keeps its own category color when other categories are zero', () => {
  // Conservative = 0 is the case that used to shift every later color by one:
  // Neutral was painted conservative-red and Unknown neutral-grey.
  const slices = biasPieData({ liberal: 3, conservative: 0, neutral: 2, unknown: 1 });
  assert.deepEqual(
    slices.map((s) => [s.name, s.fill]),
    [['Liberal', COLORS.liberal], ['Neutral', COLORS.neutral], ['Unknown', COLORS.unknown]]
  );
});

test('colors are right for every zero/non-zero combination', () => {
  const expected = { Liberal: COLORS.liberal, Conservative: COLORS.conservative, Neutral: COLORS.neutral, Unknown: COLORS.unknown };
  for (let mask = 1; mask < 16; mask++) {
    const breakdown = {
      liberal: mask & 1 ? 4 : 0,
      conservative: mask & 2 ? 4 : 0,
      neutral: mask & 4 ? 4 : 0,
      unknown: mask & 8 ? 4 : 0
    };
    for (const slice of biasPieData(breakdown)) {
      assert.equal(slice.fill, expected[slice.name], `${slice.name} with mask ${mask}`);
    }
  }
});

test('missing or empty breakdowns produce no slices', () => {
  assert.deepEqual(biasPieData(undefined), []);
  assert.deepEqual(biasPieData({}), []);
});

test('single-point and short timelines show dots so something is drawn', () => {
  assert.equal(showTimelineDots([{ date: '2026-10-05' }]), true);
  assert.equal(showTimelineDots([{}, {}]), true);
  assert.equal(showTimelineDots([{}, {}, {}]), false);
});

test('lean classification uses one threshold and text-safe colors', () => {
  assert.equal(classifyLean(0.5).label, 'Liberal');
  assert.equal(classifyLean(-0.5).label, 'Conservative');
  assert.equal(classifyLean(0.2).label, 'Neutral');
  assert.equal(classifyLean(-0.2).label, 'Neutral');
  assert.equal(leanTextColor('unknown'), NEUTRAL_TEXT);
  assert.equal(leanTextColor('neutral'), NEUTRAL_TEXT);
  assert.equal(leanTextColor('liberal'), COLORS.liberal);
});

test('leanSummary reports shares of all articles and handles empty data', () => {
  assert.equal(leanSummary({}), null);
  const s = leanSummary({ liberal: 1, conservative: 1, neutral: 1, unknown: 1 });
  assert.equal(s.total, 4);
  assert.equal(s.liberalPct, 25);
  assert.equal(s.otherPct, 50);
});

// --- Design tokens (DESIGN.md): contrast is a contract, not a vibe ---------
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const palette = tailwind.theme.extend.colors;

test('every text color passes WCAG AA (4.5:1) on the page background', () => {
  for (const [name, hex] of Object.entries({
    ink: palette.ink,
    'ink-soft': palette['ink-soft'],
    'ink-faint': palette['ink-faint'],
    liberal: palette.liberal,
    conservative: palette.conservative,
    'neutral text': NEUTRAL_TEXT
  })) {
    assert.ok(contrast(hex, palette.paper) >= 4.5, `${name} ${hex} is ${contrast(hex, palette.paper).toFixed(2)}:1`);
  }
});

test('input and button borders are visible (3:1 non-text contrast)', () => {
  assert.ok(contrast(palette.control, palette.paper) >= 3, `control border is ${contrast(palette.control, palette.paper).toFixed(2)}:1`);
});

test('chart colors and Tailwind tokens agree', () => {
  assert.equal(COLORS.liberal, palette.liberal);
  assert.equal(COLORS.conservative, palette.conservative);
  assert.equal(NEUTRAL_TEXT, palette['ink-soft']);
});

test('the UI source contains no text below 14px and no heavy borders', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /text-\[(?:[0-9]|1[0-3])px\]/, 'arbitrary sub-14px text size');
  assert.doesNotMatch(app, /\btext-xs\b/, 'text-xs renders below 14px');
  assert.doesNotMatch(app, /\bborder-(?:2|4|8)\b|\bborder-[tblr]-(?:2|4|8)\b/, 'thick border');
  assert.doesNotMatch(app, /font-mono|uppercase/, 'monospace/uppercase label styling');
});
