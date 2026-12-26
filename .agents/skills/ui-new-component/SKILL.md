---
name: ui-new-component
description: Add a missing UI component to the shared component library, @vinaya/ui under packages/ui, that every Vinaya web app builds from — an Ariakit primitive under shadcn's name and props, styled only with the CMS theme's variables, animated with motion — then use it from app code.
---
# Add a component to the shared library

Use this when a page or app component under `apps/vinaya-*` needs a UI component the library does not have: a checkbox, a switch, a textarea, an accordion, a hover card, a toolbar, a context menu. The library is the private workspace package `@vinaya/ui`, under `packages/ui/src`, and every Vinaya web app builds from it. The component is added to the library and then imported; it is never hand-rolled in the page.

This workflow follows the three UI rule files at the repository root. Read all three first; every step below assumes them:

- `.claude/rules/ui-components.md` — the library, Ariakit underneath, shadcn's names and props, `motion`, no raw interactive HTML in app code.
- `.claude/rules/ui-theme-tokens.md` — the CSS variables the CMS theme renders, and nothing else, for colours, radii and fonts; inline styles and icons.
- `.claude/rules/ui-cms-theme.md` — how the theme reaches those variables, and why no step here adds one.

## 1. Confirm the component is missing

First read the `ui-use-library` skill, `.agents/skills/ui-use-library/SKILL.md`: its table names the component and props that already express each routine need, and most needs end there. Then read `packages/ui/src/components/index.ts`, the list of every component the library holds. If the component is there under its shadcn name, use it. If what the page needs is a composite (a banner, a choice card, a rail), compose it in the app from existing components (`Card`, `Button`, `Text`); it is not a library component. Continue only for a real primitive the library lacks.

## 2. Find its two references

- **Its shadcn counterpart** — `https://ui.shadcn.com/docs/components/<name>`. Take from it the component's name, its part names (`Select`, `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`), its props (`value`, `defaultValue`, `onValueChange`, `open`, `onOpenChange`, `disabled`, `asChild`), its `variant` and `size` sets, and its classes as a starting point for the look.
- **Its Ariakit primitive** — `https://ariakit.org/components/<name>`. The behaviour comes from here. The usual pairs:

  | shadcn component | Ariakit primitive |
  | --- | --- |
  | `ContextMenu` | `Menu` (`MenuProvider`, `Menu`, `MenuItem`), as the library's `DropdownMenu` |
  | `Menubar` | `Menubar` |
  | `Checkbox` | `Checkbox` |
  | `Accordion` | `Disclosure` |
  | `HoverCard` | `Hovercard` |
  | `Toolbar`, `ToggleGroup` | `Toolbar` |
  | `Combobox` | `Combobox` |
  | `Form`, `Label`, a field with help and error text | `Form` (`FormProvider`, `Form`, `FormInput`, `FormLabel`, `FormError`), round the library's `Input` |

  `Select`, `Tooltip`, `DropdownMenu`, `Popover`, `RadioGroup` and `Input` are in the library already. Before building on an Ariakit part, look for `@deprecated` in its type file: `Select` there gives way to `ComboboxSelect`.

Read the existing component whose primitive is closest — `packages/ui/src/components/popover.tsx` for anything that opens, `tabs.tsx` for a selection with an animated indicator, `toggle.tsx` for a pressed state, `button.tsx` for variants and `motion` — and follow its shape.

## 3. Write the component

Create `packages/ui/src/components/<shadcn-name-in-kebab-case>.tsx`:

1. `'use client'` at the top when the component holds state or handlers; import `* as Ariakit from '@ariakit/react'`, `cn` from `../lib/utils`, and `cva` / `VariantProps` from `class-variance-authority` when it has variants. Inside the package, imports are relative; the `@/` alias belongs to each app, not to the package.
2. One function per shadcn part, named as shadcn names it, each rendering its Ariakit primitive.
3. Translate shadcn's props to Ariakit's inside the component, never at the call site: `onOpenChange` to the provider's `setOpen`, `onValueChange` to `setValue`, `asChild` to `render` through `resolveRender` from `../lib/slot`. A presentational part with no behaviour renders a styled element, through `Ariakit.Role` when it takes `asChild`.
4. Put `data-slot='<part-name>'` on each part, and style states through the `data-*` and `aria-*` attributes Ariakit sets (`aria-expanded:`, `data-active-item:`, `aria-selected:`).
5. Style only with the variables in `.claude/rules/ui-theme-tokens.md`, through Tailwind's semantic classes: `bg-popover text-popover-foreground` for a floating surface, `hover:bg-accent hover:text-accent-foreground` for a hover fill, `rounded-md` for a radius. The focus line comes from `globals.css`: write no focus class, add `-outline-offset-2` in a box that cuts at its edge, and keep `outline-none` for a popup's own container. No palette class, no literal colour, no new variable, no inline style except a runtime-computed value. The package's global stylesheet, `packages/ui/src/styles/globals.css`, already scans the package's own files with `@source`, so a class used only in the new component reaches every app's stylesheet.
6. Animate a popup's enter and exit with a CSS transition on `data-enter`, as `popupMotion` in `popover.tsx`; animate a moving indicator, a spring or a layout change with `motion` from `motion/react`, passed as the Ariakit element (`render={<motion.div … />}`). Give both a still for reduced motion: `motion-reduce:` classes, `useReducedMotion()` or `<MotionConfig reducedMotion='user'>`.
7. Icons inside the component are `lucide-react` (`ChevronDownIcon`, `CheckIcon`, `XIcon`).
8. Give it every state in the table "States every control shows" in `.claude/rules/ui-components.md`, a target of at least 24 by 24px, and a way to be named (`aria-label` passes through).
9. Export each part and its `…Props` type by name at the bottom of the file.

## 4. Add it to the library's index

Add the exports to `packages/ui/src/components/index.ts`, in the file's alphabetical order, so app code imports it from `@vinaya/ui`. A new runtime dependency of the component goes in `packages/ui/package.json`.

## 5. Use it

Import it in the page from `@vinaya/ui` and pass only shadcn's props: its `variant` and `size` for the look, Tailwind classes for layout only. If the page held a hand-rolled version, delete that version in the same change.

## 6. Check it

- Run the app that uses it — for the portal, `bun run --cwd apps/vinaya-portal dev` — and go through "Look at it rendered" in the `ui-design-page` skill (`.agents/skills/ui-design-page/SKILL.md`). For a component, three points matter most: it works with the keyboard alone (Tab, the arrow keys, Enter, Escape) and you can always see where the focus is; it reads in light and in dark; it holds still with the system's reduced-motion setting on.
- Measure its text, its edge and its focus line, as `.claude/rules/ui-theme-tokens.md` shows under Contrast.
- Search the new file for literals: `grep -nE "#[0-9a-fA-F]{3,8}\b|oklch\(|hsla?\(|rgba?\(|style=\{" packages/ui/src/components/<name>.tsx` prints nothing, apart from a `style` that carries a runtime-computed value.
- Add a row for it to the table in the `ui-use-library` skill.
- Show it on the design system, under `apps/vinaya-portal/src/app/design-system/`. A control a page uses: an entry in `CONTROLS` in `_data/controls.ts` and its rows in `SPECIMENS` in `_components/controls/specimens.tsx` (`/design-system/controls`). A piece only Vinaya has: an entry in `PRODUCT_GROUPS` in `_data/product.ts` and its specimen in `PIECES` in `_components/product/pieces.tsx` (`/design-system/product`).
- Commit: the commit hook formats, lints and typechecks the package and the apps that import it; CI runs the `atta-labs/ui-rules` check. A green check covers colours and arbitrary values, not behaviour or looks.
