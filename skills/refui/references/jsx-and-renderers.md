# JSX Modes and Renderers (decision guide)

Use this file when you need to choose the correct component shape, JSX config, and renderer wiring for an existing codebase.

## Step 1: Identify JSX mode

### Automatic runtime (common in modern rEFui apps)

Typical config clues:
- Vite/esbuild: `jsx: 'automatic'` and `jsxImportSource: 'refui'`
- Vite 8 uses `oxc.jsx` and SWC uses `jsc.transform.react`. Look for `{ runtime: 'automatic', importSource: 'refui', throwIfNamespace: false }` to support namespaced directives.
- TypeScript/Bun: `jsxImportSource: "refui"` with `jsx: "react-jsx"`

Author components like:
- `const Comp = (props) => <div />`

Mount like:
- Create a host renderer (DOM/HTML/custom).
- Call `renderer.render(root, App)` (DOM) or `renderer.serialize(node)` (HTML).

Notes:
- Since rEFui v0.8.0+, the automatic runtime binds to Reflow by default; you usually do not need to call `wrap()` unless you need to override the global renderer.
- Context/provider gotcha: when *not* using the Reflow renderer (e.g., custom host renderer with classic JSX), children passed as JSX may be evaluated before the Provider establishes scope. Wrap Provider children in a function to defer evaluation so they inherit the correct context (e.g., `<Ctx value={x}>{() => <Child />}</Ctx>`).

### Classic transform (preferred when you want per-file renderer swapping)

Typical config clues:
- `jsxFactory: 'R.c'` and `jsxFragment: 'R.f'`
- File-level pragmas: `/** @jsx R.c */` and `/** @jsxFrag R.f */`

Author components like:
- `const Comp = (props, ...children) => (R) => <div />`

Notes:
- This style makes it explicit that you’re returning a render factory `(R) => ...`.
- Avoid mixing component authoring styles within the same repo unless the repo intentionally does so.

### Optional compilation (0.30.0)

Keep the JSX mode when adding [refui-compiler](compiler.md). The compiler runs on lowered ES modules before bundling. It recognizes automatic runtime imports. For classic calls, specify `renderer: 'R'` only when `R` names a concrete renderer. If classic JSX uses `R` from `refui/reflow`, keep `preserve`. Use `ops` for portable output and reserve `template` for compatible browser DOM hosts.

## Step 2: Pick the renderer (what are we rendering to?)

### DOM renderer (interactive browser UI)

- Create: `createDOMRenderer(defaults)` from `refui/dom` + `refui/browser` (or `refui/presets/browser` in older repos)
- Use directives/events:
  - `on:*` for events (plus `on-once:*`, `on-passive:*`, `on-capture:*`)
  - `class:*` / `style:*` directives when using the browser preset
  - `attr:*` for attributes (especially SVG) and `prop:*` to force property writes
  - `defer:value={chosen}` on a select applies the value after the initial options are inserted. Ordinary props and `$ref` keep their usual timing. Later child changes alone do not repeat a deferred write.
  - `m:*` for macros registered on the renderer

The browser preset reads the global document at import time. For class-only selection, it supports shared `createClassSelector` bindings. See [selection](lists-cache-memo.md#selection).

### Native DOM hosts

- Create the renderer with `createDOMRenderer({ doc })` and the host’s own options. When the document exposes `registerNativeElement` and `layoutScheduling`, the default is `'microtask'`. Choose `layoutScheduling: 'sync'` for synchronous layout. The last renderer created sets the policy for the whole document.
- Development builds warn about unknown native properties after alias resolution. Assignment still runs. Check the native property name and aliases. Keep comments and empty text in sibling order so the renderer can use its range anchors.

### HTML renderer (SSR/SSG)

- Create: `createHTMLRenderer()` from `refui/html`
- Render: `renderer.createElement(App, props)` then `renderer.serialize(node)`
- Events are ignored (no DOM); signals resolve to their current values at render time.
- The retained tree continues to update while its owner is live. Serialize again after `await nextTick()` to obtain an updated string.
- Use `rawHTML` only with trusted strings.

### Reflow runtime (renderer-agnostic logic)

Use Reflow when you want to author logic without binding it to a host renderer.

Common patterns:
- Automatic runtime (default): JSX runtime targets Reflow already.
- Classic transform: inject `R` from `refui/reflow` (e.g., via Vite `jsxInject`) so `R.c`/`R.f` exist in scope.

Interop note:
- If you manually construct host nodes (or pass through nodes from another renderer), mark them with `markNode` from `refui/reflow` so the runtime doesn’t treat arrays as child lists.

### Custom renderer parent ownership

- `createRenderer()` can track parent relationships itself; custom renderers do not need to expose a parent accessor.
- A renderer may implement `getParent(node)` to report the current physical host parent. This lets the core retain ownership metadata only for logical fragments and avoids per-node parent-map entries.
- When `getParent` is provided, the renderer's `appendNode` and `insertBefore` operations must move an already-parented ordinary node, matching DOM behavior. For flat hosts without `getParent`, the core removes and reparents nodes before calling the host operation.

### Fragment ownership and bulk removal

- Flat hosts such as DOM flatten fragments on insertion. Keep the default anchors and logical parent tracking even when `getParent` reports the physical parent. Implement `clearChildren(parent, first, last)` only if you can check both boundaries. If the anchors are not the parent’s first and last children, return `false` without mutation. On success the core restores the anchors.
- Set `groupedFragments: true` for hosts like the HTML renderer that retain fragments as movable parents. The host owns all moves even without `getParent`. The core skips range anchors. `clearChildren(fragment)` detaches direct children while keeping nested groups intact.
- The `clearChildren` hook is optional. Return `true` after a successful clear. If the hook is absent or returns `false`, `For` removes rows individually. Row cleanup still runs in both cases.
- `createRenderer` supplies `normalizeElementChildren(children)` and `appendNodes(parent, nodes)`. Pass a fresh child array because normalization can reuse it. Implement `appendNode(parent, ...children)` on the host to handle the whole batch in order.
