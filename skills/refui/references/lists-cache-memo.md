# Lists, Identity, Caching, Memoization

Use this file when implementing: lists/grids, reorder/insert/remove, virtualization, heavy subtrees, or performance tuning.

## 1) Lists: start with `<For>`

Prefer `<For>` when:
- You have an array (often held in a signal) and want efficient incremental updates.

Key concepts:
- **Keyed identity**: use `track="id"` (or equivalent) when items have stable IDs.
- Without `track`, ordinary `For` uses item identity. A plain array gives a static list. Use a signal for structural changes.
- **Indexed**: use `indexed` when you need the index as a reactive value (index changes should propagate without rebuilding items).
- **Item method**: the child is called directly in each item's retained disposal scope; it is not a component boundary of its own.
- **No `fallback` prop**: `For` does not accept `fallback`. Use `If` to render empty states.

In-place mutations:
- If you mutate an array inside a signal (push/splice/sort), call `items.trigger()` so dependents rerun.
- If you replace the array with a new array, assignment triggers automatically.

### Replacing records by key (0.30.0)

Ordinary `For` passes the original record to the item method. Use it for stable records with signal fields such as `{item.label}`. Replacing the array or calling `items.trigger()` cannot rerun a retained row’s setup to reread a plain field.

When a refresh supplies new records for existing IDs, use `reactive` with `track`. Each key owns a stable item signal. Binding a derived field lets the same mounted node show the new record.

```jsx
import { $, For } from 'refui'

export const Devices = ({ rows }) => (
	<For entries={rows} track="id" reactive>
		{({ item }) => <b>{$(() => item.value.label)}</b>}
	</For>
)
```

- With `rows = signal([{ id: 1, label: 'A' }])`, setting `rows.value = [{ id: 1, label: 'B' }]` updates the label after `await nextTick()`. Moving key `1` keeps its signal and row state. Removing it disposes that row.
- Missing `track` or duplicate keys throw `TypeError` in reactive mode. Keep unchanged records by reference. Mutating a field on the same object does not notify the item signal.
- `indexed` independently enables a live index. In TypeScript, `ForProps<Device, true>` describes reactive rows with a required track property.

### List handles

Use `expose` to receive the list API. With `track`, `getItem(key)` returns the last reconciled record, even in reactive mode. Await `nextTick()` after replacing the entries before reading it. `remove(key)` operates on the current entries, including pending edits, and uses item identity without `track`. `clear()` clears mounted rows and pending entries. Both mutations require a writable entries signal and throw for a plain array.

## 1.1) Selection at scale: `onCondition`

Use `onCondition` when many rows/components need to answer “am I selected?” (or any “equals X?” match) against one shared signal.

Why:
- Avoids “global boolean fan-out” patterns that cause wide recomputation.
- Produces per-row boolean signals that update efficiently as the source changes.

Pattern:
- `const isSelected = onCondition(selectedId)`
- In each row: `const active = isSelected(rowId)` and bind `class:active={active}` (or render branches via `<If condition={active}>`).

Prefer it over repeating `computed(() => selectedId.value === rowId)` in every row.

Empty state pattern (single-child branches):
- `<If condition={$(() => items.value.length)}><For entries={items} track="id">{({ item }) => <Row item={item} />}</For><Empty /></If>`

### Selection

For browser preset `class:` bindings alone, create one selector in the list owner. All rows share a subscription to `selectedId`. Changing selection updates bindings for the previous and next keys, including multiple elements with the same key.

```jsx
import { For } from 'refui'
import { createClassSelector } from 'refui/browser'

export function Choices({ rows, selectedId }) {
	const isSelected = createClassSelector(selectedId)
	return (
		<For entries={rows} track="id">
			{({ item }) => <button class:active={isSelected(item.id)}>{item.label}</button>}
		</For>
	)
}
```

Pass the result straight to `class:active`. A fixed key produces a class binding descriptor. A signal key uses `onCondition` internally. Use `onCondition` directly for `If`, other props, or a readable boolean signal. The optional [compiler](compiler.md) can specialize eligible class-only matches with `classSelectors: true`.

## 2) When to use `UnKeyed` (extras)

`UnKeyed` from `refui/extras` retains one item signal per **position**. After a swap, row-local state stays at the same position. With `<For track="id" reactive>`, it follows the key.

Prefer unkeyed lists only when you have a measured reason, such as:
- reorder-heavy scenarios where keyed identity causes too much node churn for your specific UI shape
- perf experiments or highly specialized list semantics

If you’re unsure, start keyed.

## 3) Reduce fan-out: `extract` / `derivedExtract`

Use extraction helpers when:
- A big object signal causes too many subscribers to rerun.

Guidance:
- Extract only the fields a subtree needs.
- For nullable sources, use tolerant extraction helpers (or a “safe” computed object) to avoid guard boilerplate.

## 4) Caching heavy subtrees

Prefer caching primitives when:
- You have a heavy subtree that is expensive to construct and is shown/hidden or swapped repeatedly.

Common tools:
- `createCache` / `Cached` (extras) for reusing built fragments
- `memo` / `useMemo` for caching one immediate function or component-setup result
- `keepAlive` for retaining the first concrete renderer subtree across `Dynamic` detach/reattach
- `useKeepAlive` for preparing that behavior outside components while creating an independent retained subtree in each calling owner

`memo(Page)` and `keepAlive(Page)` intentionally have different lifecycles. An ordinary memoized page reuses `Page`'s cached setup result but creates fresh mount-specific host state, including a fresh keyed `For` cache. A kept-alive page reattaches the same host node and keeps its keyed cache and effects live while detached. Both remain owned by the scope where they were created; final owner disposal cleans them up. `useKeepAlive(Page)` only defers creation of `keepAlive(Page)` until its returned factory is called inside that owner; it does not make retained nodes global or share them between component instances.

`createCache` keeps a component scope for every retained slot. Outside HMR, its
item template is invoked directly in that scope unless the item requests a
truthy `$ref`; ref and HMR cases retain the nested component boundary.

Rule of thumb:
- Do not reach for memoization as the first performance tool. rEFui already updates surgically via signals.
- Reach for caching or keep-alive only when repeated construction is measured or preserving detached state is an explicit requirement.

## 5) Virtualization (fallback path)

If the project needs virtualization and rEFui doesn’t ship a dedicated primitive in your version:
- Implement a small virtualization component using signals + scroll position + a windowed slice.
- Keep DOM measurements scheduled (use `nextTick` or browser `requestAnimationFrame` as appropriate).
- Prefer macros for scroll listeners and measurement hooks if reused.

## Common pitfalls

- Using `.value` inside JSX and expecting it to update (see `reactivity-pitfalls.md`).
- Mutating list items in place without `trigger()` (no downstream updates).
- Using memoization to “fix” a reactivity bug (usually hides the real issue).
- Computing selection booleans globally for all rows instead of using `onCondition` locally.
