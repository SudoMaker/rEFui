# Project Triage (when rEFui is just a dependency)

Use this file when you cannot rely on reading rEFui’s source or local docs and must infer the correct usage from the consuming project.

## 1) Determine JSX mode (this decides component shape)

### Automatic runtime

Look for any of:
- Vite/esbuild config: `jsx: 'automatic'` and `jsxImportSource: 'refui'`
- Vite 8 uses `oxc.jsx` and SWC uses `jsc.transform.react`. Check for `runtime: 'automatic'` and `importSource: 'refui'`. Namespaced directives need `throwIfNamespace: false`.
- TypeScript/Bun: `jsxImportSource: "refui"` with `jsx: "react-jsx"`
- Babel: `@babel/preset-react` with `"runtime": "automatic"` and `"importSource": "refui"`

Typical component style:
- `const Comp = (props) => <div />`

### Classic transform

Look for any of:
- Vite/esbuild config: `jsxFactory: 'R.c'` and `jsxFragment: 'R.f'`
- File pragmas: `/** @jsx R.c */` and `/** @jsxFrag R.f */`

Typical component style:
- `const Comp = (props, ...children) => (R) => <div />`

If the codebase already has a consistent style, match it; do not “upgrade” JSX mode during unrelated changes.

## 2) Determine renderer target (this decides imports/directives)

### Browser UI (interactive)
- Look for `createDOMRenderer(...)` or imports from `refui/dom`.
- Expect directives: `on:*` for events; `class:*`/`style:*` when using the browser preset; `attr:*`/`prop:*` for attribute/prop forcing; `m:*` for macros.
- Check `defer:*` for properties set after initial child insertion, especially `defer:value` on a select.

### Native DOM
- Look for `createDOMRenderer({ doc })` with a host document. Check the document-wide `layoutScheduling` option before debugging layout timing. The browser preset reads the global document at import time.

### SSR/SSG (string output)
- Look for `createHTMLRenderer(...)` or imports from `refui/html`.
- Expect `.serialize(...)` usage.
- Event handlers won’t run; output is static.

### Reflow (renderer-agnostic logic)
- Look for imports from `refui/reflow` or build config injecting `R` from `refui/reflow`.
- Expect logic-centric components; host elements might be used sparingly.

## 3) Determine “browser preset” flavor (naming changes across versions)

Some projects import defaults from:
- `refui/browser` (common in newer versions)
- `refui/presets/browser` (common in older versions)

Prefer the existing import style already used in the project.

## 4) Determine rEFui version

Why it matters: minor releases can shift available helpers or recommended patterns.

Best signals:
- `package.json` dependency version for `refui`
- lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`)
- TypeScript types (if present) under the installed package

If behavior differs from assumptions, treat the project’s usage as canonical and adapt.

### Optional compiler in 0.30.0

Check imports from `refui-compiler/vite`, `refui-compiler/rspack`, `refui-compiler/rdev` or the standalone `refui-compiler` package. Check the runtime and compiler versions together. For production-only issues, compare the same build with `preserve`. Inspect the [compiler guide](compiler.md) for adapter defaults, opt-ins and fallback behavior.

## 5) Quick pitfall scan

Run the audit script on the project root:
- `node scripts/refui-audit.mjs <path>` (run from inside the installed skill folder)

The audit uses `@swc/core` from the target or working directory. It reports JSX mode, renderer and compiler imports, possible JSX snapshots, `If` ownership, potential feedback loops and literal `<For reactive>` uses missing `track`. A read inside an event callback is different from an immediate JSX snapshot. Inspect spreads, dynamic flags and duplicate keys manually.

Without SWC, source checks are unavailable. The audit can still inspect strict JSON in `.swcrc` and `tsconfig.json`. Check skipped files and parse failures before drawing conclusions. Findings are advisory. In a rEFui checkout with SWC installed only in the compiler package, run `node ../skills/refui/scripts/refui-audit.mjs ..` from `compiler`.

Then validate fixes against the retained-mode rules in `references/reactivity-pitfalls.md`.
