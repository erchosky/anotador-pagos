# DESIGN_REFERENCE

Three concrete references, used as guides, never copied.

## 1. Navigation and information density — **Linear (mobile + desktop)**
What we take: a quiet chrome that never competes with content; one accent colour
used sparingly for the primary action; compact rows with strong typographic
hierarchy instead of boxes inside boxes; keyboard-first affordances on desktop.
What we reject: its density on mobile forms — our forms stay generous and
thumb-reachable.

## 2. Money presentation — **Apple Wallet / Card statements**
What we take: one hero number per screen, tabular figures, secondary metrics as
small labelled pairs beneath; status expressed as a short word plus an icon, not
a colour blob; transaction lists as flat rows with a leading category glyph, a
title, a right-aligned amount and a muted date.
What we reject: skeuomorphic cards and gradient hero panels.

## 3. Reading long content — **Notion (published page view)**
What we take: comfortable measure (~68ch), clear block rhythm, images that
breathe, an unobtrusive comment affordance at the end of the content.
What we reject: the editor's chrome — our editor is a small, purposeful block
editor with an explicit block picker, not a slash-command surface.

## Consequences for our design system

- Tokens: `--space-*` (4px scale), `--radius-*` (6/10/16), `--font-*`
  (system stack + tabular numerals for money), semantic colours
  (`--bg`, `--surface`, `--border`, `--text`, `--muted`, `--accent`,
  `--positive`, `--warning`, `--danger`), two elevation levels only.
- Light / Dark / System, defined as CSS variables on `:root` and
  `[data-theme]`, respecting `prefers-color-scheme`.
- Status is always icon + text + colour (§107).
- Mobile: lists and cards. Desktop: tables where scanning matters (§273).
- No glassmorphism, no gradients as decoration, no neon, one accent hue.
- Every screen fits the QA checklist in UX_FLOWS §14.
