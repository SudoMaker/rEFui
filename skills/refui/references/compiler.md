# Compiling rEFui JSX

Use the optional compiler for build-time optimization. A normal JSX transform targeting rEFui is sufficient for application code. Check the resolved `refui` and `refui-compiler` versions together. The emitted helpers in 0.30 require a matching runtime.

## Choose the output by host

| Mode | Output | Where to use it |
| --- | --- | --- |
| `preserve` | Keeps the incoming JavaScript and its supplied map | Reference builds, custom factories, HMR and diagnosis |
| `ops` | Emits direct renderer operations for eligible elements | Native DOM, custom renderers, HTML serialization and portable builds |
| `template` | Clones a trusted static HTML tree and binds each instance | Browser DOM with compatible browser preset behavior |

The standalone `compile()` default is `preserve`. Vite, Rspack and rDEV default to `ops`. Unsupported shapes can keep the original call or use renderer operations. An unchanged module is a valid result.

## Pipeline

The build host supplies `refui-compiler` and its `@swc/core` peer as development tools. The compiler package supplies `parse5`. Applications import the runtime. The plugin is a JavaScript post-transform using SWC and needs no separate Babel pass or Rust plugin build.

1. Let the existing transpiler remove types and lower JSX. Keep the output in ES module form. For automatic JSX, preserve imports of `jsx` and `jsxs` from `refui/jsx-runtime`, including aliases. Development `jsxDEV` calls stay intact.
2. Run the rEFui pass before bundling or converting to CommonJS. Supply upstream source maps. Transformed modules may lose comments, including bundler hints. Account for license and comment-sensitive processing in the host pipeline.
3. Resolve the emitted runtime imports to the same runtime used by the app. Automatic JSX evaluates expressions at construction time and defers host operations until mount under Reflow.

For a custom build pipeline, pass the already lowered JavaScript to the public API.

```js
import { compile } from 'refui-compiler'

const { code, map } = compile(lowered.code, {
    filename: 'view.tsx',
    inputSourceMap: lowered.map,
    sourceMaps: true,
    mode: 'ops'
})
```

Classic JSX and handwritten `R.c(...)` calls require `renderer: 'R'` with the exact in-scope identifier. Reserve that name for a concrete rEFui renderer. Keep `preserve` if the factory overrides element creation or the identifier denotes Reflow. Leave generated `block`, template helpers and renderer operations to the compiler.

## Vite

For a Vite 8 client build, enable automatic JSX in Oxc and select browser templates in the plugin.

```js
import { defineConfig } from 'vite'
import { refui } from 'refui-compiler/vite'

export default defineConfig({
    oxc: {
        jsx: { runtime: 'automatic', importSource: 'refui', throwIfNamespace: false }
    },
    plugins: [refui({ mode: 'template' })]
})
```

Vite 7 uses `esbuild: { jsx: 'automatic', jsxImportSource: 'refui' }` in place of `oxc`. The adapter is a build-only post-transform and skips template compilation for SSR. Keep development HMR in the existing pipeline.

## Rspack 2

Add the plugin to the project's production configuration. Keep the existing JSX or TSX loader. For example, a TSX rule and plugin can coexist in this form.

```js
import { refui } from 'refui-compiler/rspack'

export default {
    mode: 'production',
    module: {
        rules: [{
            test: /\.tsx$/,
            loader: 'builtin:swc-loader',
            options: {
                jsc: {
                    parser: { syntax: 'typescript', tsx: true },
                    transform: {
                        react: { runtime: 'automatic', importSource: 'refui', throwIfNamespace: false }
                    }
                }
            }
        }]
    },
    plugins: [refui({ mode: 'template' })]
}
```

The plugin adds a production post-loader. Choose `ops` or `preserve` for non-browser targets. Both bundler adapters select JSX and TSX outside `node_modules` by default. Check `include`, `exclude` and resource queries when a module is unexpectedly unchanged.

## Resonance rDEV

Keep the project's mounts, launch profiles and existing `.swcrc`. Register the post-transform in the recipe before the mounts. A production gate preserves the development pipeline.

```js
import { refui } from 'refui-compiler/rdev'

export default function build(r) {
    if (r.mode === 'production') r.transform(refui({ mode: 'ops' }))
    // Keep the project's existing mounts and launches here.
}
```

rDEV handles TypeScript and JSX first. Set `jsc.transform.react` to `{ "runtime": "automatic", "importSource": "refui", "throwIfNamespace": false }` for automatic JSX with namespaced directives. The hook matches JSX and TSX source emitted as ESM. Native hosts should use `ops`. The repository's rDEV test recipe registers the pass during development to exercise it.

## Know what can change

- **Templates** share a prototype per renderer. Each mount gets a fresh clone. Static text and eligible literal attributes go into validated HTML. Dynamic data stays in bindings. A single dynamic child can reuse a text slot. A component, fragment or node can replace that slot. Table markup that the browser would restructure, unsupported tags and custom namespaces need another path. Prefer `ops` for renderer-specific aliases. Refs, spreads, macros and deferred props may preserve the original factory call.
- **`delegateEvents: true`** applies in template mode to eligible plain bubbling handlers, including eligible elements built with operations. One document listener per type walks from the target to the nearest enabled registered handler. A regular function receives that element as `this`. The event retains its original `target` and document `currentTarget`. Use native listeners when both child and parent must fire, element-local delivery matters, or events may never reach the document. Signal handlers, listener objects, capture, once, passive and unsupported events keep native handling.
- **`classSelectors: true`** requires the browser preset's `class:` directive. In `ops` or `template`, the compiler can specialize a local `const` matcher created by `onCondition(source)` when all uses produce class bindings directly or through local constants. Exporting the matcher, supplying a compute function, reading a match's value or passing it elsewhere keeps the signal path. See [selection](lists-cache-memo.md#selection).
- **`inlineComponents: true`** with a classic renderer identifier can specialize private two-stage `For` methods. A template can also share a clone with eligible local children. Each row retains its disposal scope. Child setup, context, bindings and cleanup must still run where required. Exports, escapes, refs, spreads, children or conditional returns can prevent merging.

All three boolean options default to false. Enable them independently and compare with `preserve` using the same inputs. Check expressions with side effects, event delivery, updates, keyed moves, remounts, disposal and source maps in the production output. For performance work, separate script cost from time through frame commit and compare the same warm-up and CPU settings.
