---
paths:
  - "apps/vinaya-*/**"
  - "packages/ui/**"
  - "packages/cms/**"
---

# Theme variables, colours, styles and icons — Vinaya's web apps and shared packages

These rules govern every web app under `apps/vinaya-*` and the two packages they share: the UI package, `@vinaya/ui`, under `packages/ui`, and the CMS package, `@vinaya/cms`, under `packages/cms`. They are one of three UI rule files, read together: `.claude/rules/ui-components.md` (components), this file (variables, colours, radii, fonts, inline styles, icons) and `.claude/rules/ui-cms-theme.md` (how the CMS theme reaches the variables). Claude Code loads them for any file under `apps/vinaya-*`, `packages/ui` or `packages/cms`; Codex is pointed at them by the app's `AGENTS.md`. The `atta-labs/ui-rules` check runs on every pull request and catches part of them; `.claude/rules/ui-components.md` lists what it does not see.

## The rule

Colours, radii and fonts come only from the CSS variables the portal's CMS theme renders, listed below, reached through Tailwind's semantic classes or through `var()`. The CMS theme is the source of truth for that set: a variable it does not render does not exist. No UI code declares a variable of its own.

If the colour you want is not in the list, pick the listed variable whose role fits (the role tables below), or a shade of one through opacity (`bg-primary/10`, `color-mix(in oklch, var(--muted-foreground) 35%, transparent)`). Never reach for a palette class or a literal.

## The variables the CMS theme renders

`packages/cms/src/utils/theme.ts` turns a theme document into variables. A colour field's variable is its name in kebab case: a one-word field (`primary`) keeps its name, and a longer one is mapped by `FIELD_TO_CSS_VAR` in `packages/cms/src/types.ts` (`primaryForeground` becomes `--primary-foreground`). `colorFieldNames` in `packages/cms/src/utils/theme-corpus.fixture.json` is the set of colour fields every shipped theme document uses. Those are the variables below, and no others.

### Colours with a Tailwind class

Each of these has a `--color-*` line in the `@theme inline` block of `packages/ui/src/styles/globals.css`, so `bg-*`, `text-*`, `border-*`, `ring-*`, `fill-*`, `stroke-*` and the other colour utilities reach it.

| Variable | Tailwind name | Role |
| --- | --- | --- |
| `--background` / `--foreground` | `background` / `foreground` | The page canvas and its ink |
| `--card` / `--card-foreground` | `card` / `card-foreground` | A discrete content surface and its ink |
| `--popover` / `--popover-foreground` | `popover` / `popover-foreground` | A floating surface (popover, menu, dialog body) and its ink |
| `--primary` / `--primary-foreground` | `primary` / `primary-foreground` | The action, the selected item, emphasis; the ink on a primary fill |
| `--secondary` / `--secondary-foreground` | `secondary` / `secondary-foreground` | Persistent chrome (bars, strips) and its ink |
| `--muted` / `--muted-foreground` | `muted` / `muted-foreground` | A recessed fill; the quiet ink for metadata, captions, hints |
| `--accent` / `--accent-foreground` | `accent` / `accent-foreground` | The hover fill and the ink on it. Not the site's accent colour: that is `ring` |
| `--destructive` / `--destructive-foreground` | `destructive` / `destructive-foreground` | Failure and irreversible actions; the ink on a destructive fill |
| `--success` | `success` | A positive outcome: passed, merged, complete |
| `--warning` | `warning` | Needs attention: partial, revised, near a limit |
| `--border` | `border` | Every default border and divider. Too faint to be the only sign of a control |
| `--input` | `input` | A field's fill in the dark scheme, the edge of an outlined `Toggle`, a dashed placeholder. Too faint for a field's edge |
| `--ring` | `ring` | The focus line, and the site's one accent: page eyebrows, the current step, the detail in drawn icons. As a `tone` it is called `accent`, darkened in the light scheme |
| `--chart-1` … `--chart-5` | `chart-1` … `chart-5` | Categorical series in one visualization |
| `--sidebar`, `--sidebar-foreground`, `--sidebar-primary`, `--sidebar-primary-foreground`, `--sidebar-accent`, `--sidebar-accent-foreground`, `--sidebar-border`, `--sidebar-ring` | `sidebar`, `sidebar-foreground`, … | The sidebar component only |

### Which colour for what

Pair a surface with its own ink: `bg-card` with `text-card-foreground`, `bg-primary` with `text-primary-foreground`. A status (`success`, `warning`, `destructive`) names an outcome, never a mood. Prefer the component or prop; the class is for the rare part that has none.

| You need | Use | Not |
| --- | --- | --- |
| Text on the page or a surface | The surface's own ink; `tone='foreground'` inside a muted parent | A faded ink (`text-foreground/40`) |
| Quiet text: a caption, a time, a hint | `tone='muted'`, at full strength | `text-muted-foreground/70` |
| A label above a title | `Text variant='eyebrow'`, `tone='muted'` | The accent, except for the page's own name in `ShowcaseHead` |
| Words in the accent | `tone='accent'`, or `text-ring-ink` where there is no prop. It reads at any size; still keep small accent words to the page's own eyebrow | `text-ring` |
| The main action | `Button`, one to a view | `ring` as a fill |
| Any other action | `Button variant='outline'` or `'ghost'` | A second `default` button beside the first |
| The fill under a pointer | The component's own hover; `bg-accent text-accent-foreground` in a new one | `accent` alone for a chosen item in new code: it is too close to the surface |
| The chosen item | A `primary` fill with everything on it in `primary-foreground`; or full ink with a line under or beside it. The current page or step in a navigation list may take the accent as its ink (`text-ring-ink`), together with `aria-current`. A chosen control (a pressed toggle, a picked tab, a selected option) is marked by `primary` or the `accent` fill, never by accent ink alone. | Accent ink alone on a chosen control; muted ink left on the `primary` fill |
| A status in words | `tone='success'` or `'destructive'`, on the page, a card, a popover or `secondary` | Either one on `muted` |
| Waiting, in words | Plain ink beside a `Badge variant='status' tone='warning'`; or `tone='warning'`, or `text-warning-ink` where there is no prop, at any size | `text-warning`: unreadable on light |
| A soft status fill | The tint with plain ink, as `Badge variant='status'` and `Card variant='warning'` do: `border-success/40 bg-success/12 text-foreground` | Status ink on its own tint. The one exception is `Alert` with `emphasis='strong'`, for a call to act: it uses the darkened ink on a measured tint (amber title on `bg-warning/10` 4.97 light, 7.28 dark; red title on `bg-destructive/8` 5.30 light, 4.62 dark). Do not build that pairing by hand: use the component |
| A hard status fill | `bg-destructive text-destructive-foreground`; `bg-warning text-[var(--warning-foreground)]` | `success-foreground` on `success` in dark |
| A divider, a card's edge | `border` | `input`, `ring` |
| The edge of a field | `muted-foreground/70`, from the component | `input`, `border` |
| Keyboard focus | Nothing: `globals.css` draws a solid `ring` line | A focus class of your own |
| Series in one chart | `chart-1` to `chart-5` | A status colour |

`globals.css` has four `*-ink` utilities. In the light scheme they mix the colour toward `foreground`, because the plain one is too pale there; in the dark scheme they are the plain colour.

| Utility | For |
| --- | --- |
| `text-ring-ink`, `text-warning-ink` | Words and small signs in the accent or the warning |
| `bg-ring-ink`, `bg-warning-ink` | A fill that carries small words in `background`, or a small mark |

A drawing, a large light and the focus line keep the plain colour.

### Contrast

| What | At least |
| --- | --- |
| Text | 4.5 |
| Text from 24px, or from 18.66px bold | 3 |
| What a control needs to be seen: its edge or fill, its icon, its state, its focus line | 3 |

A disabled control, a pure divider and decoration have no minimum. Never round up: 4.49 fails. Measure in light and in dark, on the ground the text really has; a tint counts as a ground. The theme can change in the CMS without a code change, so a pair that passed once is measured again when the theme changes.

To measure, open the page, paste this in the browser's console, and call it with the ink first and then the grounds from the bottom up. Switch the colour scheme and call it again.

```js
const contrast = (ink, ...grounds) => {
  const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
  const probe = document.body.appendChild(document.createElement('i'))
  const paint = (colour) => {
    probe.style.color = colour
    pen.fillStyle = getComputedStyle(probe).color
    pen.fillRect(0, 0, 1, 1)
  }
  const light = () => {
    const [r, g, b] = [...pen.getImageData(0, 0, 1, 1).data].map((v) =>
      v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4
    )
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  grounds.forEach(paint)
  const under = light()
  paint(ink)
  const over = light()
  probe.remove()
  return Math.floor(((Math.max(under, over) + 0.05) / (Math.min(under, over) + 0.05)) * 100) / 100
}
contrast('var(--muted-foreground)', 'var(--background)')
contrast('var(--foreground)', 'var(--card)', 'color-mix(in oklch, var(--success) 12%, transparent)')
```

The browser paints whole steps of colour, so a result can be off by about 0.02. Treat 4.5 to 4.52 as a fail.

### Colours reached through `var()`

The CMS theme also renders these. They have no `@theme` mapping today, so code reads them through `var()` — in a stylesheet, in a Tailwind arbitrary value that names the variable (`bg-[var(--header-background)]`), or through the canvas helper below.

| Variable | Role |
| --- | --- |
| `--success-foreground`, `--warning-foreground` | The ink on a hard `success` or `warning` fill |
| `--primary-hover`, `--secondary-hover` | The hover fill of a `primary` or `secondary` filled control |
| `--shadow-color` | The colour of the theme's shadows, separate from `--border` |
| `--header-background` | The site header's background |
| `--gradient-primary`, `--gradient-background`, `--gradient-card` | The theme's gradients |

Adding a `--color-*` line to `@theme inline` for one of these is not adding a variable: it exposes a variable the CMS theme already renders as a Tailwind class.

### Fonts, radius, tracking, spacing and shadows

| Variable | How code reaches it |
| --- | --- |
| `--font-sans`, `--font-serif`, `--font-mono` | `font-sans` (body, controls, labels, and headings: `Heading` sets no family), `font-serif` (the titles of dialogs and sheets, and a few set by hand), `font-mono` (technical data, code); or `Text` / `Heading`'s `family` prop. A theme may give sans and serif the same face, so never rely on seeing a difference |
| `--radius` | `rounded-sm`, `rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-2xl`, `rounded-3xl`, `rounded-4xl`, each derived from `--radius` in `@theme inline` |
| `--tracking-normal` | Tailwind's `tracking-normal` |
| `--spacing` | Tailwind's spacing scale (`p-4`, `gap-2`, `size-9`), which multiplies it |
| `--shadow-2xs`, `--shadow-xs`, `--shadow-sm`, `--shadow`, `--shadow-md`, `--shadow-lg`, `--shadow-xl`, `--shadow-2xl` | The `shadow-*` utilities of the same names in `globals.css` |

A font is never named in code: no font family in a class (`font-['DM_Mono']`), a style or `next/font`. A radius is a `rounded-*` step, never a length (`rounded-[6px]`); `rounded-none` and `rounded-full` are shapes, not theme radii, and stay allowed.

Set type through `Text` or `Heading` props. Use `size` for a size such as `sm`, `tracking` for letter spacing and `leading` for line height. Use `variant='eyebrow'` for the small tracked label. Use the theme spacing scale for padding, margin, gaps and space between children, such as `p-3`, `m-2`, `gap-4` and `space-x-2`.

The UI check flags arbitrary font sizes, tracking, leading, radii and literal spacing lengths such as `p-[13px]` and `gap-[0.4rem]`. Layout utilities such as `grid-cols-[…]` and `w-[calc(…)]` and spacing computed with `var()` or `calc()` are allowed by these patterns. Shared variants in `packages/ui/src/components/` and `packages/ui/src/styles/` may define their own typography and spacing.

## Who declares variables

Only two places declare CSS variables:

1. **The CMS theme's renderer.** `generateThemeCSS` and `generateThemeCSSForScheme` in `packages/cms/src/utils/theme.ts`, written into the page by `NextWebShell`, and the preview-theme helper (`applyThemeToDOM` in `packages/ui/src/lib/preview-theme-utils.ts`), which writes the same theme's variables at runtime. They render the theme; they do not invent variables.
2. **The `@theme inline` mappings of `packages/ui/src/styles/globals.css`**, which expose the rendered variables to Tailwind.

No other code declares one: no `--x:` in a stylesheet, no `:root` or `.dark` block of defaults, no `style={{ '--x': value }}`, no `element.style.setProperty('--x', …)` outside the preview helper.

## Forbidden

- **Palette classes.** `text-green-500`, `bg-zinc-900`, `border-amber-200/40`, `ring-blue-400` — any colour from Tailwind's default palette.
- **Absolute colours.** `text-white`, `bg-black`, `text-white/80`, `fill-black`. `transparent`, `currentColor` and `inherit` are not colours and stay allowed.
- **Colour literals.** Any hex (`#1a1610`), `oklch(…)`, `hsl(…)`/`hsla(…)` or `rgb(…)`/`rgba(…)` value, in a class (`bg-[#1a1610]`, `text-[oklch(65%_0.17_145)]`), in a style, in a stylesheet, in an SVG attribute or in a constant. The renderer's handling of the theme's own values (`packages/cms/src/utils/oklch.ts`, `packages/cms/src/utils/css-safety.ts`) and the theme corpus fixture are the theme itself, not UI code.
- **A colour of no listed variable.** `var(--brand-blue)` names nothing the theme renders.

## Inline styles

`style={{ … }}` is forbidden except for a value computed at runtime: a width from a measurement, a transform from a pointer position, a progress percentage. A constant, a spacing, a colour or a font is a Tailwind class. A runtime style that needs a theme colour names it through `var()` (`style={{ background: `color-mix(in oklch, var(--primary) ${pct}%, transparent)` }}`), never a literal; it sets the property itself and never declares a custom property.

## Canvas and three.js

A canvas or three.js scene takes a colour as a number, not a CSS value. It reads the theme through `tokenHex('--primary')` or `colorHex(…)` from `packages/ui/src/lib/theme-color.ts`, which resolves the live variable; it never holds a colour number of its own. `tokenHex` throws on a variable the theme did not render, by design.

## Icons

Icons come from four places, and only these:

| Icon | Source |
| --- | --- |
| Every other icon, including generic interface icons and a feature’s parts | [`lucide-react`](https://lucide.dev) |
| A third-party brand (Linear, Jira, Claude, Anthropic, OpenAI's Codex, Apple, Linux, Asana, Cloudflare, Datadog, Grafana, LangGraph, GitHub in content, GitHub Copilot, CodeRabbit, Greptile) | `BrandIcon` in `apps/vinaya-portal/src/process/components/BrandIcon.tsx`, which paints [simple-icons](https://simpleicons.org) paths in `currentColor` and, for a brand simple-icons does not carry, the brand's own published mark as a 24 × 24 path: Greptile is that case. A new brand is added to its `Brand` type and its `paths` map. |
| The products, the agents and the subjects of the Linear index | The product-icon registry: `ELEMENT_ICONS` in `apps/vinaya-portal/src/app/(site)/_components/icons/registry.ts`, whose product and subject drawings live beside it in that folder on the shared `Glyph`. The agent drawings, Vinaya Brain's own mark (`VinayaBrainIcon`, which the Brain's header also shows), the drawings the Brain's Configuration screen shares with the site (`packages/ui/src/components/product-icons.tsx`) and the drawing kit (`Glyph`, `LINE`, `MARK`, `FINE`, `HAIR`, `DOT`, `ICON_SIZE`, the icon motion helpers) live in `@vinaya/ui`, where every line weight a drawing uses is named once in `GLYPH_WEIGHT` and reached through an icon's `weight` prop (each size has its own default), a detail's lighter or heavier line is named in `GLYPH_DETAIL` and picked by its `data-weight` attribute, a scaled-down group keeps the outline's weight through `data-scale`, and where a drawing sits in its box through its `align` prop, never a stroke width or a size class written in an icon, and every web app takes an agent’s icon from there (`AGENT_ICONS`, keyed by the agent’s name); `ELEMENT_ICONS` still picks the portal’s product and subject icons and takes its agent entries from `AGENT_ICONS`. A new product or index subject’s icon is drawn in that folder and registered there, a new agent’s icon in `@vinaya/ui`; a page picks it from `ELEMENT_ICONS` (or `iconForHref`), never by importing a drawing directly. Wherever a heading, card, table cell or menu item shows a product, agent or subject name, its icon comes from the one name lookup `iconForName` (or `NamedIcon`) beside the name; a name with no drawing shows none. |
| A mark the site's chrome shows — the company's own (Atta Labs and its products) and GitHub's | The marks folder, `packages/ui/src/footer/marks/` |

No other icon library (`react-icons`, Heroicons, Phosphor, Tabler, `@radix-ui/react-icons`), and no icon drawn anywhere else: an inline `<svg>` in a page or component that is an icon belongs in the registry or the marks folder. A diagram, a chart or an illustration is not an icon; it still takes every colour from the variables above.

## Code that already breaks a rule

Some of the portal's code predates these rules. The rules hold for every line written from now on: new code follows them, an edit does not add a violation, and a violation an edit touches is fixed rather than copied.

For the arbitrary-value rules above, `scripts/vinaya-checks/ui-rules.baseline.json` records the existing violation counts by file and rule. A changed file must match those counts. The check also runs for baseline-only edits and verifies that each edited count matches the source and does not increase from the merge base. A line carrying a violation can move within the same file when its text is unchanged and the diff removes a matching occurrence. Clean up any remaining violations before renaming a file. After removing violations or deleting a file, run `bun scripts/vinaya-checks/ui-rules-baseline.ts` from the checkout and commit the lowered counts with the cleanup.
