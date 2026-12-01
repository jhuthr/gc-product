# gc app styling

The visual standard for every app in this repo and for gc's own workspace. Agreed 2026-11-24. The tokens are in `react_frontend/src/theme.css`; change this document and that file together.

## The idea

gc shows many apps at once, each in a window on a canvas. Apps share one look (neutrals, type, shapes, spacing) so a workspace reads as one product. Each app also has one **hue** that tells you which app a window belongs to. gc paints it on the app's dock icon and as a stripe across its window's title bar, and inside its frame the app uses it as its **accent**: on its primary actions, the selected item, the active tab, focus rings and highlights. Everything else stays neutral, so the hue marks what matters on a screen without turning the canvas into a rainbow.

This direction is called Spectrum, in the Muted tone: each hue's saturation is lowered by about half, and every hue sits at the same lightness, so no app looks louder than another.

## Who draws what

| Part | Drawn by | Uses |
| --- | --- | --- |
| Canvas, dock, window frame and title bar | gc (`apps/workspace`) | Neutrals, plus the app's hue on the dock icon and title stripe |
| Everything inside a window | The app | Neutrals, status colors, and its own hue as its accent |

gc applies the hue to its own chrome, so an app from another deployment that never imports this stylesheet still gets its stripe and icon.

## Tokens

All names below are Tailwind v4 theme variables, so they work as classes: `bg-surface`, `text-fg`, `text-muted`, `border-line`, `rounded-control`, `text-good`. Dark mode redefines the same variables under `:root[data-theme='dark']`, so a class never needs a `dark:` twin. Do not use Tailwind's built-in grays (`gray-*`, `zinc-*`) or raw hex values in app code.

### Neutrals

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `canvas` | `#ECECEA` | `#1E1E1C` | Workspace background (gc only) |
| `canvas-dot` | `#CACAC6` | `#3A3A36` | Canvas dot grid (gc only) |
| `surface` | `#FFFFFF` | `#171716` | Window and page background |
| `surface-2` | `#F5F5F3` | `#20201E` | Selected rows, totals, inset panels |
| `raised` | `#FFFFFF` | `#262624` | gc's floating chrome: dock, toolbars, dialogs (gc only) |
| `line` | `#E2E2DF` | `#2D2D2A` | Borders, dividers, input outlines |
| `line-soft` | `#EFEFEC` | `#232321` | Row separators inside tables and lists |
| `fg` | `#171717` | `#F2F2F0` | Body text, and the background of primary buttons |
| `muted` | `#696965` | `#A3A39E` | Secondary text, labels, placeholders |
| `on-fg` | `#FFFFFF` | `#121212` | Text on a primary button |

### Status

Reserved for meaning: done, needs attention, failed, informational. Never use a status color for decoration or branding. Show status as a pill: the color as text plus the same color at about 13% opacity behind it (`text-warn bg-warn/13`).

| Token | Light | Dark |
| --- | --- | --- |
| `good` | `#15803D` | `#4ADE80` |
| `warn` | `#A16207` | `#FACC15` |
| `bad` | `#B91C1C` | `#F87171` |
| `info` | `#4338CA` | `#A5B4FC` |

### Type

- **Geist** for all text, **Geist Mono** for figures that line up in columns (money, measurements, counts) and for code. Both load from Google Fonts in `react_frontend/index.html`.
- `text-xs` (12px) for labels and table headers, `text-sm` (14px) for body, `text-base` (16px) for headings inside a window, `text-lg` (18px) for a page title. Headings are `font-semibold` with `tracking-tight`.
- Put `tabular-nums` on any column of numbers.

### Shape and density

| What | Value | Class |
| --- | --- | --- |
| Buttons, inputs, chips | 6px corners | `rounded-control` |
| Windows, panels, dialogs | 10px corners | `rounded-window` |
| Status pills | Fully round | `rounded-full` |
| Table and list rows | 34px tall | `h-8.5` |
| Buttons and inputs | 30px tall | `h-7.5` |
| Padding inside a window | 14px | `p-3.5` |
| Gap between groups | 12px | `gap-3` |

## Rules inside an app

- **The app's hue is its accent.** Set it once on the app's root element: `.stacks-app { --color-accent: var(--color-app-ember); --color-on-accent: var(--color-on-app); }`. Then use `accent` and `on-accent` like any token.
- **Where the accent goes.** A primary button is `bg-accent text-on-accent`, one per view. The selected row is `bg-accent/10` with its icon in `text-accent`. The active tab is underlined in `border-accent`. Focus rings, text selection, links in rendered text and highlighted passages use the accent.
- **Where it doesn't.** Body text, surfaces, borders and secondary buttons (`bg-surface border border-line text-fg`) stay neutral. Never use the accent for status: a status pill is always a status color.
- **Category badges may use the hues.** Where an app's own data has kinds a person tells apart at a glance (Tracks' work item types), a small badge may take one of the six app hues as a tint. Nothing larger does, and the hue never carries status.
- **Text on a tint.** A pill of colored text on a tint of the same color (`bg-warn/13 text-warn`) falls short of 4.5:1 on the canvas. Pull the text toward the foreground: `color-mix(in srgb, <color> 70%, var(--color-fg))`, as `.tracks-tint-*` does in `apps/tracks/react_frontend/style.css`.
- **Design both themes.** Every screen must work in light and dark. Using only the tokens above gets you most of the way there.

## App hues

Six hues, in the Muted tone. Light values carry white text (at least 5.9:1 contrast); dark values carry near-black `#121212` text (at least 9.2:1).

| Hue | Token | Light | Dark | Assigned to |
| --- | --- | --- | --- | --- |
| Ember | `app-ember` | `#914E39` | `#E3A981` | Stacks (`stacks`) |
| Saffron | `app-saffron` | `#7F5A3A` | `#CFB37F` | (free) |
| Moss | `app-moss` | `#536C3D` | `#A1C675` | (free) |
| Lagoon | `app-lagoon` | `#436C67` | `#81C7BB` | Diagrams (`diagrams`), proposed in DIAGRAMS_TDD.md |
| Harbor | `app-harbor` | `#416A79` | `#7EC4D3` | (free) |
| Cobalt | `app-cobalt` | `#4060A7` | `#9BB7EF` | Tracks (`tracks`) |
| None | `app-none` | `#6E6E6A` | `#A3A39E` | Any app without a hue, including apps from other deployments |

gc's own workspace app is the frame around everything, so it takes no hue.

**Assigning a hue.** A new app claims a free hue by updating the table above in the same pull request that adds the app. Lagoon, Harbor and Cobalt sit next to each other on the color wheel, so where you can, avoid giving two of them to apps that are often open side by side.

**Adding a hue.** When all six are taken, add one rather than sharing. Candidates already tried: Violet, Orchid and Berry. Rose was left out because a red primary looks like a delete action. A new hue must:

- use the same OKLCH lightness as the others (0.50 in light, 0.78 in dark) and about 55% of the vivid hue's chroma;
- reach at least 4.5:1 contrast with white text in light and with `#121212` text in dark;
- sit visibly apart from the status colors and from its neighbors on the wheel.

## Light and dark

The person picks Light, Dark or System under Appearance in gc's settings. The choice is `gc.theme` in localStorage (`light`, `dark`, or absent for System). A script in `react_frontend/index.html` reads it before the first paint and sets `data-theme="light|dark"` on `<html>`, and re-applies it when the OS setting changes or the choice changes in any page of the origin. Apps in gc's windows are the same origin, so they follow. A page on a connected deployment is another origin and follows its own OS setting. Code that must know the theme outside CSS reads `document.documentElement.dataset.theme` (see `useDark` in `apps/diagrams/react_frontend/MermaidDiagram.tsx`).

## Not built yet

- `--color-accent` is neutral (`fg`) until an app sets it, so an app that hasn't chosen a hue still looks right.

- gc's chrome (canvas, dock, window frames, settings, Kai's panel) uses the tokens above and follows dark mode. Chrome that floats over the canvas sits on `raised`, lighter than the canvas in dark mode, with its hairline and shadow from `apps/workspace/react_frontend/style.css` (`gc-float`, `gc-dialog`); its hovers and dividers are `fg` at low opacity (`hover:bg-fg/6`, `border-fg/10`), so they hold on either theme. Its icons are one stroke set in `apps/workspace/react_frontend/icons.tsx`. The dock paints each app's icon in its hue (`hueTileOf` in `apps/workspace/react_frontend/shared.tsx`, by app id). The title stripe is not drawn yet: a framed app reports only its address, and most pages are entity pages (`/e/…`), so gc cannot tell which app a window shows without the frame saying so.
- A hue is assigned only in this table. When the first app from another deployment needs one, add a hue field to the catalog entry so a deployment can declare it, falling back to `app-none`.
