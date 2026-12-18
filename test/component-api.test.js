import assert from 'node:assert/strict'
import test from 'node:test'

import {
	Async,
	Component,
	Dynamic,
	Fn,
	For,
	If,
	Suspense,
	Transition,
	createComponent,
	createContext,
	dispose,
	getCurrentSelf,
	keepAlive,
	lazy,
	memo,
	render,
	snapshot,
	useContext,
	useKeepAlive,
	useMemo
} from 'refui/components'
import { createHTMLRenderer } from 'refui/html'
import { R as Reflow } from 'refui/reflow'
import { freeze, nextTick, onDispose, scopeValid, signal, watch } from 'refui/signal'
import { fragmentHTML } from './expected-html.js'

async function settle(turns = 6) {
	for (let i = 0; i < turns; i++) {
		await Promise.resolve()
		await nextTick()
	}
}

test('component refs, snapshots, memo helpers, and contexts retain lifecycle boundaries', function () {
	const R = createHTMLRenderer()
	const Theme = createContext('default', 'Theme')
	const signalRef = signal(null)
	let callbackRef
	let runLater
	let memoCalls = 0
	const prepareMemo = useMemo(function (value) {
		memoCalls += 1
		return R.c('em', null, value)
	})

	function Reader({ label }) {
		const memoized = prepareMemo()
		const snap = snapshot()
		runLater = function () {
			return snap(function () {
				return [getCurrentSelf(), useContext(Theme)]
			})
		}
		return function () {
			return R.c('span', null, useContext(Theme), memoized(label), memoized('ignored'))
		}
	}

	const provider = createComponent(function Provider() {
		return function () {
			return R.c(Theme, { value: 'inside' }, function () {
				return R.c(Reader, {
					$ref(value) {
						callbackRef = value
					},
					label: 'memoized'
				})
			})
		}
	}, { $ref: signalRef })
	assert.equal(signalRef.peek(), provider)

	assert.equal(R.serialize(render(provider, R)), fragmentHTML('Theme', '<span>inside<em>memoized</em></span>'))
	assert.ok(callbackRef instanceof Component)
	assert.equal(memoCalls, 1)
	assert.deepEqual(runLater(), [callbackRef, 'inside'])
	assert.equal(useContext(Theme), 'default')
	assert.equal(useContext(function UnknownContext() {}), undefined)

	dispose(provider)
	assert.deepEqual(runLater(), [undefined, 'default'])
	assert.equal(render(callbackRef, R), undefined)
})

test('memoized component scopes are destroyed with their captured parent scope', async function () {
	const R = createHTMLRenderer()
	const source = signal(0)
	let child
	let childDisposals = 0
	let childRuns = 0
	let memoCalls = 0

	function Child() {
		onDispose(function () {
			childDisposals += 1
		})
		watch(function () {
			childRuns += 1
			source.value
		})
		return function () {
			return R.c('b', null, source)
		}
	}

	const prepareMemo = useMemo(function () {
		memoCalls += 1
		return R.c(Child, {
			$ref(value) {
				child = value
			}
		})
	})
	const parent = createComponent(function Parent() {
		const memoized = prepareMemo()
		return function () {
			return R.c('div', null, memoized(), memoized())
		}
	})
	const node = render(parent, R)

	assert.equal(R.serialize(node), '<div><b>0</b></div>')
	assert.equal(memoCalls, 1)
	assert.equal(childRuns, 1)
	assert.equal(source.connected, true)

	source.value = 1
	await nextTick()
	assert.equal(R.serialize(node), '<div><b>1</b></div>')
	assert.equal(childRuns, 2)

	dispose(parent)
	assert.equal(childDisposals, 1)
	assert.equal(render(child, R), undefined)
	assert.equal(source.connected, false)
	source.value = 2
	await nextTick()
	assert.equal(childRuns, 2)
})

function listHTML(rows) {
	return `<list>${fragmentHTML('For', rows)}</list>`
}

test('a memoized page remounts its setup-created keyed For into a fresh Dynamic fragment', async function () {
	const R = createHTMLRenderer()
	const entries = signal([{ id: 0 }, { id: 1 }])
	const current = signal(null)
	let MemoPage
	let rowDisposals = 0

	function Page() {
		return Reflow.c('list', null,
			Reflow.c(For, { entries, track: 'id' }, function ({ item }) {
				onDispose(function () {
					rowDisposals += 1
				})
				return Reflow.c('row', null, item.id)
			})
		)
	}

	const app = createComponent(function App() {
		MemoPage = memo(Page)
		current.poke(MemoPage)
		return function () {
			return R.c(Dynamic, { is: current })
		}
	})
	const node = render(app, R)
	assert.equal(R.serialize(node), fragmentHTML('Dynamic', listHTML('<row>0</row><row>1</row>')))

	current.value = null
	await settle(2)
	assert.equal(R.serialize(node), fragmentHTML('Dynamic'))
	assert.equal(rowDisposals, 2)
	assert.equal(entries.connected, false)
	current.value = MemoPage
	await settle(2)
	assert.equal(R.serialize(node), fragmentHTML('Dynamic', listHTML('<row>0</row><row>1</row>')))
	assert.equal(entries.connected, true)
	entries.value = [{ id: 1 }, { id: 2 }]
	await settle(2)
	assert.equal(R.serialize(node), fragmentHTML('Dynamic', listHTML('<row>1</row><row>2</row>')))
	assert.equal(rowDisposals, 3)
	dispose(app)
	assert.equal(rowDisposals, 5)
	assert.equal(entries.connected, false)
})

test('Dynamic keeps a retained page reselected by another watcher in the same flush', async function () {
	const R = createHTMLRenderer()
	const current = signal(null)
	const redirect = signal(false)
	const view = createComponent(function () {
		const page = keepAlive(() => () => R.c('b', null, 'page'))
		current.value = page
		watch(function () {
			if (redirect.value) current.value = page
		})
		return () => R.c(Dynamic, { is: current })
	})
	const root = render(view, R)
	await nextTick()
	assert.equal(R.serialize(root), fragmentHTML('Dynamic', '<b>page</b>'))
	current.value = null
	redirect.value = true
	await settle()
	assert.equal(R.serialize(root), fragmentHTML('Dynamic', '<b>page</b>'))
	dispose(view)
	await settle()
	assert.equal(R.serialize(root), fragmentHTML('Dynamic'))
})

test('keepAlive reattaches one rendered keyed subtree across Dynamic mounts', async function () {
	const R = createHTMLRenderer()
	const entries = signal([{ id: 0 }, { id: 1 }])
	const current = signal(null)
	let AlivePage
	let listNode
	let listRefCalls = 0
	let pageSetups = 0
	let rowDisposals = 0

	function Page() {
		pageSetups += 1
		return Reflow.c('list', {
			$ref(node) {
				listRefCalls += 1
				if (listNode) assert.equal(node, listNode)
				else listNode = node
			}
		}, Reflow.c(For, { entries, track: 'id' }, function ({ item }) {
			onDispose(function () {
				rowDisposals += 1
			})
			return Reflow.c('row', null, item.id)
		}))
	}

	const app = createComponent(function App() {
		AlivePage = keepAlive(Page)
		current.poke(AlivePage)
		return function () {
			return R.c(Dynamic, { is: current })
		}
	})
	const node = render(app, R)
	assert.equal(R.serialize(node), fragmentHTML('Dynamic', listHTML('<row>0</row><row>1</row>')))
	assert.equal(pageSetups, 1)
	assert.equal(listRefCalls, 1)

	current.value = null
	await settle(2)
	assert.equal(R.serialize(node), fragmentHTML('Dynamic'))
	assert.equal(rowDisposals, 0)
	assert.equal(entries.connected, true)
	entries.value = [{ id: 1 }, { id: 2 }]
	await settle(2)
	assert.equal(R.serialize(listNode), listHTML('<row>1</row><row>2</row>'))

	current.value = AlivePage
	await settle(2)
	assert.equal(R.serialize(node), fragmentHTML('Dynamic', listHTML('<row>1</row><row>2</row>')))
	assert.equal(pageSetups, 1)
	assert.equal(listRefCalls, 1)
	assert.equal(rowDisposals, 1)

	dispose(app)
	assert.equal(rowDisposals, 3)
	assert.equal(entries.connected, false)
})

test('useKeepAlive creates independently owned retained subtrees per component instance', async function () {
	const R = createHTMLRenderer()
	const source = signal(0)
	const currentA = signal(null)
	const currentB = signal(null)
	const alivePages = new Map()
	const pageNodes = new Map()
	const setupCalls = new Map()
	const refCalls = new Map()
	const disposals = new Map()

	function Page({ id }) {
		setupCalls.set(id, (setupCalls.get(id) ?? 0) + 1)
		onDispose(function () {
			disposals.set(id, (disposals.get(id) ?? 0) + 1)
		})
		return Reflow.c('page', {
			$ref(node) {
				refCalls.set(id, (refCalls.get(id) ?? 0) + 1)
				pageNodes.set(id, node)
			}
		}, id, ':', source)
	}

	const prepareAlive = useKeepAlive(Page)
	function App({ id, current }) {
		const AlivePage = prepareAlive()
		alivePages.set(id, AlivePage)
		current.poke(AlivePage)
		return function () {
			return R.c(Dynamic, { is: current, id })
		}
	}

	const appA = createComponent(App, { id: 'A', current: currentA })
	const appB = createComponent(App, { id: 'B', current: currentB })
	const nodeA = render(appA, R)
	const nodeB = render(appB, R)

	assert.equal(R.serialize(nodeA), fragmentHTML('Dynamic', '<page>A:0</page>'))
	assert.equal(R.serialize(nodeB), fragmentHTML('Dynamic', '<page>B:0</page>'))
	assert.notEqual(pageNodes.get('A'), pageNodes.get('B'))
	assert.deepEqual(Object.fromEntries(setupCalls), { A: 1, B: 1 })
	assert.deepEqual(Object.fromEntries(refCalls), { A: 1, B: 1 })

	currentA.value = null
	await settle(2)
	assert.equal(R.serialize(nodeA), fragmentHTML('Dynamic'))
	source.value = 1
	await settle(2)
	assert.equal(R.serialize(pageNodes.get('A')), '<page>A:1</page>')
	assert.equal(R.serialize(pageNodes.get('B')), '<page>B:1</page>')

	currentA.value = alivePages.get('A')
	await settle(2)
	assert.equal(R.serialize(nodeA), fragmentHTML('Dynamic', '<page>A:1</page>'))
	assert.deepEqual(Object.fromEntries(setupCalls), { A: 1, B: 1 })
	assert.deepEqual(Object.fromEntries(refCalls), { A: 1, B: 1 })

	dispose(appA)
	assert.deepEqual(Object.fromEntries(disposals), { A: 1 })
	assert.equal(source.connected, true)
	source.value = 2
	await settle(2)
	assert.equal(R.serialize(pageNodes.get('A')), '<page>A:1</page>')
	assert.equal(R.serialize(pageNodes.get('B')), '<page>B:2</page>')

	dispose(appB)
	assert.deepEqual(Object.fromEntries(disposals), { A: 1, B: 1 })
	assert.equal(source.connected, false)
})

test('lazy caches successful modules, selects named exports, and rejects missing exports', async function () {
	const R = createHTMLRenderer()
	let loads = 0
	function Loaded({ label }) {
		return function () {
			return R.c('b', null, label)
		}
	}
	const LazyDefault = lazy(async function () {
		loads += 1
		return { default: Loaded }
	})
	const first = createComponent(LazyDefault, { label: 'first', suspensed: false })
	const second = createComponent(LazyDefault, { label: 'second', suspensed: false })
	const firstNode = render(first, R)
	const secondNode = render(second, R)
	await settle()
	assert.equal(R.serialize(firstNode), fragmentHTML('Future', '<b>first</b>'))
	assert.equal(R.serialize(secondNode), fragmentHTML('Future', '<b>second</b>'))
	assert.equal(loads, 1)

	const LazyNamed = lazy(function () {
		return { Named: Loaded }
	}, 'Named')
	const named = createComponent(LazyNamed, { label: 'named', suspensed: false })
	const namedNode = render(named, R)
	await settle()
	assert.equal(R.serialize(namedNode), fragmentHTML('Future', '<b>named</b>'))

	const Missing = lazy(function () { return {} }, 'Missing')
	const missing = createComponent(Missing, {
		catch({ error }) {
			return R.c('i', null, error.name)
		},
		suspensed: false
	})
	const missingNode = render(missing, R)
	await settle()
	assert.equal(R.serialize(missingNode), fragmentHTML('Future', '<i>SyntaxError</i>'))

	dispose(first)
	dispose(second)
	dispose(named)
	dispose(missing)
})

test('Fn replaces, clears, and recovers rendered output through its error handler', async function () {
	const R = createHTMLRenderer()
	const handler = signal(function () {
		return function () {
			return R.c('b', null, 'first')
		}
	})
	const view = createComponent(Fn, {
		name: 'Recoverable',
		catch(error, name) {
			return R.c('i', null, `${name}:${error.message}`)
		}
	}, handler)
	const node = render(view, R)
	assert.equal(R.serialize(node), fragmentHTML('Recoverable', '<b>first</b>'))

	handler.value = null
	await settle(2)
	assert.equal(R.serialize(node), fragmentHTML('Recoverable'))
	handler.value = function () {
		return function () {
			throw new Error('broken')
		}
	}
	await settle(2)
	assert.equal(R.serialize(node), fragmentHTML('Recoverable', '<i>Recoverable:broken</i>'))
	handler.value = function () {
		return function () {
			return R.c('u', null, 'recovered')
		}
	}
	await settle(2)
	assert.equal(R.serialize(node), fragmentHTML('Recoverable', '<u>recovered</u>'))
	dispose(view)
})

test('Fn disposes its selected branch through the conditional render owner', function () {
	const R = createHTMLRenderer()
	const condition = signal(true)
	const events = []

	function Child() {
		onDispose(function () {
			events.push('child')
		})
		return function () {
			return R.c('b', null, 'selected')
		}
	}

	const view = createComponent(function View() {
		return function () {
			const selected = R.c(If, { condition }, R.c(Child))
			/* This cleanup follows the conditional in the containing render scope.
			 * Fn must retire its selected branch before that outer scope proceeds. */
			onDispose(function () {
				events.push('outer')
			})
			return selected
		}
	})
	render(view, R)
	dispose(view)

	assert.deepEqual(events, ['child', 'outer'])
	assert.equal(condition.connected, false)
})

for (const props of [{}, { indexed: true }, { reactive: true }]) {
	test(`For releases every row even when cleanup throws: ${JSON.stringify(props)}`, function () {
		const R = createHTMLRenderer()
		const source = signal('live')
		const released = []
		const failure = new Error('first row')
		const view = createComponent(For, {
			entries: [{ id: 1 }, { id: 2 }], track: 'id', ...props
		}, function ({ item }) {
			const id = props.reactive ? item.peek().id : item.id
			onDispose(function () {
				released.push(id)
				if (id === 1) throw failure
			})
			return () => R.c('span', null, source)
		})
		render(view, R)
		assert.equal(source.connected, true)
		assert.throws(() => dispose(view), error => error === failure)
		dispose(view)
		assert.deepEqual(released, [1, 2])
		assert.equal(source.connected, false)
	})
}

test('For.clear resets entries and reports all row errors in disposal order', async function () {
	const R = createHTMLRenderer()
	const entries = signal([{ id: 1 }, { id: 2 }])
	const failures = [new Error('one'), new Error('two')]
	let api
	const view = createComponent(For, {
		entries, track: 'id', expose(value) { api = value }
	}, function ({ item }) {
		const failure = failures[item.id - 1]
		if (failure) onDispose(() => { throw failure })
		return R.c('i', null, item.id)
	})
	const node = render(view, R)
	assert.throws(api.clear, function (error) {
		assert.ok(error instanceof AggregateError)
		assert.deepEqual(error.errors, failures)
		return true
	})
	await nextTick()
	assert.deepEqual(entries.peek(), [])
	assert.equal(R.serialize(node), fragmentHTML('For'))
	entries.value = [{ id: 3 }]
	await nextTick()
	assert.equal(R.serialize(node), fragmentHTML('For', '<i>3</i>'))
	dispose(view)
})

test('For expose methods retrieve, remove, and clear keyed entries', async function () {
	const R = createHTMLRenderer()
	const entries = signal([{ id: 1, label: 'one' }, { id: 2, label: 'two' }])
	let api
	const view = createComponent(For, {
		entries,
		expose(value) {
			api = value
		},
		track: 'id'
	}, function ({ item }) {
		return R.c('b', null, item.label)
	})
	const node = render(view, R)
	assert.equal(R.serialize(node), fragmentHTML('For', '<b>one</b><b>two</b>'))
	assert.equal(api.getItem(2), entries.peek()[1])

	api.remove(1)
	await nextTick()
	assert.equal(R.serialize(node), fragmentHTML('For', '<b>two</b>'))
	assert.deepEqual(entries.peek().map(function (item) { return item.id }), [2])
	api.clear()
	await nextTick()
	assert.equal(R.serialize(node), fragmentHTML('For'))
	assert.deepEqual(entries.peek(), [])
	api.clear()
	dispose(view)
})

test('reactive If and Dynamic switch host output and support empty selections', async function () {
	const R = createHTMLRenderer()
	const condition = signal(true)
	const selected = signal('b')
	const view = createComponent(function View() {
		return function () {
			return R.c('div', null,
				R.c(If, { condition }, R.c('i', null, 'yes'), R.c('u', null, 'no')),
				R.c(Dynamic, { is: selected }, 'dynamic')
			)
		}
	})
	const node = render(view, R)
	assert.equal(R.serialize(node), `<div>${fragmentHTML('If', '<i>yes</i>')}${fragmentHTML('Dynamic', '<b>dynamic</b>')}</div>`)
	condition.value = false
	selected.value = 'strong'
	await settle(2)
	assert.equal(R.serialize(node), `<div>${fragmentHTML('If', '<u>no</u>')}${fragmentHTML('Dynamic', '<strong>dynamic</strong>')}</div>`)
	selected.value = null
	await settle(2)
	assert.equal(R.serialize(node), `<div>${fragmentHTML('If', '<u>no</u>')}${fragmentHTML('Dynamic')}</div>`)
	dispose(view)
})

test('Async renders fallback, success, onLoad, and caught failure states', async function () {
	const R = createHTMLRenderer()
	let resolve
	let onLoadCalls = 0
	const future = new Promise(function (done) { resolve = done })
	const success = createComponent(Async, {
		future,
		fallback() {
			return R.c('i', null, 'loading')
		},
		onLoad() {
			onLoadCalls += 1
		},
		label: 'result'
	}, function ({ label, result }) {
		return R.c('b', null, `${label}:${result}`)
	})
	const successNode = render(success, R)
	await settle(2)
	assert.equal(R.serialize(successNode), fragmentHTML('Async', '<i>loading</i>'))
	resolve('done')
	await settle()
	assert.equal(R.serialize(successNode), fragmentHTML('Async', fragmentHTML('Then', '<b>result:done</b>')))
	assert.equal(onLoadCalls, 1)

	const failure = createComponent(Async, {
		future: Promise.reject(new Error('failed')),
		catch({ error }) {
			return R.c('u', null, error.message)
		},
		suspensed: false
	}, function () {
		return R.c('b', null, 'unexpected')
	})
	const failureNode = render(failure, R)
	await settle()
	assert.equal(R.serialize(failureNode), fragmentHTML('Async', '<u>failed</u>'))
	dispose(success)
	dispose(failure)
})

test('Suspense coordinates nested async work and reports empty boundaries', async function () {
	const R = createHTMLRenderer()
	assert.equal(Suspense({}), undefined)
	let resolve
	const future = new Promise(function (done) { resolve = done })
	const view = createComponent(Suspense, {
		fallback() {
			return R.c('i', null, 'waiting')
		}
	}, function () {
		return R.c(Async, { future }, function ({ result }) {
			return R.c('b', null, result)
		})
	})
	const node = render(view, R)
	await settle(2)
	assert.equal(R.serialize(node), fragmentHTML('Suspense', '<i>waiting</i>'))
	resolve('ready')
	await settle(8)
	assert.equal(R.serialize(node), fragmentHTML('Suspense', fragmentHTML('Async(suspensed)', fragmentHTML('Then', '<b>ready</b>'))))
	dispose(view)
})

function transitionHTML(content) {
	return fragmentHTML('Transition', fragmentHTML('Async(suspensed)', fragmentHTML('Then', content)))
}

for (const manual of [false, true]) {
	test(`Transition rejects a superseded ${manual ? 'manual' : 'automatic'} swap`, async function () {
		const R = createHTMLRenderer()
		const current = signal('A')
		const pending = signal(false)
		let release
		const gate = new Promise(resolve => { release = resolve })
		const view = createComponent(Transition, {
			pending,
			async onLoad(state, hasCurrent, swap) {
				if (current.peek() === 'A') await gate
				if (manual) await swap()
			}
		}, function () {
			const label = current.value
			return () => R.c('i', null, label)
		})
		const node = render(view, R)
		await settle()
		assert.equal(pending.peek(), true)
		current.value = 'B'
		await settle()
		assert.equal(R.serialize(node), transitionHTML('<i>B</i>'))
		release()
		await settle()
		assert.equal(R.serialize(node), transitionHTML('<i>B</i>'))
		assert.equal(pending.peek(), false)
		dispose(view)
	})
}

test('Transition keeps the current subtree live until its replacement is ready', async function () {
	const R = createHTMLRenderer()
	const replace = signal(false)
	const text = signal('A')
	let finish
	const future = new Promise(resolve => { finish = resolve })
	const view = createComponent(Transition, {}, () => replace.value ? future : () => R.c('i', null, text))
	const node = render(view, R)
	await settle()
	assert.equal(R.serialize(node), transitionHTML('<i>A</i>'))
	replace.value = true
	await settle()
	text.value = 'updated'
	await settle()
	assert.equal(R.serialize(node), transitionHTML('<i>updated</i>'))
	finish(() => R.c('i', null, 'B'))
	await settle()
	assert.equal(R.serialize(node), transitionHTML('<i>B</i>'))
	assert.equal(text.connected, false)
	dispose(view)
})

test('Transition gives frozen child callbacks the lifetime of the selected view', async function () {
	const current = signal(0)
	const callbacks = []
	const view = createComponent(Transition, {}, function () {
		callbacks.push(freeze(() => scopeValid()))
		return String(current.value)
	})
	render(view, createHTMLRenderer())
	await settle()
	current.value++
	await settle()
	assert.deepEqual(callbacks.map(fn => fn()), [false, true])
	dispose(view)
	assert.deepEqual(callbacks.map(fn => fn()), [false, false])
})

test('Transition keeps a manual swap visible during the rest of onLoad and the next request', async function () {
	const R = createHTMLRenderer()
	const text = signal('first')
	const second = signal(false)
	const pending = signal(false)
	let release, finish
	const gate = new Promise(resolve => { release = resolve })
	const future = new Promise(resolve => { finish = resolve })
	const view = createComponent(Transition, {
		pending,
		async onLoad(state, hasCurrent, swap) {
			await swap()
			if (!hasCurrent) await gate
		}
	}, () => second.value ? future : R.c('i', null, text))
	const node = render(view, R)
	await settle()
	assert.equal(R.serialize(node), transitionHTML('<i>first</i>'))
	second.value = true
	await settle()
	release()
	text.value = 'updated'
	await settle()
	assert.equal(R.serialize(node), transitionHTML('<i>updated</i>'))
	assert.equal(pending.peek(), true)
	finish('second')
	await settle()
	assert.equal(R.serialize(node), transitionHTML('second'))
	assert.equal(text.connected, false)
	dispose(view)
})

test('a late Transition fallback cannot replace the loaded page', async function () {
	const R = createHTMLRenderer()
	let release
	const gate = new Promise(resolve => { release = resolve })
	const view = createComponent(Transition, {
		fallback: () => R.c('b', null, 'fallback'),
		async onLoad(state, hasCurrent, swap) {
			if (state.loading.peek()) await gate
			await swap()
		}
	}, () => 'ready')
	const node = render(view, R)
	await settle()
	assert.equal(R.serialize(node), transitionHTML('ready'))
	release()
	await settle()
	assert.equal(R.serialize(node), transitionHTML('ready'))
	dispose(view)
})

for (const failure of ['child', 'onLoad']) {
	test(`Transition settles a rejected ${failure} through its error handler`, async function () {
		const R = createHTMLRenderer()
		const loading = signal(false)
		const pending = signal(false)
		const error = new Error(failure)
		const errors = []
		const view = createComponent(Transition, {
			loading,
			pending,
			async onLoad() {
				if (failure === 'onLoad') throw error
			},
			catch(props) {
				errors.push(props.error)
				return R.c('b', null, props.error.message)
			}
		}, () => failure === 'child' ? Promise.reject(error) : 'ready')
		const node = render(view, R)
		await settle()
		assert.deepEqual(errors, [error])
		assert.equal(R.serialize(node), fragmentHTML('Transition', `<b>${failure}</b>`))
		assert.deepEqual([loading.peek(), pending.peek()], [false, false])
		dispose(view)
	})
}

test('Transition clears both external flags when disposed during loading', async function () {
	const loading = signal(false)
	const pending = signal(false)
	let finish
	const future = new Promise(resolve => { finish = resolve })
	const view = createComponent(Transition, { loading, pending }, () => future)
	const R = createHTMLRenderer()
	const node = render(view, R)
	assert.deepEqual([loading.peek(), pending.peek()], [true, true])
	dispose(view)
	assert.deepEqual([loading.peek(), pending.peek()], [false, false])
	finish('late')
	await settle()
	assert.equal(R.serialize(node), fragmentHTML('Transition'))
	assert.deepEqual([loading.peek(), pending.peek()], [false, false])
})

test('Transition exposes state and performs initial and subsequent async handoffs', async function () {
	const R = createHTMLRenderer()
	const value = signal('one')
	const loading = signal(false)
	const pending = signal(false)
	const handoffs = []
	const states = []
	const view = createComponent(Transition, {
		data: { view: 'test' },
		loading,
		onLoad(state, hasCurrent, swap) {
			handoffs.push(hasCurrent)
			assert.equal(state.data.view, 'test')
			return swap()
		},
		pending
	}, function (state) {
		states.push(state)
		const current = value.value
		return Promise.resolve(function () {
			return R.c('b', null, current)
		})
	})
	const node = render(view, R)
	await settle(10)
	assert.equal(R.serialize(node), transitionHTML('<b>one</b>'))
	assert.deepEqual(handoffs, [false])
	assert.equal(loading.peek(), false)
	assert.equal(pending.peek(), false)
	assert.equal(states[0].entering.peek(), true)
	assert.equal(states[0].entered.peek(), false)

	value.value = 'two'
	await settle(10)
	assert.equal(R.serialize(node), transitionHTML('<b>two</b>'))
	assert.deepEqual(handoffs, [false, true])
	assert.equal(states[0].leaving.peek(), true)
	assert.equal(loading.peek(), false)
	assert.equal(pending.peek(), false)
	dispose(view)
})
