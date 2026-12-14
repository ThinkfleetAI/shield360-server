# UI components

The client has two component sets. Both run on Tailwind CSS v4 and share one set of colors, so they look alike in light and dark mode.

| Set | Folder | Built on | Use it for |
| --- | --- | --- | --- |
| Existing (shadcn style) | `src/components/ui/` | Radix UI | Screens that already use it, and small fixes to them |
| Untitled UI | `src/components/base/`, `src/components/application/`, `src/components/foundations/` | React Aria Components | New screens and screen redesigns |

## Which set to use

- **New screen or a full redesign:** use Untitled UI components.
- **Change to an existing screen:** keep the components the screen already uses. Do not put Untitled UI and `ui/` versions of the same control (two kinds of button or select) side by side on one screen.
- **A control Untitled UI does not have yet:** use the `ui/` component, or add the Untitled UI one (see below). Do not write a third version.
- Text rules do not change. Screens pass every user-facing string in from `src/constants/messages/en.ts` (or `src/ee/constants/messages/en.ts` for enterprise-only screens). The demo text inside some Untitled UI helpers, such as `TableRowActionsDropdown` in `table.tsx`, is sample code: do not render it.

## Folder layout

The Untitled UI CLI's default layout fits this app's `@/` path alias, so components can be pulled without editing their imports:

```text
src/components/base/          buttons, badges, input, select, checkbox, toggle, tooltip, textarea, …
src/components/application/   tabs, table, … (larger pieces)
src/components/foundations/   icons and small building blocks
src/utils/cx.ts               Untitled UI class merge helper (tailwind-merge)
src/utils/is-react-component.ts
src/hooks/                    hooks the components use
src/styles/untitled/          theme tokens (theme.css) and variants (base.css)
```

These components are included now: Button, Button group, Badge, Input, Label, Hint text, Text area, Select (with combobox), Checkbox, Radio buttons, Toggle, Tooltip, Dropdown, Avatar, Tabs, Table and Slideout menu.

## Colors and tokens

`src/styles/untitled/theme.css` holds the Untitled UI tokens, adjusted to match the app:

- The brand scale (`brand-50` to `brand-950`) is orange, built around Shield360's primary color: `brand-600` is `#f36c06`, the same as `bg-primary`.
- Untitled UI's grays are mapped to `stone`, the gray the app already uses.
- Dark mode tokens apply under the `.dark` class on `<html>`, the same class the rest of the app uses.
- Tailwind's default font sizes (`text-xs` to `text-xl`), shadows and `font-mono` are not overridden, so existing screens look the same. Untitled UI adds new names only: `text-md`, `text-display-*`, `shadow-skeuomorphic`, `font-body` and `font-display`.

### `primary` and `secondary` mean different things

In Shield360, `bg-primary`, `text-primary` and `border-primary` are the orange brand color. In Untitled UI the same class names mean the page surface, the body text and the default border. Shield360 keeps those names. The Untitled UI components use the underlying Untitled UI tokens instead:

| Untitled UI docs | In this app |
| --- | --- |
| `bg-primary`, `bg-secondary` | `bg-bg-primary`, `bg-bg-secondary` |
| `text-primary`, `text-secondary` | `text-text-primary`, `text-text-secondary` |
| `border-primary`, `border-secondary` | `border-border-primary`, `border-border-secondary` |
| `ring-primary`, `ring-secondary` | `ring-border-primary`, `ring-border-secondary` |
| `outline-primary`, `outline-secondary` | `outline-border-primary`, `outline-border-secondary` |

Every other Untitled UI class works as documented, for example `text-tertiary`, `bg-brand-solid`, `text-fg-quaternary` and `ring-brand`. `scripts/untitled-ui-tokens.js` rewrites the five pairs above in the Untitled UI folders. A Jest suite (`src/__tests__/scripts/untitled-ui-tokens.test.ts`) fails if a component still uses them.

When you write a new screen with Untitled UI classes, use the names in the right-hand column too.

## Add more components

Run these from `src/client`:

```bash
npx untitledui@latest add <component> -y   # for example: add modals pagination
npm run ui:untitled-tokens                  # rewrite the primary/secondary classes
```

Then:

1. Check `package.json`. The CLI installs each component's packages and falls back to `--legacy-peer-deps` when npm reports a conflict. The app runs React 18 and Next.js 14, so check the peer dependencies of anything new and make sure `npm ci` passes without that flag.
2. Remove files the CLI pulled in that nothing uses. For example, `add input` also adds payment icons and the PIN input.
3. Run `npx jest src/__tests__/components/untitled-ui.test.tsx src/__tests__/scripts/untitled-ui-tokens.test.ts`, `npm run lint` and `npx tsc --noEmit`.

Do not run `add --overwrite` on a component that has a `SHIELD:` comment without carrying the change across. Those comments mark the few local fixes.

### PRO components

PRO components need the owner's Untitled UI license. Sign in once on the machine that pulls them, then add them as above:

```bash
npx untitledui@latest login
npx untitledui@latest add <pro-component> -y
npm run ui:untitled-tokens
```

Never commit the license key or the CLI's stored credentials.

## React 18

Untitled UI is written for React 19, where `ref` is an ordinary prop. On this app's React 18, a `ref` passed to an Untitled UI component written as a function is dropped. Use the component's named ref props instead, such as `groupRef` on `Input`. The combobox inside `Select` is patched (`measureRef`) so that its popover still matches the field's width.

## Tailwind CSS v4 notes

The app moved from Tailwind v3 to v4, where some class names changed meaning. Use the v4 names:

| Tailwind v3 | Tailwind v4 |
| --- | --- |
| `shadow-sm` | `shadow-xs` |
| `shadow` | `shadow-sm` |
| `rounded-sm` | `rounded-xs` |
| `rounded` | `rounded-sm` |
| `blur-sm`, `backdrop-blur-sm` | `blur-xs`, `backdrop-blur-xs` |
| `blur`, `backdrop-blur` | `blur-sm`, `backdrop-blur-sm` |
| `drop-shadow-sm` / `drop-shadow` | `drop-shadow-xs` / `drop-shadow-sm` |
| `outline-none` | `outline-hidden` |
| `outline` (no width) | `outline-solid` |
| `ring` (3px) | `ring-3` (bare `ring` is now 1px) |
| `flex-shrink-*`, `flex-grow-*` | `shrink-*`, `grow-*` |
| `bg-gradient-to-*` | `bg-linear-to-*` |
| `break-words` | `wrap-break-word` |
| `!font-bold` (important) | `font-bold!` |

`src/app/globals.css` keeps a few v3 defaults so existing screens did not change: borders without a color are `gray-200`, rings without a color are `blue-500` at 50%, placeholders are `gray-400`, and buttons show a pointer cursor. Tailwind v4 needs Safari 16.4, Chrome 111 or Firefox 128 or later.

Enter and exit animations (`animate-in`, `fade-in-0`, `zoom-in-95`, …) come from `tw-animate-css`. It replaces `tailwindcss-animate` and uses the same class names.
