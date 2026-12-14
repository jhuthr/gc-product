# gc app styling

The visual standard for every app in this repo and for gc's own workspace. Agreed 2026-11-24; restyled to Block 2026-12-03. The tokens are in `react_frontend/src/theme.css`; change this document and that file together. The `gc-app-styling` skill (`.agents/skills/` and `.claude/skills/`) is the working checklist drawn from this document; update it when a rule here changes. `apps/workspace/react_frontend/tests/styling.test.ts` checks that this document, `theme.css`, `APP_HUES` and the skill agree.

## The idea

gc shows many apps at once, each in a window on a canvas. Apps share one look (neutrals, type, shapes, spacing) so a workspace reads as one product. Each app also has one **hue** that tells you which app a window belongs to. gc fills the app's dock icon and its window's whole title bar with it, so windows tell apart at a glance across a busy canvas. Inside its frame the app uses its hue as its **accent**: on the selected item, the active tab, focus rings, links and highlights. Everything else stays neutral, primary buttons included, so the hue marks what matters without turning the canvas into a rainbow.

This direction is called **Block**: graphite on white, a touch cool; sharp 4px and 6px corners; Inter for text with JetBrains Mono for IDs, dates and labels; colour in solid blocks on the frame rather than washes inside it. Every hue sits at the same OKLCH lightness and chroma, so no app looks louder than another.

It was derived from principles shared by product brands with a strong visual identity, not copied from any one of them: neutrals with a temperature, one colour carrying meaning, a three-voice type system (display, body, mono), a small radius scale on a 4px grid, and a deliberate position on quiet–loud, editorial–technical and soft–sharp. Block sits loud, a little technical, and sharp.

## Who draws what

| Part | Drawn by | Uses |
| --- | --- | --- |
| Canvas, dock, window frame and title bar | gc (`apps/workspace`) | Neutrals, plus the app's hue filling its dock icon and title bar |
| Everything inside a window | The app | Neutrals, status colors, and its own hue as its accent |

gc applies the hue to its own chrome, so an app from another deployment that never imports this stylesheet still gets its title bar and icon (in `app-none` until hues can be declared; see Not built yet).

## Tokens

All names below are Tailwind v4 theme variables, so they work as classes: `bg-surface`, `text-fg`, `text-muted`, `border-line`, `rounded-control`, `text-good`. Dark mode redefines the same variables under `:root[data-theme='dark']`, so a class never needs a `dark:` twin. Do not use Tailwind's built-in grays (`gray-*`, `zinc-*`) or raw hex values in app code.

### Neutrals

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `canvas` | `#DCDDDA` | `#0C0D0E` | Workspace background (gc only) |
| `canvas-dot` | `#C6C7C3` | `#24262A` | Canvas dot grid (gc only) |
| `surface` | `#FFFFFF` | `#151618` | Window and page background |
| `surface-2` | `#F4F4F2` | `#1C1D20` | Selected rows, totals, inset panels |
| `raised` | `#FFFFFF` | `#202124` | gc's floating chrome: dock, toolbars, dialogs (gc only) |
| `line` | `#E1E2DF` | `#2A2C30` | Borders, dividers, input outlines |
| `line-soft` | `#EEEEEC` | `#202124` | Row separators inside tables and lists |
| `fg` | `#111213` | `#F3F3F2` | Body text, and the background of primary buttons (graphite) |
| `muted` | `#5A5D62` | `#9EA1A7` | Secondary text, labels, placeholders |
| `on-fg` | `#FFFFFF` | `#111213` | Text on a primary button |

### Status

Reserved for meaning: done, needs attention, failed, informational. Never use a status color for decoration or branding. Show status as a pill: the color as text plus the same color at about 13% opacity behind it (`text-warn bg-warn/13`).

| Token | Light | Dark |
| --- | --- | --- |
| `good` | `#1F7A43` | `#4ADE80` |
| `warn` | `#94620A` | `#FACC15` |
| `bad` | `#B42318` | `#F87171` |
| `info` | `#2E54C4` | `#A5B4FC` |

### Type

- **Inter** for all text (its optical sizes tighten it at heading sizes), **JetBrains Mono** for IDs, dates, breadcrumbs, section labels, figures that line up in columns (money, measurements, counts) and code. Both load from Google Fonts in `react_frontend/index.html`.
- `text-xs` (12px) for labels and table headers, `text-sm` (14px) for body, `text-base` (16px) for headings inside a window, `text-lg` to `text-2xl` for a page title. Page titles (`h1`) are `font-bold tracking-tight`; other headings `font-semibold tracking-tight`.
- Group and section labels (list groups, board columns, settings sections, side-panel fields) are mono, uppercase, `text-[11px] font-semibold` with `tracking-[0.06em]`: the technical voice. Tracks and Stacks export it as `LABEL` from `ui.tsx` and `shared.tsx`. Use it for structure, never for sentences or form-field labels. Versions, IDs and dates are mono without the uppercase.
- Put `tabular-nums` on any column of numbers.

### Shape and density

| What | Value | Class |
| --- | --- | --- |
| Buttons, inputs, chips | 4px corners | `rounded-control` |
| Windows, panels, dialogs | 6px corners | `rounded-window` |
| Status pills | Fully round | `rounded-full` |
| Table and list rows | 34px tall | `h-8.5` |
| Buttons and inputs | 30px tall | `h-7.5` |
| Padding inside a window | 14px | `p-3.5` |
| Gap between groups | 12px | `gap-3` |

These are the sizes from `md:` (768px) up. On a phone, rows, buttons and inputs are 44px tall (`h-11`) and inputs `text-base`; see Phones and tablets.

## Rules inside an app

- **The app's hue is its accent.** Set it once on the app's root element: `.stacks-app { --color-accent: var(--color-app-ember); --color-on-accent: var(--color-on-app); }`. Then use `accent` and `on-accent` like any token.
- **Where the accent goes.** The selected row is `bg-accent/10` with a 3px bar on its leading edge (`shadow-[inset_3px_0_0_var(--color-accent)]`) and its icon in `text-accent`. The active tab is `font-semibold` and underlined 3px in the accent. Counts that need attention, focus rings, text selection, links in rendered text and highlighted passages use the accent.
- **Primary buttons are graphite.** A primary button is `bg-fg text-on-fg`, one per view; its icon may take `text-accent`. The window's title bar already carries the hue, so the content doesn't repeat it on every action.
- **Where it doesn't.** Body text, surfaces, borders and secondary buttons (`bg-surface border border-line text-fg`) stay neutral. Never use the accent for status: a status pill is always a status color.
- **Category badges may use the hues.** Where an app's own data has kinds a person tells apart at a glance (Tracks' work item types), a small badge may take one of the six app hues as a tint. Nothing larger does, and the hue never carries status.
- **Text on a tint.** A pill of colored text on a tint of the same color (`bg-warn/13 text-warn`) falls short of 4.5:1 on the canvas. Pull the text toward the foreground: `color-mix(in srgb, <color> 70%, var(--color-fg))`, as `.tracks-tint-*` does in `apps/tracks/react_frontend/style.css`.
- **Design both themes.** Every screen must work in light and dark. Using only the tokens above gets you most of the way there.

## Phones and tablets

Every app and gc's own workspace work on a phone from their first version. Design at a 390px-wide phone and a 768px tablet; the framework's rules are `graphcore docs distro/frontend` (Phones and tablets), and in gc they look like this:

- **Mobile first.** Unprefixed classes are the phone layout; `md:` (768px) and `lg:` (1024px) add the wider ones. Never undo a desktop layout with `max-width` overrides.
- **No horizontal page scroll** at 390px. A table or board scrolls inside its own container (`overflow-x-auto` on a `min-w-0` wrapper) or reflows: a list's rows become cards, a board shows one column per screen.
- **Panes stack; side panels become drawers.** Below `md`, a sidebar (a tree or list to choose from) becomes a drawer from the leading edge, and a side panel (an item's details, its comments) a bottom sheet. Both are `bg-surface` with a `border-line` edge and `rounded-window` on their open corners, open from a button in the app's header, and close on a tap outside or on choosing something. Two-pane views show one pane at a time, with a back button in the header.
- **Tap targets at least 44px** below `md`: `h-11` rows, buttons and inputs, `size-11` icon buttons, then `md:h-8.5` and `md:h-7.5` for the desktop density above.
- **Inputs at 16px** below `md` (`text-base md:text-sm`), or iOS zooms the page when one takes focus.
- **Full height from the dynamic viewport.** Full-height layouts are `h-dvh`, never `h-screen` or `100vh`. Bars and buttons fixed to an edge pad by `env(safe-area-inset-*)`, such as `pb-[env(safe-area-inset-bottom)]` on the dock.
- **Nothing only on hover.** A row action that appears on hover is always visible below `md`, or in the row's menu; a tooltip's content is reachable by a tap.

Before a pull request, screenshot every view it changes at 390×844 and 768×1024, light and dark, with Playwright (as `tracks.screens.spec.ts` does), and put the screenshots in the pull request.

## App hues

Six hues. Light values carry white text (at least 4.8:1 contrast); dark values carry near-black `#111213` text (at least 8.3:1).

| Hue | Token | Light | Dark | Assigned to |
| --- | --- | --- | --- | --- |
| Ember | `app-ember` | `#A54A28` | `#EF9778` | Stacks (`stacks`) |
| Saffron | `app-saffron` | `#915D00` | `#D9A856` | (free) |
| Moss | `app-moss` | `#467922` | `#91C276` | Sandbox (`sandbox`) |
| Lagoon | `app-lagoon` | `#008073` | `#45C9BB` | Diagrams (`diagrams`) |
| Harbor | `app-harbor` | `#00779E` | `#4DC1E5` | (free) |
| Cobalt | `app-cobalt` | `#5061B3` | `#97ACFA` | Tracks (`tracks`) |
| None | `app-none` | `#5C6066` | `#A9ADB3` | Any app without a hue, including apps from other deployments |

gc's own workspace app is the frame around everything, so it takes no hue. Hues are assigned by app id in `APP_HUES` in `apps/workspace/react_frontend/shared.tsx`, as well as in this table.

**Assigning a hue.** A new app claims a free hue by updating the table above in the same pull request that adds the app. Lagoon, Harbor and Cobalt sit next to each other on the color wheel, so where you can, avoid giving two of them to apps that are often open side by side.

**Adding a hue.** When all six are taken, add one rather than sharing. Candidates already tried: Violet, Orchid and Berry. Rose was left out because a red primary looks like a delete action. A new hue must:

- use the same OKLCH lightness and chroma as the others (L 0.52, C 0.13 in light; L 0.76, C 0.115 in dark);
- reach at least 4.5:1 contrast with white text in light and with `#111213` text in dark;
- sit visibly apart from the status colors and from its neighbors on the wheel.

## Light and dark

The person picks Light, Dark or System under Appearance in gc's settings. The choice is `gc.theme` in localStorage (`light`, `dark`, or absent for System). A script in `react_frontend/index.html` reads it before the first paint and sets `data-theme="light|dark"` on `<html>`, and re-applies it when the OS setting changes or the choice changes in any page of the origin. Apps in gc's windows are the same origin, so they follow. A page on a connected deployment is another origin and follows its own OS setting. Code that must know the theme outside CSS reads `document.documentElement.dataset.theme` (see `useDark` in `apps/diagrams/react_frontend/MermaidDiagram.tsx`).

## Not built yet

- `--color-accent` is neutral (`fg`) until an app sets it, so an app that hasn't chosen a hue still looks right.

- gc's chrome (canvas, dock, window frames, settings, Kai's panel) uses the tokens above and follows dark mode. Chrome that floats over the canvas sits on `raised`, lighter than the canvas in dark mode, with its hairline and shadow from `apps/workspace/react_frontend/style.css` (`gc-float`, `gc-dialog`); its hovers and dividers are `fg` at low opacity (`hover:bg-fg/6`, `border-fg/10`), so they hold on either theme. Its icons are one stroke set in `apps/workspace/react_frontend/icons.tsx`. The dock paints each app's icon in its hue (`hueTileOf` in `apps/workspace/react_frontend/shared.tsx`, by app id). Each window's title bar is filled with the hue of the app it shows, with the app's name in small uppercase before the page title (`WindowNode.tsx`). gc works out the app from the window's address (`useWindowApp` in `shared.tsx`): an entity page (`/e/…`) belongs to the app that declares the entity's type, which gc reads only for entities on its own deployment; any other page to the app whose catalog route is the longest prefix of its path. When it cannot tell, the bar is `app-none` with the page title alone. A framed app that reported its app id over the bridge would make this exact, and would cover entity pages on connections.
- A hue is assigned only in this table. When the first app from another deployment needs one, add a hue field to the catalog entry so a deployment can declare it, falling back to `app-none`.
