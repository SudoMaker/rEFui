# Reactivity Pitfalls (high-signal checklist)

Use this file when debugging “it renders once but doesn’t update”, list updates behaving oddly, or effects leaking.

## 0) This is not React (retained mode)

Component bodies are setup-only. JSX is evaluated once, then signals drive updates. Do not import React mental models (hooks, rerender cycles, virtual DOM assumptions).

## 1) Inline `.value` in JSX (most common)

Because rEFui is retained-mode, JSX is not re-executed to re-compute expressions.

- ✅ Reactive: `<div>{count}</div>` (pass the signal)
- ✅ Reactive: `<div>{$(() => `Count: ${count.value}`)}</div>` (derived/computed signal)
- ❌ Usually wrong: `<div>{count.value}</div>` (evaluated once)

Fix pattern:
- If it’s just a signal, pass the signal itself.
- If it’s a computed string/number/boolean, create a derived signal via `$(() => ...)` / `computed(() => ...)` / `t\`...\``.

Note on `.value`:
- ✅ Use `.value` inside `computed` / `$(() => ...)` / `watch` / event handlers to read or write.
- ❌ Avoid `.value` directly inside JSX text/attrs; JSX does not re-run.

## 2) Mutating objects/arrays inside a signal

Signals track changes on the signal itself, not mutations deep inside the stored value.

If you mutate in place:
- Call `sig.trigger()` after the mutation.

If you want immutable updates:
- Replace the value with a new array/object: `sig.value = [...sig.value]`, `sig.value = { ...sig.value, x: next }`.

If updates are frequent per-field:
- Use nested signals for hot fields.

## 3) Stale derived values (scheduler got you)

Effects/computed flush at the end of the tick. If you need to observe derived values after a write:
- `await nextTick()`

Prefer `nextTick` over manually calling `tick()` unless you truly need to kick the scheduler.

## 4) Conditional dependency discovery

Signals are tracked only when they are read during the synchronous run of a computation.

If control flow initially skips a signal, that signal is not tracked yet. When an
already-tracked dependency reruns the computation and makes the branch reachable,
the newly read signal is tracked from then on.

Example:
- `const label = $(() => isLive.value ? 'Live' : `Step ${index.value + 1} of ${len.value}`)`
While `isLive.value` is true, `index` and `len` are not dependencies. If `isLive`
later becomes false, the computation reruns, reads `index` and `len`, and starts
reacting to them.

Important scope note:
- Dependencies discovered by `computed` / `$(() => ...)` / `watch(...)` are retired lazily. A dependency skipped by later control flow can cause one final rerun when it changes; if the computation still skips it, it is no longer subscribed afterward.
- It does **not** mean `<If condition={someSignal}>` is wrong. Passing a signal/computed directly into rEFui control-flow components is the intended reactive usage.
- Use `peek` for values that should never become dependencies, including after a branch is reached.

## 5) Effects/lifecycle cleanup

Preferred patterns:
- `watch(fn)` for reactive computations (returns disposer).
- `useEffect(setup)` for setup + cleanup (cleanup is returned).
- `onDispose(cleanup)` for teardown-only.

Smell:
- Global `addEventListener` without matching cleanup.
- Effects created outside a component scope (no automatic disposal).

Loop traps:
- Audit a reactive scope that writes a signal it reads for possible repeated scheduling. This is a warning, not a prohibition: guarded or convergent updates can be intentional. If the user understands the behavior, preserve it and do not repeat the warning. Reads through `peek`/`untrack` and deferred event callbacks have different tracking semantics.
- `useEffect` cleanup runs before re-run and on dispose; don't treat cleanup as "unmount" if the effect depends on signals.
- Creating an `AbortController` inside a reactive effect ties it to that dependency; aborts fire whenever the effect re-runs.

For `Fn`, put resources owned by a branch inside its returned render function or component. Preparing a replacement can run before the previous cleanup. Clearing the branch can dispose its scope before host removal runs. Check the tree after `await nextTick()`, including when a cleared node is selected again.

## 6) DOM props vs attributes (SVG gotchas)

If a prop seems ignored or throws (common with SVG):
- Use `attr:*` (e.g., `attr:viewBox`, `attr:stroke-width`).

If you must force a property write:
- Use `prop:*`.

If an initial select value is ignored, use `<select defer:value={chosen}>` so the options exist at the first write. A signal stays reactive. Changes to the children alone do not replay the write.

## 7) Lists and identity

- Use `<For entries={items} track="id">` for stable identity.
- If a refresh replaces plain records with the same IDs, a retained row still holds its original item. In 0.30.0, use `<For entries={items} track="id" reactive>` and bind `{$(() => item.value.name)}`. Supply unique keys. A direct `{item.value.name}` still takes a snapshot.
- If you mutate fields on the same object, `items.trigger()` can reconcile the list without notifying the row’s item signal. Use a new record or change a nested signal directly.
- If your app wires a **custom** list refresh signal (e.g., `const [whenRefresh, refresh] = useAction()` where each list item subscribes via `whenRefresh(fn)`), calling `refresh()` immediately after swapping the list can re-trigger fetches on *old* instances before `<For>` disposes them; defer with `nextTick` or guard by section to avoid duplicate requests.
- If you reorder with in-place mutations, remember `items.trigger()`.
- For perf experiments and reorder-heavy scenarios, consider `UnKeyed` from `refui/extras` (but treat it as a deliberate choice). Its item signals belong to positions.
- For large lists with selection/highlight, prefer `onCondition(selectedId)` to create per-row match signals instead of repeating `computed(() => selectedId.value === rowId)` everywhere.
- For browser preset `class:` bindings alone, share `createClassSelector(selectedId)` from `refui/browser` in the list owner. A fixed-key match is a descriptor for the directive. See [selection](lists-cache-memo.md#selection).

## 8) Control-flow components have strict child rules

`If` accepts **two** children: true branch, then false branch. Each branch must be a single renderable.  
`For` accepts a single template.

If you need multiple nodes inside a branch:
- Wrap them in a container element (e.g., `<div>...</div>`) or a fragment.
- Otherwise only the first child will render, and the rest will be dropped.

Also:
- `For` has **no** `fallback` prop. Use `If` for empty states.

## 9) Common mistakes to avoid (generic)

- Do not invent props or component APIs. If unsure, check docs or .d.ts. Example: `For` has no `fallback` prop.
- Mixing two modes as multiple children of a single `If`:
  - `If` only takes **two** children (true branch, false branch). Extra siblings are ignored.
  - Wrap each branch in a single container if it needs multiple nodes.
- Assuming a skipped branch is already tracked before control flow reaches it.
- `watch` that accidentally tracks a control signal you only wanted to observe; use `peek` when you need a non-tracking read.
- Using a stale lookup map after list reorder:
  - If you build a `Map` from an array once and then reorder the array, the map reflects **old positions**.
  - For lookups by id, rebuild the map from the latest `signal` each time (or compute it with `$(() => new Map(...))`).
  - For ordering logic, always read from the current array signal, not a cached copy.
- Applying state snapshots while also updating indices in the same tick; schedule with `nextTick()` to avoid races.

## Quick triage: UI not updating

1. Search for JSX `{something.value}` and decide if it must be reactive:
	- Replace with `{something}` when `something` is already a signal.
	- Wrap derived text/attrs with `$(() => ...)` / `computed(() => ...)` / ``t`...``.
2. If you mutated an object/array held by a signal in-place, add `sig.trigger()` (or replace with a new object/array).
3. If you read derived values immediately after writes, insert `await nextTick()` before reading computed/DOM-dependent values.
4. If an effect runs “forever”, ensure it’s created inside a component scope and cleaned up via `useEffect`/`onDispose`.

## 10) Time‑travel / history sliders (generic fix notes)

When implementing a history slider:
- Record snapshots **after** state changes, but guard during restore (e.g., `isRestoring` / `isRecording` flags).
- Apply snapshots directly on slider input instead of relying on a watcher that can be preempted.
- If slider max depends on history length, update the index on `nextTick()` so the DOM range bounds update first.
