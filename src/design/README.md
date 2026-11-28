# Summit design system

## Foundations

`src/index.css` owns the semantic colour tokens, type scale, spacing, card treatments, controls and the responsive frame. `src/styles/features.css` styles the newer pages with the same tokens. Light mode uses warm off-white `#f6f7ed`, white cards and charcoal `#1f1f1f`; dark mode overrides the same tokens through `data-theme="dark"`.

General Sans is hosted locally with Inter and system sans fallbacks (`public/fonts`).

Use semantic Tailwind colours (`text-ink`, `text-muted`, `bg-surface`, `bg-subtle`, `border-line`) rather than fixed shades. Colour carries meaning: status (good, warning, bad) and chart series (`--series-1` to `--series-5`, ink first). Cards use a 24px radius; buttons, tabs and chips are pills.

## Shared components

- `PageHeading`, `Panel`, `MetricCard`, `Stat`, `CompareStat`: headings, content panels, headline numbers, and numbers compared with the previous period.
- `Chart`: lines, bars, areas and scatter on shared axes with a hover tooltip, optional drag-to-zoom, a second scale, reference bands, trend lines and click-through to an activity. Custom SVG; there is no chart dependency. `TrendChart` is a thin wrapper for simple dated series.
- `RangeControl` with `useRange`: 7D / 30D / 90D / 6M / 1Y / All / Custom, and "compare with previous period" where a page supports it.
- `SourceTag`, `EvidenceList`: say where a number comes from (Garmin, FIT file, Hevy, Summit calculation) and list the numbers behind a statement.
- `Tabs`, `StatusPill`, `ScoreGauge`, `GoalDonut`, `Sparkline`, `DataState`, `EmptyView`, `ActivityTable`.

## Rules

- A page shows a handful of charts, grouped by question; more detail goes behind a tab or a selector, not further down the page.
- Every calculated number is tagged as a Summit calculation and says how it is calculated. Missing measurements show as "—" or "not recorded", and charts leave gaps.
- Empty states say what is missing and what to do about it.
- Demo data is always announced by the banner in `Layout`.
