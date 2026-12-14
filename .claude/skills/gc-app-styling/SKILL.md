---
name: gc-app-styling
description: gc's visual standard (Block) for every app in apps/ and for the workspace shell, on desktop and phone. Use before building a new app's frontend, adding or restyling any screen, making a screen work on phones, choosing colors, fonts, spacing or corner radii, adding buttons, tabs, lists or section headings, claiming an app hue, or touching react_frontend/src/theme.css or apps/workspace chrome.
---

# gc app styling (Block)

The standard is `docs/APP_STYLING.md`, and the tokens are in
`react_frontend/src/theme.css`. Read the doc before you change UI. If the doc
and this skill disagree, the doc wins: fix this skill in the same change.

## What Block is

- Graphite on white, a touch cool, with a dark theme on the same token names.
- 4px controls (`rounded-control`), 6px windows and panels (`rounded-window`).
- Inter for text. JetBrains Mono for IDs, dates, versions, figures and section labels.
- Each app has one **hue**. gc fills the app's window title bar and dock tile with it.
  Inside the app, the hue is its **accent**. Everything else stays neutral.

## Every screen

1. **Use tokens only.** Use `bg-surface`, `bg-surface-2`, `bg-canvas`, `text-fg`, `text-muted`,
   `border-line`, `border-line-soft`, and the status colors `good`, `warn`, `bad` and `info`.
   Never use raw hex values, Tailwind grays (`gray-*`, `zinc-*`) or `dark:` variants:
   dark mode redefines the same tokens.
2. **Primary buttons are graphite:** `bg-fg text-on-fg`, one per view. Their icon may take
   `text-accent`. Secondary buttons are `bg-surface border border-line text-fg`.
3. **The accent goes on:**
   - the selected row: `bg-accent/10` with `shadow-[inset_3px_0_0_var(--color-accent)]`
   - the active tab: `font-semibold`, 3px underline in the accent
   - focus rings, text selection, links, highlights, and counts that need attention

   Never use the accent for status or decoration.
4. **Status is a pill:** the status color as text on 13% of the same color
   (`bg-warn/13 text-warn`). Status colors carry meaning only.
5. **Type:**
   - Page titles (`h1`): `font-bold tracking-tight`. Other headings: `font-semibold tracking-tight`.
   - Body text: `text-sm`. Labels: `text-xs`. Number columns: add `tabular-nums`.
   - IDs, dates and versions: `font-mono` at `text-[11px]`, not uppercase.
6. **Group and section labels** (list groups, board columns, settings sections, side-panel
   fields) use the app's `LABEL` class: mono, uppercase, `text-[11px] font-semibold`,
   `tracking-[0.06em]`. Tracks exports it from `ui.tsx` and Stacks from `shared.tsx`; a new
   app defines the same constant. Labels are for structure: never use them for sentences
   or form-field labels.
7. **Density:** from `md:` up, rows are `h-8.5`–`h-9.5`, buttons and inputs `h-7.5`, padding
   inside a window `p-3.5`–`p-4`, and gaps between groups `gap-3`.
8. **Both themes and contrast:** check light and dark. Text must reach 4.5:1 on whatever is
   behind it, the canvas included. For colored text on a tint, mix it toward `fg`
   (see `.tracks-tint-*` in `apps/tracks/react_frontend/style.css`).
9. **Phones first** (Phones and tablets in the doc). Unprefixed classes are the 390px phone
   layout; `md:` (768px) and `lg:` add the wider ones, never `max-width` overrides.
   - No horizontal page scroll: wide tables and boards scroll in their own container or reflow.
   - Below `md`, multi-pane views stack or show one pane at a time; sidebars become drawers
     and side panels bottom sheets, opened from the app's header.
   - Tap targets at least 44px (`h-11`, `size-11`); inputs `text-base md:text-sm`.
   - Full height is `h-dvh`, never `h-screen`; edge-fixed bars pad by `env(safe-area-inset-*)`.
   - Hover-only actions get a tap equivalent: visible below `md`, or in a menu.

## A new app

1. **Claim a free hue** (Saffron or Harbor) in the App hues table in
   `docs/APP_STYLING.md`. In the same change, add it to `APP_HUES` and `HUE_TILES`
   in `apps/workspace/react_frontend/shared.tsx`, so its title bar and dock tile take it.
   Without that, the app gets `app-none` (grey).
2. **Set the accent once,** on the app's root class in its `style.css`:
   `.<app>-app { --color-accent: var(--color-app-<hue>); --color-on-accent: var(--color-on-app); }`
   Put that class on every root the app renders, dialogs included.
3. **Define `LABEL`** and the button variants as in Tracks' `ui.tsx`.
4. **Give the app a catalog route.** The workspace finds a window's app by its catalog route,
   or by the app id prefix of the entity's type (`<app>.<Type>`), so declare one in `routes.py`.

## Checking your work

- Run `npm test` from the project root.
- With the stack up, run `npx playwright test tracks.screens.spec.ts` from
  `react_frontend/`. It scans every Tracks view for accessibility in light and dark.
  To refresh `docs/screenshots/tracks`, add `TRACKS_SCREENSHOTS=1` in front of the command.
- A new app with several views should get a screens spec of its own in the same shape.
- Before a pull request, screenshot every changed view at 390×844 and 768×1024 with
  Playwright and put the screenshots in the pull request.

## Changing the standard

Change `docs/APP_STYLING.md` and `react_frontend/src/theme.css` together. Keep the hues
at equal OKLCH lightness and chroma, and check each one's contrast with its `on-app`
text color. Update this skill if a rule above changes. It exists in two copies, kept
identical by `apps/workspace/react_frontend/tests/styling.test.ts`:

- `.agents/skills/gc-app-styling/`
- `.claude/skills/gc-app-styling/`
