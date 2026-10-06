# Design

Direction: **Editorial / content-first.** Text leads and chrome gets out of the
way. This is a tool people read, not a control panel, so the page is set like a
well-made article: a headline, a lead sentence, then supporting figures, charts,
a table and a list.

Tokens live in `tailwind.config.js` (single source of truth). Chart colors that
SVG needs as plain values live in `chartData.js`; `chartData.test.js` fails if the
two drift apart or if a text color stops passing contrast.

## Palette

| Token | Value | Use |
|---|---|---|
| `paper` | `#fbfaf6` | Page background |
| `ink` | `#1a1814` | Primary text |
| `ink-soft` | `#4d483d` | Secondary text, chart labels (7:1+) |
| `ink-faint` | `#6b6554` | Tertiary text, placeholders (4.5:1+) |
| `rule` | `#e3ded0` | Hairline dividers and bar tracks (decorative only) |
| `control` | `#857f6c` | Borders of inputs and buttons (3:1+) |
| `liberal` / `conservative` | `#2547c9` / `#b5342a` | The only hues allowed in running text |

Chart-only fills: neutral `#7a7768`, unknown `#c4bba0`, positive `#3f6b1f`,
negative `#b5591f`. These are too light or too low-contrast to use as text;
text that names neutral/unknown uses `ink-soft`.

## Type

One deliberate pair: **Fraunces** (headings, large figures, article titles) and
**Archivo** (everything else). Weights: Fraunces 400/600/700, Archivo 400/500/600.
Body text is 17px (`html { font-size: 17px }`), line-height 1.6; nothing renders
below 14px.

## Spacing

One scale: 4 / 8 / 16 / 24 / 32 / 48 / 64 (Tailwind 1 / 2 / 4 / 6 / 8 / 12 / 16).
Tight (8-16) within a group, 64 between page sections, content width `max-w-5xl`.

## Structure rules

- **No cards.** Sections are separated by space, not boxes. The only borders are
  table/list hairlines (`rule`), form controls (`control`, 1px) and one divider
  above the footer.
- **Vary the form per section:** lead sentence + bar, a row of plain figures, two
  charts side by side, a full-width trend, a table, a list.
- **Quiet the secondary elements** (smaller, softer color) instead of enlarging
  the primary one.
- **One primary button style** (filled ink) and one quiet style (1px outline).
  Tap targets are at least 44px tall.
- **Color means something.** Blue/red appear only for lean. No decorative icons,
  gradients, glows, eyebrow labels, monospace or all-caps labels.
- **Motion:** no decorative animation. Loading skeletons pulse only when the user
  has not asked for reduced motion.

## States

Loading (skeleton on first load, dimmed content on refetch), error (message plus
"Try again", separately for the figures and the article list), empty (says what to
do next), and filtered-empty ("No articles match your filters"). All exist in
`App.jsx`.

## Accessibility

Each section has a labelled heading; the lean bar has a text alternative; the
table has a caption and column/row headers; all controls have accessible names.
Contrast is enforced by `chartData.test.js`.

## Before shipping a UI change

1. `npm test` (contrast, token sync, no sub-14px text, no heavy borders).
2. Check at 375px wide: no horizontal scroll, controls at least 44px.
3. Re-read the "vibe-coded tells" list (numbered step lists, stat-banner rows used
   as decoration, emoji/status dots, gradients, vague copy) against your own output.
