# refui-compiler

An optional SWC post-transform for rEFui. Use the matching rEFui runtime in the app and keep `refui-compiler` and `@swc/core` in the build environment. The compiler shares the project's SWC installation. The target only needs the runtime.

## Vite

Keep the project's JSX settings and add the plugin to `plugins`. For a browser build using Vite 8 and the rEFui browser preset, a complete minimal config looks like this.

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

For Vite 7, replace the `oxc` setting with `esbuild: { jsx: 'automatic', jsxImportSource: 'refui' }`. The plugin runs after JSX lowering during builds. It leaves the dev server and HMR alone and skips browser templates for server-side rendering.

## Rspack

The plugin adds a production post-loader. Keep the existing JSX or TSX loader configured to emit ES modules. For example, this Rspack 2 config uses the built-in SWC loader for TSX.

```js
import { refui } from 'refui-compiler/rspack'

export default {
  entry: './src/main.tsx',
  module: {
    rules: [{
      test: /\.tsx$/,
      exclude: /node_modules/,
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

Both adapters default to `ops`, select `.jsx` and `.tsx` files, and exclude dependencies in `node_modules`. Set `include` and `exclude` to override those filters. Vite accepts filter patterns and Rspack accepts rule conditions. For example, use `refui({ include: /\.[jt]sx?$/, renderer: 'R' })` to include handwritten renderer calls in ordinary JavaScript and TypeScript after lowering. Use the browser template mode only in client builds.

The host bundlers are optional peers. Rspack's built-in loader and Vite's JSX transform handle the original source. The compiler uses the project's `@swc/core` for its own pass and returns source maps to the bundler.

## Resonance rDEV

Register the post-transform in the existing recipe. It runs after rDEV applies the project's SWC configuration and defaults to flattened renderer operations. Restricting it to production keeps development HMR unchanged.

```js
import { refui } from 'refui-compiler/rdev'

export default function build(r) {
  if (r.mode === 'production') r.transform(refui())
  // Register the project's mounts and launches as usual.
}
```

For TSX, the relevant settings in `.swcrc` are as follows.

```json
{
  "sourceMaps": true,
  "jsc": {
    "parser": { "syntax": "typescript", "tsx": true },
    "transform": {
      "react": {
        "runtime": "automatic",
        "importSource": "refui",
        "throwIfNamespace": false
      }
    }
  }
}
```

The hook matches JSX and TSX modules. It leaves other files and CommonJS output to the host. If a module changes, the hook returns its new code and composed source map. It loads the compiler only when transforming a matching file.

## Using the compiler directly

Pass JavaScript ES modules after JSX lowering and before bundling. For example, given the result of SWC's JSX transform, use the following for a browser build.

```js
import { compile } from 'refui-compiler'

const { code, map } = compile(lowered.code, {
  mode: 'template',
  filename: 'label.tsx',
  inputSourceMap: lowered.map
})
```

The input map can be an object or a JSON string. Set `sourceMaps: true` to generate a new map without a prior stage. Unchanged modules keep their exact input. SWC reprints changed modules, so comments, including bundler annotations, can be lost. Run license preservation and comment-dependent tooling before this step.

## Generated JavaScript

These are the three outputs for the same automatic-runtime TSX component, before bundling or minification.

```tsx
export const Label = ({ text }: { text: string }) => <b>{text}</b>
```

### preserve

```js
import { jsx as _jsx } from "refui/jsx-runtime";
export const Label = ({ text })=>/*#__PURE__*/ _jsx("b", {
        children: text
    });
```

The standalone compiler defaults to this mode. The original calls and comments pass through unchanged.

### ops

```js
import { block as _block } from "refui/jsx-runtime";
export const Label = ({ text })=>_block(_render, text);
function _render(_renderer, _value) {
    const _nodes = _renderer.normalizeElementChildren([
        _value
    ]);
    const _node = _renderer.createNode("b");
    if (_nodes.length) _renderer.appendNodes(_node, _nodes);
    return _node;
}
```

The block captures each expression once. At mount, the selected renderer creates the elements and installs reactive bindings.

### template

```js
import { createTemplate as _createTemplate, bindTemplateChild as _bindTemplateChild } from "refui/dom";
import { block as _block } from "refui/jsx-runtime";
const _clone = _createTemplate("<b> </b>");
export const Label = ({ text })=>_block(_render, text);
function _render(_renderer, _value) {
    const _root = _clone(_renderer);
    _bindTemplateChild(_renderer, _root, _value);
    return _root;
}
```

A browser renderer clones the static HTML. The space is a text slot for the dynamic child. The compiler verifies the HTML structure with parse5 and falls back to renderer operations if parsing would change the tree.

## Optional transforms

- `renderer: 'R'` also optimizes classic `R.c(...)` calls bound to a concrete renderer. Reserve the name for this purpose. The automatic runtime is the safer choice when SWC renames a local JSX factory parameter.
- `delegateEvents: true` enables shared listeners for supported template events. Dispatch stops at the nearest matching handler.
- `classSelectors: true` specializes local `onCondition` matchers used exclusively in class directives. It requires the browser preset's class directive.
- `inlineComponents: true` specializes eligible private classic `For` methods. In template mode, compatible local children can share a parent clone and keep independent setup and cleanup.

All four options are opt-in. Use `ops` with custom renderers and `template` with the browser preset. The helpers in emitted code come from rEFui's runtime exports.
