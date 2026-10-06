import { test } from 'node:test';
import assert from 'node:assert/strict';
import { biasPieData, showTimelineDots, COLORS } from './chartData.js';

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
