import assert from 'node:assert/strict'
import test from 'node:test'

import {
	KEY_HMRWRAP,
	KEY_HMRWRAPPED,
	enableHMR,
	hotEnabled,
	setup
} from 'refui/hmr'
import { collectDisposers, EffectScope, isSignal, nextTick, signal, tick, watch } from 'refui/signal'
import {
	cached,
	cachedStrKeyNoFalsy,
	emptyArr,
	isPrimitive,
	isStatic,
	isThenable,
	markStatic,
	nop,
	nullRefObject,
	removeFromArr,
	splitFirst
} from 'refui/utils'

test('public utility helpers preserve caching, classification, splitting, removal, and static markers', function () {
	assert.equal(nop(), undefined)
	assert.deepEqual(nullRefObject, { $ref: null })
	assert.deepEqual(emptyArr, [])

	let cachedCalls = 0
	const lookup = cached(function (key) {
		cachedCalls += 1
		return key ? 0 : false
	})
	assert.equal(lookup('key'), 0)
	assert.equal(lookup('key'), 0)
	assert.equal(lookup(''), false)
	assert.equal(lookup(''), false)
	assert.equal(cachedCalls, 2)

	let stringCalls = 0
	const stringLookup = cachedStrKeyNoFalsy(function (key) {
		stringCalls += 1
		return key === 'truthy' ? 'value' : 0
	})
	assert.equal(stringLookup('truthy'), 'value')
	assert.equal(stringLookup('truthy'), 'value')
	assert.equal(stringLookup('falsy'), 0)
	assert.equal(stringLookup('falsy'), 0)
	assert.equal(stringCalls, 3)

	const values = [1, 2, 3]
	removeFromArr(values, 2)
	removeFromArr(values, 9)
	assert.deepEqual(values, [1, 3])
	assert.equal(isPrimitive(null), true)
	assert.equal(isPrimitive('text'), true)
	assert.equal(isPrimitive({}), false)
	assert.equal(isThenable(Promise.resolve()), Function.prototype.call)
	assert.equal(isThenable(null), null)
	assert.deepEqual(splitFirst('prefix:value:rest', ':'), ['prefix', 'value:rest'])
	assert.deepEqual(splitFirst('plain', ':'), ['plain'])

	function View() {}
	assert.equal(isStatic(View), false)
	assert.equal(markStatic(View), View)
	assert.equal(isStatic(View), true)
})

test('enableHMR reuses component wrappers and leaves static and non-function templates raw', function () {
	const originalInfo = console.info
	const originalError = console.error
	const info = []
	const errors = []
	const instances = []
	const rawCalls = []
	class FakeComponent {
		constructor(...args) {
			this.args = args
			instances.push(this)
		}
	}
	console.info = function (...args) { info.push(args) }
	console.error = function (...args) { errors.push(args) }
	try {
		const create = enableHMR({
			Component: FakeComponent,
			createComponentRaw(...args) {
				rawCalls.push(args)
				return { raw: args }
			},
			makeDyn(component, handleError) {
				return { component, handleError }
			}
		})
		function View() { return 'view' }
		const first = create(View, null, 'child')
		const wrapper = View[KEY_HMRWRAP]
		assert.ok(isSignal(wrapper))
		assert.equal(wrapper.name, 'View')
		assert.equal(wrapper.hot, false)
		assert.equal(first, instances[0])
		assert.equal(first.args[0].component, wrapper)
		assert.deepEqual(first.args.slice(1), [{}, 'child'])

		const second = create(View, { value: 1 })
		assert.equal(second.args[0].component, wrapper)
		assert.equal(View[KEY_HMRWRAPPED], undefined)
		assert.equal(wrapper.peek()[KEY_HMRWRAPPED], true)
		const expected = new Error('cold failure')
		assert.throws(function () {
			first.args[0].handleError(expected, null, { hot: false, name: 'View' })
		}, expected)
		first.args[0].handleError(expected, null, { hot: true, name: 'View' })
		assert.match(errors[0][0], /<View>/)

		function StaticView() {}
		markStatic(StaticView)
		assert.deepEqual(create(StaticView, { static: true }), {
			raw: [StaticView, { static: true }]
		})
		assert.deepEqual(create('div', null), { raw: ['div', null] })
		assert.equal(info.length, 1)
		assert.equal(rawCalls.length, 2)
	} finally {
		console.info = originalInfo
		console.error = originalError
	}
})

test('HMR setup carries module state, updates component wrappers, and invalidates changed ordinary exports', async function () {
	const originalInfo = console.info
	console.info = function () {}
	try {
		const create = enableHMR({
			Component: class FakeComponent {
				constructor(...args) { this.args = args }
			},
			createComponentRaw() {},
			makeDyn(component) { return component }
		})
		function OldComponent() { return 'old' }
		create(OldComponent)
		const wrapper = OldComponent[KEY_HMRWRAP]

		const data = {}
		let disposeHandler
		let accepted = 0
		const oldModule = Promise.resolve({ OldComponent })
		setup({
			accept() { accepted += 1 },
			current: oldModule,
			data,
			dispose(handler) { disposeHandler = handler },
			invalidate() { throw new Error('unexpected invalidation') }
		})
		disposeHandler(data)
		assert.equal(data[KEY_HMRWRAP], oldModule)

		function UpdatedComponent() { return 'updated' }
		setup({
			accept() { accepted += 1 },
			current: Promise.resolve({ OldComponent: UpdatedComponent }),
			data,
			dispose() {},
			invalidate() { throw new Error('unexpected invalidation') }
		})
		await Promise.resolve()
		await Promise.resolve()
		assert.equal(wrapper.hot, true)
		assert.equal(UpdatedComponent[KEY_HMRWRAP], wrapper)
		assert.equal(wrapper.peek()(), 'updated')
		assert.equal(accepted, 2)

		const invalidations = []
		setup({
			accept() {},
			current: Promise.resolve({ version: 2 }),
			data: { [KEY_HMRWRAP]: Promise.resolve({ version: 1 }) },
			dispose() {},
			invalidate(reason) { invalidations.push(reason) }
		})
		await Promise.resolve()
		await Promise.resolve()
		assert.deepEqual(invalidations, ['[rEFui HMR] Non HMR-able export "version" changed.'])
		assert.equal(typeof hotEnabled, 'boolean')
	} finally {
		console.info = originalInfo
	}
})

test('browser preset exports namespace maps, aliases, and reactive class and style directives', async function () {
	const originalDocument = globalThis.document
	const fakeDocument = { name: 'preset document' }
	globalThis.document = fakeDocument
	try {
		const browser = await import(new URL('../src/presets/browser.js?test', import.meta.url))
		assert.equal(browser.defaults.doc, fakeDocument)
		assert.equal(browser.namespaces.svg, 'http://www.w3.org/2000/svg')
		assert.equal(browser.tagNamespaceMap.path, 'svg')
		assert.equal(browser.propAliases.class, 'attr:class')
		assert.deepEqual(browser.tagAliases, {})

		const classes = new Set()
		const node = {
			classList: {
				add(value) { classes.add(value) },
				remove(value) { classes.delete(value) }
			},
			style: {}
		}
		const active = signal(true)
		const color = signal('red')
		browser.directives.class('active')(node, active)
		browser.directives.style('color')(node, color)
		await nextTick()
		assert.equal(classes.has('active'), true)
		assert.equal(node.style.color, 'red')

		active.value = false
		color.value = null
		await nextTick()
		await nextTick()
		assert.equal(classes.has('active'), false)
		assert.equal(node.style.color, 'unset')
		assert.equal(browser.defaults.onDirective('unknown', 'x'), undefined)
	} finally {
		if (originalDocument === undefined) delete globalThis.document
		else globalThis.document = originalDocument
	}
})

test('class writes survive a caught tick failure without reporting it again', async function () {
	const originalDocument = globalThis.document
	globalThis.document = {}
	try {
		const { directives } = await import('refui/browser')
		const classes = new Set()
		const node = { classList: {
			add(key) { classes.add(key) },
			remove(key) { classes.delete(key) }
		} }
		const active = signal(true)
		const stop = collectDisposers(() => directives.class('active')(node, active))
		for (const value of [true, false]) {
			const failure = new Error('observer failure')
			const fail = signal(false)
			watch(function () { if (fail.value) throw failure })
			active.value = value
			fail.value = true
			await assert.rejects(nextTick(), error => error === failure)
			assert.equal(classes.has('active'), value)
			// Let node:test detect any rejection from the internal write promise.
			await new Promise(resolve => setImmediate(resolve))
		}
		stop()
	} finally {
		if (originalDocument === undefined) delete globalThis.document
		else globalThis.document = originalDocument
	}
})

test('class selectors use the same strict NaN comparison on mount and update', async function () {
	const originalDocument = globalThis.document
	globalThis.document = {}
	try {
		const { createClassSelector, directives } = await import('refui/browser')
		const selected = signal(0)
		let active
		const stop = collectDisposers(function () {
			const match = createClassSelector(selected)
			directives.class('active')({ classList: {
				add() { active = true },
				remove() { active = false }
			} }, match(NaN))
		})
		await nextTick()
		assert.equal(active, false)
		selected.value = NaN
		await nextTick()
		assert.equal(active, false)
		stop()
	} finally {
		if (originalDocument === undefined) delete globalThis.document
		else globalThis.document = originalDocument
	}
})

test('class selectors visit only the old and new keys and release each mounted directive', async function () {
	const originalDocument = globalThis.document
	globalThis.document = {}
	try {
		const { createClassSelector, directives } = await import('refui/browser')
		const selected = signal(null)
		const owner = new EffectScope()
		const match = owner._call(() => createClassSelector(selected))
		const active = directives.class('active')
		const calls = []
		function node(name) {
			return {
				classList: {
					add(key) { calls.push(name + '+' + key) },
					remove(key) { calls.push(name + '-' + key) }
				}
			}
		}
		const id = {}
		const shared = match(id)
		assert.equal(isSignal(shared), false)
		const first = new EffectScope()
		first._call(() => active(node('a'), shared))
		const slots = []
		const stop = collectDisposers(() => active(node('b'), shared), undefined, slots)
		const last = new EffectScope()
		last._call(() => {
			active(node('c'), match(null))
			active(node('d'), match(0))
			directives.class('focus')(node('e'), match(id))
		})
		await nextTick()
		assert.deepEqual(calls, ['a-active', 'b-active', 'c+active', 'd-active', 'e-focus'])

		calls.length = 0
		selected.value = 0
		selected.value = id
		await nextTick()
		assert.deepEqual(calls, ['c-active', 'a+active', 'b+active', 'e+focus'])
		first.destroy()
		assert.equal(typeof slots[0], 'function')
		slots[0]()
		stop()
		calls.length = 0
		selected.value = 0
		await nextTick()
		assert.deepEqual(calls, ['e-focus', 'd+active'])

		calls.length = 0
		const remount = new EffectScope()
		remount._call(() => active(node('f'), shared))
		await nextTick()
		assert.deepEqual(calls, ['f-active'])
		calls.length = 0
		const cancel = selected.connect(() => remount.destroy(), false)
		selected.value = id
		await nextTick()
		assert.deepEqual(calls, ['d-active', 'e+focus'])
		cancel()
		owner.destroy()
		assert.equal(selected.connected, false)
		calls.length = 0
		selected.value = 0
		await nextTick()
		assert.deepEqual(calls, [])
		last.destroy()
	} finally {
		if (originalDocument === undefined) delete globalThis.document
		else globalThis.document = originalDocument
	}
})

test('class selectors keep numeric slots distinct from sparse and non-numeric keys across disposal', async function () {
	const originalDocument = globalThis.document
	globalThis.document = {}
	try {
		const { createClassSelector, directives } = await import('refui/browser')
		const selected = signal(-2)
		const owner = new EffectScope()
		const match = owner._call(() => createClassSelector(selected, true))
		const active = directives.class('active')
		const calls = []
		function mount(key, name) {
			const row = new EffectScope()
			row._call(() => active({ classList: {
				add() { calls.push('+' + name) },
				remove() { calls.push('-' + name) }
			} }, match(key)))
			return row
		}
		const first = mount(-2, 'first')
		const middle = mount(-1, 'middle')
		const last = mount(0, 'last')
		const duplicate = mount(-2, 'duplicate')
		const sparse = mount(2, 'sparse')
		const text = mount('0', 'text')
		const adjacent = mount(1, 'adjacent')
		const another = mount(2, 'another')
		await nextTick()
		assert.deepEqual(calls, ['+first', '-middle', '-last', '+duplicate', '-sparse', '-text', '-adjacent', '-another'])
		calls.length = 0
		first.destroy()
		middle.destroy()
		const replacement = mount(-1, 'replacement')
		for (const key of [-1, '0', -0, 2]) {
			selected.value = key
			await nextTick()
		}
		assert.deepEqual(calls, ['-replacement', '-duplicate', '+replacement', '-replacement', '+text', '-text', '+last', '-last', '+sparse', '+another'])
		for (const row of [last, duplicate, replacement, sparse, adjacent, another, text]) row.destroy()

		calls.length = 0
		const high = mount(Number.MAX_SAFE_INTEGER, 'high')
		const low = mount(Number.MIN_SAFE_INTEGER, 'low')
		await nextTick()
		selected.value = Number.MAX_SAFE_INTEGER
		await nextTick()
		assert.deepEqual(calls, ['-high', '-low', '+high'])
		owner.destroy()
		high.destroy()
		low.destroy()
	} finally {
		if (originalDocument === undefined) delete globalThis.document
		else globalThis.document = originalDocument
	}
})

test('a class match remounted before the first tick cannot redirect a stale write', async function () {
	const originalDocument = globalThis.document
	globalThis.document = {}
	try {
		const { createClassSelector, directives } = await import('refui/browser')
		const selected = signal(1)
		const owner = new EffectScope()
		const match = owner._call(() => createClassSelector(selected))
		const fixed = Object.freeze(match(1))
		const active = directives.class('active')
		const calls = []
		const first = new EffectScope(), next = new EffectScope()
		first._call(() => active({ classList: { add() { calls.push('old') } } }, fixed))
		first.destroy()
		next._call(() => active({ classList: {
			add() { calls.push('new') },
			remove() { calls.push('off') }
		} }, fixed))
		await nextTick()
		assert.deepEqual(calls, ['new'])
		selected.value = 2
		await nextTick()
		assert.deepEqual(calls, ['new', 'off'])
		next.destroy()
		owner.destroy()
	} finally {
		if (originalDocument === undefined) delete globalThis.document
		else globalThis.document = originalDocument
	}
})

test('moving class selector keys remain reactive after the first row is disposed', async function () {
	const originalDocument = globalThis.document
	globalThis.document = {}
	try {
		const { createClassSelector, directives } = await import('refui/browser')
		const selected = signal(1)
		const owner = new EffectScope()
		const match = owner._call(() => createClassSelector(selected))
		const active = directives.class('active')
		const first = new EffectScope()
		const second = new EffectScope()
		const keyA = signal(1), keyB = signal(2)
		const calls = []
		const node = { classList: {
			add() { calls.push(true) },
			remove() { calls.push(false) }
		} }
		first._call(() => active(node, match(keyA)))
		second._call(() => active(node, match(keyB)))
		await nextTick()
		assert.deepEqual(calls, [true, false])
		first.destroy()
		assert.equal(keyA.connected, false)
		keyB.value = 1
		await nextTick()
		selected.value = 3
		await nextTick()
		assert.deepEqual(calls, [true, false, true, false])
		second.destroy()
		assert.equal(keyB.connected, false)
		owner.destroy()
		assert.equal(selected.connected, false)
	} finally {
		if (originalDocument === undefined) delete globalThis.document
		else globalThis.document = originalDocument
	}
})

test('class writes keep their order across repeated targets, directives and tick observers', async function () {
	const originalDocument = globalThis.document
	globalThis.document = {}
	try {
		const { directives } = await import(new URL('../src/presets/browser.js?order', import.meta.url))
		const active = directives.class('active')
		const focus = directives.class('focus')
		const calls = []
		function target(name) {
			return {
				classList: {
					add(key) { calls.push(name + '+' + key) },
					remove(key) { calls.push(name + '-' + key) }
				}
			}
		}
		const a = target('a'), b = target('b')
		const enabled = signal(false)
		active(a, enabled)
		active(b, enabled)
		active(a, signal(false))
		focus(b, signal(true))
		active(a, signal(true))
		active(a, signal(false))
		nextTick(() => calls.push('next'))
		active(b, signal(false))
		assert.deepEqual(calls, [])
		await nextTick()
		assert.deepEqual(calls, [
			'a-active', 'b-active', 'a-active', 'b+focus', 'a+active', 'a-active', 'next', 'b-active'
		])

		calls.length = 0
		const saved = tick()
		active(a, signal(true))
		saved.then(() => calls.push('saved'))
		active(b, signal(true))
		await saved
		assert.deepEqual(calls, ['a+active', 'saved', 'b+active'])

		calls.length = 0
		enabled.value = true
		await nextTick()
		assert.deepEqual(calls, ['a+active', 'b+active'])

		calls.length = 0
		const moving = signal(false)
		active(a, moving)
		active(b, moving)
		moving.value = true
		await nextTick()
		assert.deepEqual(calls, ['a-active', 'b-active', 'a+active', 'b+active'])
	} finally {
		if (originalDocument === undefined) delete globalThis.document
		else globalThis.document = originalDocument
	}
})

test('cached class directives read the current attribute at flush and preserve other classes', async function () {
	const originalDocument = globalThis.document
	globalThis.document = {}
	try {
		const { directives } = await import(new URL('../src/presets/browser.js?classes', import.meta.url))
		const active = directives.class('active')
		const calls = []
		const classList = {
			add(key) { calls.push(['add', key]) },
			remove(key) { calls.push(['remove', key]) }
		}
		const node = {
			classList,
			class: null,
			getAttribute(name) { return this[name] },
			setAttribute(name, next) { this[name] = next }
		}

		active({ classList }, false)
		const enabled = signal(false)
		active(node, enabled)
		await nextTick()
		assert.equal(node.class, null)
		enabled.value = true
		await nextTick()
		assert.equal(node.class, 'active')
		enabled.value = false
		await nextTick()
		assert.equal(node.class, '')
		assert.deepEqual(calls, [['remove', 'active']])

		active(node, false)
		node.class = 'base active'
		await nextTick()
		assert.deepEqual(calls.slice(1), [['remove', 'active']])
		node.class = 'base'
		active(node, true)
		await nextTick()
		assert.deepEqual(calls.at(-1), ['add', 'active'])
	} finally {
		if (originalDocument === undefined) delete globalThis.document
		else globalThis.document = originalDocument
	}
})
