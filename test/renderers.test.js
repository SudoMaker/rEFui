import assert from 'node:assert/strict'
import test from 'node:test'

import { Async, createComponent, dispose, render } from 'refui/components'
import { createDOMRenderer } from 'refui/dom'
import { isProduction } from 'refui/constants'
import { createHTMLRenderer } from 'refui/html'
import { createRenderer } from 'refui/renderer'
import devRuntime from 'refui/jsx-dev-runtime'
import runtime from 'refui/jsx-runtime'
import { R as Reflow, isNode as isReflowNode, markNode } from 'refui/reflow'
import { EffectScope, collectDisposers, nextTick, signal, watch } from 'refui/signal'
import { fragmentHTML } from './expected-html.js'

test('HTML serialization omits false boolean attributes and event directives', async function () {
	const R = createHTMLRenderer()
	const checked = signal(true)
	const view = createComponent(function Input() {
		return function () {
			return R.c('input', {
				disabled: false,
				checked,
				'on-once:click': function () {}
			})
		}
	})
	const node = render(view, R)

	assert.equal(R.serialize(node), '<input checked/>')

	checked.value = false
	await nextTick()

	assert.equal(R.serialize(node), '<input/>')
	dispose(view)
})

test('HTML fragment removal stays detached after the scheduler flushes', async function () {
	const R = createHTMLRenderer()
	const fragment = R.createFragment('test')
	R.appendNode(fragment, R.c('b', null, 'ok'))
	const parent = R.c('div', null, fragment)

	R.removeNode(fragment)
	await nextTick()

	assert.equal(R.serialize(parent), '<div></div>')
})

test('HTML fragments keep their children when moved after a batched append', function () {
	const R = createHTMLRenderer()
	const inner = R.createFragment('inner')
	R.appendNode(inner, R.c('b', null, 'one'), R.c('i', null, 'two'))
	const outer = R.createFragment('outer')
	R.appendNode(outer, R.c('u', null, 'before'), inner, R.c('em', null, 'after'))
	const firstParent = R.c('div', null, outer)
	const secondParent = R.c('section')
	const innerHTML = fragmentHTML('inner', '<b>one</b><i>two</i>')

	assert.equal(
		R.serialize(firstParent),
		`<div>${fragmentHTML('outer', `<u>before</u>${innerHTML}<em>after</em>`)}</div>`
	)

	R.appendNode(secondParent, inner)

	assert.equal(R.serialize(firstParent), `<div>${fragmentHTML('outer', '<u>before</u><em>after</em>')}</div>`)
	assert.equal(R.serialize(secondParent), `<section>${innerHTML}</section>`)
})

test('HTML host operations reparent ordinary nodes', function () {
	const R = createHTMLRenderer()
	const one = R.c('b', null, 'one')
	const two = R.c('i', null, 'two')
	const three = R.c('u', null, 'three')
	const first = R.c('div', null, one, two, three)
	const second = R.c('section')

	R.insertBefore(three, one)
	R.appendNode(second, one)

	assert.equal(R.serialize(first), '<div><u>three</u><i>two</i></div>')
	assert.equal(R.serialize(second), '<section><b>one</b></section>')
})

test('HTML fragments inserted before ordinary nodes retain their semantic parent', function () {
	const R = createHTMLRenderer()
	const fragment = R.createFragment('fragment')
	R.appendNode(fragment, R.c('b', null, 'fragment child'))
	const sibling = R.c('i', null, 'sibling')
	const parent = R.c('div', null, sibling)
	const siblingParent = R.c('section')

	R.insertBefore(fragment, sibling)
	R.appendNode(siblingParent, sibling)

	assert.equal(R.clearFragment(fragment), true)
	assert.equal(R.serialize(parent), `<div>${fragmentHTML('fragment')}</div>`)
	assert.equal(R.serialize(siblingParent), '<section><i>sibling</i></section>')
})

test('element renderer metadata is not forwarded as host props', function () {
	const HTML = createHTMLRenderer()
	let receivedProps
	const R = createRenderer({
		...HTML.nodeOps,
		setProps(node, props) {
			receivedProps = props
			HTML.nodeOps.setProps(node, props)
		}
	})
	const ordinaryProps = { id: 'ordinary' }
	R.c('span', ordinaryProps)
	assert.equal(receivedProps, ordinaryProps)
	const inheritedProps = Object.assign(Object.create({ title: 'inherited' }), { id: 'own' })
	R.c('span', inheritedProps)
	assert.notEqual(receivedProps, inheritedProps)
	assert.deepEqual(receivedProps, { id: 'own' })

	let referenced
	const metadataProps = {
		$ref(value) {
			referenced = value
		},
		children: 'metadata only',
		id: 'view'
	}
	const node = R.c('div', metadataProps, 'body')

	assert.notEqual(receivedProps, metadataProps)
	assert.deepEqual(receivedProps, { id: 'view' })
	assert.equal(referenced, node)
	assert.equal(R.serialize(node), '<div id="view">body</div>')
})

test('bulk-cleared fragment descendants are reused without detached host removals', function () {
	const HTML = createHTMLRenderer()
	let detachedRemoveAttempts = 0
	const R = createRenderer({
		...HTML.nodeOps,
		removeNode(node) {
			if (!node.parent) detachedRemoveAttempts += 1
			HTML.nodeOps.removeNode(node)
		}
	})
	const fragment = R.createFragment('outer')
	const nestedFragment = R.createFragment('inner')
	const directChild = R.c('b', null, 'direct')
	const nestedChild = R.c('i', null, 'nested')
	const staleReference = R.c('u', null, 'stale')
	R.appendNode(nestedFragment, nestedChild)
	R.appendNode(fragment, directChild, nestedFragment, staleReference)
	const oldParent = R.c('div', null, fragment)

	assert.equal(R.clearFragment(fragment), true)

	const newParent = R.c('section')
	R.appendNode(newParent, directChild, nestedChild)
	const inserted = R.c('em', null, 'inserted')
	R.insertBefore(inserted, staleReference)
	R.appendNode(newParent, inserted)

	assert.equal(R.serialize(oldParent), `<div>${fragmentHTML('outer')}</div>`)
	assert.equal(
		R.serialize(newParent),
		'<section><b>direct</b><i>nested</i><em>inserted</em></section>'
	)
	assert.equal(detachedRemoveAttempts, 0)
})

test('single empty-string children remain omitted during normalization', function () {
	const R = createHTMLRenderer()

	assert.deepEqual(R.normalizeChildren(['']), [])
})

test('nested and reentrant normalization keep separate text buffers and leave inputs intact', function () {
	const R = createDOMRenderer({ doc: createRecordingDocument() })
	const middle = R.c('i')
	const value = signal('label')
	const nested = Object.freeze(['b', () => {
		const inner = R.normalizeChildren(['independent', [' call']])
		assert.deepEqual(inner.map(node => node.data), ['independent call'])
		return ['c', middle, 'd']
	}])
	const input = Object.freeze(['a', nested, 'e', value, ['f', 'g']])
	const nodes = R.normalizeChildren(input)
	assert.equal(nodes[1], middle)
	assert.deepEqual(nodes.map(node => node.data), ['abc', '', 'de', 'label', 'fg'])
})

test('the development JSX runtime uses the renderer supplied to wrap', function () {
	const calls = []
	const renderer = {
		c(...args) {
			calls.push(args)
			return 'custom node'
		},
		f: 'custom fragment',
		isNode() {
			return false
		}
	}
	const wrapped = devRuntime.wrap(renderer)

	assert.equal(wrapped.jsxDEV('x', { children: 'y' }), 'custom node')
	assert.deepEqual(calls, [['x', { children: 'y' }, 'y']])
	assert.equal(wrapped.Fragment, 'custom fragment')
})

test('Reflow accepts async components without props', function () {
	assert.doesNotThrow(function () {
		Reflow.c(async function AsyncComponent() {
			return function () {
				return 'ok'
			}
		}, null)
	})
})

test('Async stays inert when its future resolves after owner disposal', async function () {
	const R = createHTMLRenderer()
	let resolve
	let renderCount = 0
	const future = new Promise(function (done) {
		resolve = done
	})
	const view = createComponent(function View() {
		return function () {
			return R.c(Async, { future }, function ({ result }) {
				renderCount += 1
				return R.c('b', null, result)
			})
		}
	})

	render(view, R)
	dispose(view)
	resolve('done')
	await nextTick()
	await nextTick()

	assert.equal(renderCount, 0)
})

test('Reflow forwards ordinary props to an async fallback', async function () {
	const R = createHTMLRenderer()
	let resolve
	const abstract = Reflow.c(
		function AsyncComponent() {
			return new Promise(function (done) {
				resolve = done
			})
		},
		{
			label: 'loading',
			fallback: function ({ label }) {
				return function () {
					return R.c('i', null, label)
				}
			}
		}
	)
	const view = createComponent(function View() {
		return abstract
	})
	const node = render(view, R)

	await nextTick()
	assert.equal(R.serialize(node), fragmentHTML('Future', '<i>loading</i>'))

	resolve(function () {
		return R.c('b', null, 'done')
	})
	await nextTick()
	dispose(view)
})

test('HTML renderer escapes text, comments, attributes, and supports raw HTML and self-closing expansion', async function () {
	const R = createHTMLRenderer()
	const text = signal('<unsafe & text>')
	const title = signal('"quoted"')
	const rawValue = signal('<b>raw</b>')
	let anchor
	const node = R.c('div', { title },
		text,
		R.nodeOps.rawHTML`<section>${rawValue}</section>`,
		R.c('input', null, 'child')
	)
	anchor = R.nodeOps.createAnchor('<debug>', true)
	R.appendNode(node, anchor)
	assert.equal(
		R.serialize(node),
		'<div title="&quot;quoted&quot;">&lt;unsafe &amp; text&gt;<section><b>raw</b></section><input>child</input><![[debug]]></div>'
	)

	text.value = 'updated'
	title.value = false
	rawValue.value = '<i>next</i>'
	await nextTick()
	assert.equal(
		R.serialize(node),
		'<div>updated<section><i>next</i></section><input>child</input><![[debug]]></div>'
	)
	assert.doesNotThrow(function () {
		R.nodeOps.insertBefore(R.c('b'), R.c('i'))
	})
})

test('renderer normalizes primitives, nested arrays, objects, functions, signals, and promises', async function () {
	const R = createHTMLRenderer()
	const value = signal('signal')
	const circular = {}
	circular.self = circular
	const children = R.normalizeChildren([
		'a', 1, true,
		null, undefined,
		['b', function () { return function () { return 'c' } }],
		{ key: 'value' }, circular,
		value,
		Promise.resolve('later')
	])
	const node = R.c('div', null, children)
	const prefix = '<div>a1truebc{&quot;key&quot;:&quot;value&quot;}[object Object]'
	assert.equal(R.serialize(node), `${prefix}signal${fragmentHTML('Async')}</div>`)
	await nextTick()
	await nextTick()
	const resolved = fragmentHTML('Async', fragmentHTML('Then', 'later'))
	assert.equal(R.serialize(node), `${prefix}signal${resolved}</div>`)
	value.value = 'changed'
	await nextTick()
	assert.equal(R.serialize(node), `${prefix}changed${resolved}</div>`)

	assert.equal(R.ensureElement([]), null)
	assert.equal(R.serialize(R.ensureElement(['one'])), 'one')
	assert.equal(R.serialize(R.ensureElement(['one', 'two'])), fragmentHTML('Array', 'onetwo'))
})

test('renderer handles host, component, promise, static ref, and render target creation paths', async function () {
	const R = createHTMLRenderer()
	let hostRef
	const host = R.c('b', { $ref(value) { hostRef = value }, children: 'metadata' }, 'body')
	assert.equal(hostRef, host)
	assert.equal(R.serialize(host), '<b>body</b>')

	function View({ label }) {
		return function () {
			return R.c('i', null, label)
		}
	}
	const componentRef = signal(null)
	const componentNode = R.c(View, { $ref: componentRef, label: 'component' })
	assert.equal(R.serialize(componentNode), '<i>component</i>')
	assert.ok(componentRef.peek())

	const promiseNode = R.c(Promise.resolve(function () {
		return R.c('u', null, 'promise')
	}))
	await nextTick()
	await nextTick()
	assert.equal(R.serialize(promiseNode), fragmentHTML('Async', fragmentHTML('Then', '<u>promise</u>')))

	const target = R.c('div')
	const instance = R.render(target, View, { label: 'target' })
	assert.equal(R.serialize(target), '<div><i>target</i></div>')
	dispose(instance)
	dispose(componentRef.peek())
})

test('production JSX runtime handles keyed, singular, plural, absent children, and fragment wrapping', function () {
	const calls = []
	const renderer = {
		c(...args) {
			calls.push(args)
			return 'node'
		},
		f: 'fragment',
		isNode(value) {
			return value === calls
		}
	}
	const wrapped = runtime.wrap(renderer)
	assert.equal(wrapped.Fragment, 'fragment')
	assert.equal(wrapped.jsx('one', { children: 'child' }, 'key'), 'node')
	assert.equal(wrapped.jsx('many', { children: ['a', 'b'] }), 'node')
	assert.equal(wrapped.jsx('node-array', { children: calls }), 'node')
	assert.equal(wrapped.jsx('none', {}), 'node')
	assert.equal(wrapped.jsxs('plural', { children: ['x', 'y'] }, 0), 'node')
	assert.deepEqual(calls, [
		['one', { children: 'child', key: 'key' }, 'child'],
		['many', { children: ['a', 'b'] }, 'a', 'b'],
		['node-array', { children: calls }, calls],
		['none', {}],
		['plural', { children: ['x', 'y'], key: 0 }, 'x', 'y']
	])
	assert.equal(runtime.default, runtime)
	assert.equal(runtime.Fragment, 'fragment')
})

test('development JSX runtime logs source information and rethrows renderer failures', function () {
	const originalError = console.error
	const errors = []
	const expected = new Error('expected renderer failure')
	const renderer = {
		c() {
			throw expected
		},
		f: 'fragment',
		isNode() {
			return false
		}
	}
	const wrapped = devRuntime.wrap(renderer)
	console.error = function (...args) {
		errors.push(args)
	}
	try {
		assert.throws(function () {
			wrapped.jsxDEV(function Broken() {}, {}, null, false, {
				columnNumber: 3,
				fileName: 'view.jsx',
				lineNumber: 2
			})
		}, expected)
	} finally {
		console.error = originalError
	}
	assert.match(errors[0][0], /<Broken>.*view\.jsx:2:3/s)
	assert.equal(devRuntime.default, devRuntime)
})

function createRecordingDocument({ supportsOptions = true } = {}) {
	class RecordingNode {
		constructor(type, name, value = '') {
			this.attributes = new Map()
			this.childNodes = []
			this.data = value
			this.listeners = new Map()
			this.name = name
			this.nodeType = type
			this.parentNode = null
		}
		cloneNode() {
			return new RecordingNode(this.nodeType, this.name, this.data)
		}
		get firstChild() {
			return this.childNodes[0] || null
		}
		get lastChild() {
			return this.childNodes[this.childNodes.length - 1] || null
		}
		set textContent(value) {
			this.childNodes.length = 0
			this.data = String(value)
		}
		insertBefore(node, reference) {
			node.parentNode?.removeChild(node)
			const index = reference === null ? this.childNodes.length : this.childNodes.indexOf(reference)
			this.childNodes.splice(index, 0, node)
			node.parentNode = this
			return node
		}
		removeChild(node) {
			const index = this.childNodes.indexOf(node)
			if (index > -1) this.childNodes.splice(index, 1)
			node.parentNode = null
		}
		setAttribute(name, value) {
			this.attributes.set(name, String(value))
		}
		removeAttribute(name) {
			this.attributes.delete(name)
		}
		setAttributeNS(namespace, name, value) {
			this.attributes.set(`${namespace}:${name}`, String(value))
		}
		removeAttributeNS(namespace, name) {
			this.attributes.delete(`${namespace}:${name}`)
		}
		addEventListener(name, handler, options) {
			if (name === '__refui_event_option_test__' && supportsOptions) {
				options.passive
				options.once
			}
			this.listeners.set(name, { handler, options })
		}
		removeEventListener(name, handler) {
			const current = this.listeners.get(name)
			if (current?.handler === handler || name === '__refui_event_option_test__') {
				this.listeners.delete(name)
			}
		}
		dispatch(name, event = { type: name }) {
			this.listeners.get(name)?.handler(event)
		}
	}
	const doc = new RecordingNode(9, '#document')
	doc.created = []
	doc.createElement = function (name) {
		const node = new RecordingNode(1, name)
		doc.created.push(['html', name, node])
		return node
	}
	doc.createElementNS = function (namespace, name) {
		const node = new RecordingNode(1, name)
		node.namespace = namespace
		doc.created.push(['ns', name, node])
		return node
	}
	doc.createTextNode = function (value) {
		return new RecordingNode(3, '#text', String(value))
	}
	doc.createComment = function (value) {
		return new RecordingNode(8, '#comment', String(value))
	}
	doc.createDocumentFragment = function () {
		throw new Error('fragment behavior is outside this recording document contract')
	}
	return doc
}

test('DOM text bindings respect callable disposers and pending owner cleanup', async function () {
	const R = createDOMRenderer({ doc: createRecordingDocument() })
	const source = signal('first')
	const owner = new EffectScope()
	const owned = owner._call(() => R.text(source))
	const slots = []
	let external
	const dispose = collectDisposers(() => { external = R.text(source) }, undefined, slots)
	const stop = slots[0]
	assert.equal(typeof stop, 'function')
	stop()
	source.value = 'second'
	await nextTick()
	assert.equal(owned.data, 'second')
	assert.equal(external.data, 'first')
	source.value = 'third'
	owner.destroy()
	dispose()
	await nextTick()
	assert.equal(owned.data, 'second')
	assert.equal(source.connected, false)
})

test('DOM text bindings switch between strings, nested signals and other values', async function () {
	const R = createDOMRenderer({ doc: createRecordingDocument() })
	const source = signal('first')
	const owner = new EffectScope()
	const node = owner._call(() => R.text(source))
	assert.equal(node.data, 'first')
	const nested = signal(null)
	nested.poke(signal('inside'))
	for (const [value, expected] of [
		[nested, 'inside'], [0, '0'], [false, 'false'], [42n, '42'],
		[null, ''], [undefined, ''], ['last', 'last']
	]) {
		source.poke(value)
		source.trigger()
		await nextTick()
		assert.equal(node.data, expected)
	}
	owner.destroy()
	assert.equal(source.connected, false)
})

test('DOM text binding detaches a failed subscription without disrupting sibling bindings', async function () {
	const R = createDOMRenderer({ doc: createRecordingDocument() })
	const failure = new Error('text conversion failed')
	const invalid = signal({ toString() { throw failure } })
	const sibling = signal('first')
	const owner = new EffectScope()
	const node = owner._call(() => R.text(sibling))
	assert.throws(() => owner._call(() => R.text(invalid)), error => error === failure)
	assert.equal(invalid.connected, false)
	sibling.value = 'second'
	await nextTick()
	assert.equal(node.data, 'second')
	owner.destroy()
	assert.equal(sibling.connected, false)
})

test('DOM renderer applies aliases, namespaces, directives, macros, reactive props, text, and listeners', async function () {
	const doc = createRecordingDocument()
	const directives = []
	const R = createDOMRenderer({
		doc,
		macros: {
			focus(node, value) {
				node.focused = value
			}
		},
		namespaces: { svg: 'urn:svg', xlink: 'urn:xlink' },
		onDirective(prefix, key) {
			directives.push([prefix, key])
			if (prefix === 'custom') {
				return function (node, value) {
					node.custom = value
				}
			}
		},
		propAliases: { class: 'attr:class' },
		tagAliases: { icon: 'use' },
		tagNamespaceMap: { icon: 'svg' }
	})
	const title = signal('one')
	const text = signal('text')
	const handlerCalls = []
	const handler = signal(function (event) { handlerCalls.push(['first', event.type]) })
	const node = R.c('icon', {
		'attr:data-id': title,
		class: 'icon',
		'custom:value': 3,
		'm:focus': true,
		'on:click': handler,
		'prop:value': title,
		'xlink:href': '#icon'
	}, text)
	assert.equal(node.name, 'use')
	assert.equal(node.namespace, 'urn:svg')
	assert.equal(node.attributes.get('class'), 'icon')
	assert.equal(node.attributes.get('data-id'), 'one')
	assert.equal(node.attributes.get('urn:xlink:href'), '#icon')
	assert.equal(node.custom, 3)
	assert.equal(node.focused, true)
	assert.equal(node.value, 'one')
	assert.equal(node.firstChild.data, 'text')
	assert.deepEqual(directives, [['custom', 'value'], ['xlink', 'href']])
	node.dispatch('click')
	assert.deepEqual(handlerCalls, [['first', 'click']])

	handler.value = function (event) { handlerCalls.push(['second', event.type]) }
	title.value = false
	text.value = 'updated'
	await nextTick()
	assert.equal(node.attributes.has('data-id'), false)
	assert.equal(node.value, false)
	assert.equal(node.firstChild.data, 'updated')
	node.dispatch('click')
	assert.deepEqual(handlerCalls.at(-1), ['second', 'click'])

	R.nodeOps.useMacro({
		name: 'mark',
		handler(target, value) {
			target.marked = value
		}
	})
	const marked = R.c('div', { 'm:mark': 5 })
	assert.equal(marked.marked, 5)
})

/** Native layout belongs to the document. Range markers remain ordinary DOM nodes. */
test('native layout batching preserves anchor types and an explicit sync policy', function () {
	const doc = createRecordingDocument()
	doc.layoutScheduling = 'sync'
	createDOMRenderer({ doc })
	assert.equal(doc.layoutScheduling, 'sync')
	doc.registerNativeElement = () => {}
	const R = createDOMRenderer({ doc })
	assert.equal(doc.layoutScheduling, 'microtask')
	assert.equal(R.createAnchor().nodeType, 3)
	assert.equal(R.createAnchor('range', true).nodeType, 8)
	createDOMRenderer({ doc, layoutScheduling: 'sync' })
	assert.equal(doc.layoutScheduling, 'sync')
})

/** Bindings validate the final native name once, even for reactive properties. */
test('unknown native JSX properties warn only in development', async function (t) {
	const warn = t.mock.method(console, 'warn', () => {})
	const doc = createRecordingDocument()
	createDOMRenderer({ doc }).c('div', { custom: 12 })
	doc.registerNativeElement = () => {}
	const R = createDOMRenderer({ doc, propAliases: { rotation: 'frameCenterRotation', title: 'data' } })
	const angle = signal(90)
	const view = R.createNode('view')
	view.localName = 'view'
	Object.defineProperty(view, 'writeOnly', {
		get() { throw new Error('validation invoked a getter') },
		set(value) { this.lastWrite = value }
	})
	R.setProps(view, {
		title: 'text', rotation: angle, writeOnly: 42, 'prop:metadata': 'allowed',
		'attr:name': 'a', 'data-tag': 'b', 'on:change': () => {}
	})
	angle.value = 180
	await nextTick()
	assert.equal(view.lastWrite, 42)
	assert.equal(view.frameCenterRotation, 180)
	assert.equal(warn.mock.callCount(), isProduction ? 0 : 1)
	if (!isProduction) assert.match(warn.mock.calls[0].arguments[0], /frameCenterRotation.*<view>/)
})

test('DOM renderer provides once and passive event fallbacks when option detection is unavailable', async function () {
	const doc = createRecordingDocument({ supportsOptions: false })
	const R = createDOMRenderer({ doc })
	const calls = []
	const node = R.c('button', {
		'on-once:click': function () { calls.push('once') },
		'on-passive:scroll': function () { calls.push('passive') }
	})
	node.dispatch('click')
	node.dispatch('click')
	assert.deepEqual(calls, ['once'])
	node.dispatch('scroll')
	assert.deepEqual(calls, ['once'])
	await nextTick()
	assert.deepEqual(calls, ['once', 'passive'])
})

test('Reflow marks abstract nodes and preserves component and async props until renderer resolution', async function () {
	const R = createHTMLRenderer()
	function View({ label }) {
		return function () {
			return R.c('b', null, label)
		}
	}
	const abstract = Reflow.c(View, { label: 'reflow' })
	assert.equal(typeof abstract, 'function')
	assert.equal(R.serialize(R.ensureElement(abstract)), '<b>reflow</b>')
	const marked = []
	assert.equal(isReflowNode(marked), false)
	markNode(marked)
	assert.equal(isReflowNode(marked), true)

	let resolve
	const asyncAbstract = Reflow.c(function AsyncView({ label }) {
		return new Promise(function (done) {
			resolve = function () {
				done(function () { return R.c('i', null, label) })
			}
		})
	}, { label: 'async', suspensed: false })
	const view = createComponent(function Root() {
		return asyncAbstract
	})
	const node = render(view, R)
	resolve()
	await nextTick()
	await nextTick()
	assert.equal(R.serialize(node), fragmentHTML('Future', '<i>async</i>'))
	dispose(view)
})

test('DOM defer writes after children, keeps ref timing, and binds signals', async function () {
	const doc = createRecordingDocument()
	const createElement = doc.createElement
	const trace = []
	doc.createElement = function (tag) {
		const node = createElement(tag)
		if (tag !== 'select') return node
		let value = ''
		Object.defineProperty(node, 'value', {
			get() { return value },
			set(next) {
				trace.push(['value', next, this.childNodes.length])
				if (this.childNodes.some(option => option.value === next)) value = next
			}
		})
		Object.defineProperty(node, 'selectedIndex', {
			set(next) { trace.push(['index', next, this.childNodes.length]) }
		})
		return node
	}
	const R = createDOMRenderer({ doc, propAliases: { choice: 'value' } })
	const selected = signal('b')
	const wrap = runtime.wrap(R)
	const instance = createComponent(function () {
		return function () {
			return wrap.jsxs('select', {
				id: 'picker',
				'defer:choice': selected,
				'defer:selectedIndex': 1,
				$ref(node) {
					trace.push(['ref', node.id, node.childNodes.length])
					// A deferred property on a reentrant creation must not consume
					// or overwrite the outer element's pending props.
					R.c('select', { 'defer:value': 'inner' }, R.c('option', { value: 'inner' }))
				},
				children: [R.c('option', { value: 'a' }), R.c('option', { value: 'b' })]
			})
		}
	})
	const node = render(instance, R)
	assert.equal(node.value, 'b')
	assert.deepEqual(trace, [
		['ref', 'picker', 0],
		['value', 'inner', 1],
		['value', 'b', 2],
		['index', 1, 2]
	])
	assert.equal(node['defer:value'], undefined)
	selected.value = 'a'
	await nextTick()
	assert.equal(node.value, 'a')
	assert.deepEqual(trace.at(-1), ['value', 'a', 2])
	dispose(instance)
	selected.value = 'b'
	await nextTick()
	assert.equal(node.value, 'a')
})

test('defer composes with DOM directives and aliases', function () {
	const doc = createRecordingDocument()
	const R = createDOMRenderer({ doc, propAliases: { later: 'defer:prop:metadata' } })
	const seen = []
	const node = R.c('button', {
		'attr:title': 'eager',
		'defer:attr:title': 'ready',
		'defer:on:change': () => seen.push('change'),
		later: 'kept',
		$ref(el) {
			assert.equal(el.attributes.get('title'), 'eager')
			assert.equal(el.metadata, undefined)
			el.dispatch('change')
		}
	}, R.c('span'))
	assert.equal(node.attributes.get('title'), 'ready')
	assert.equal(node.metadata, 'kept')
	node.dispatch('change')
	assert.deepEqual(seen, ['change'])
})

test('DOM defer runs once for an empty element through createElement', function () {
	const doc = createRecordingDocument()
	const R = createDOMRenderer({ doc })
	const trace = []
	const node = R.createElement('div', {
		'defer:ready': 'yes',
		$ref(el) {
			Object.defineProperty(el, 'ready', {
				set(value) { trace.push([value, this.childNodes.length]) }
			})
			assert.deepEqual(trace, [])
		}
	})
	assert.deepEqual(trace, [['yes', 0]])
	R.appendNode(node, R.c('span'))
	assert.deepEqual(trace, [['yes', 0]])
})
