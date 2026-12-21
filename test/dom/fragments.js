import assert from 'node:assert/strict'
import test from 'node:test'

import { createDOMRenderer, delegateTemplateEvent } from 'refui/dom'
import { createRenderer } from 'refui/renderer'

export function testDOMFragments(doc) {
	test('a fragment can move during a batch without losing the remaining children', function () {
		const R = createDOMRenderer({ doc })
		// Inserting the old parent into itself would fail the hierarchy check
		// before the browser checks whether the reference still belongs to it.
		for (const reuseParent of [false, true]) {
			const fragment = R.createFragment()
			const first = R.c('div', null, fragment)
			const second = R.c('section')
			const a = R.c('a')
			const b = reuseParent ? first : R.c('b')
			const c = R.c('i')
			const nodes = [a, b, c]
			Object.defineProperty(nodes, 1, {
				get() {
					assert.equal(first.firstElementChild, a)
					R.appendNode(second, fragment)
					return b
				}
			})
			R.appendNodes(fragment, nodes)
			assert.equal(first.firstChild, null)
			assert.deepEqual(Array.from(second.children), [a, b, c])
			const last = R.c('div', null, fragment)
			assert.deepEqual(Array.from(last.children), [a, b, c])
			assert.equal(R.clearFragment(fragment), true)
		}
	})

	test('a batch follows an anchor that detaches and returns', function () {
		const R = createDOMRenderer({ doc })
		const fragment = R.createFragment()
		const parent = R.c('div', null, fragment)
		const end = parent.lastChild
		const a = R.c('a')
		const b = R.c('b')
		const c = R.c('i')
		const nodes = [a, b, c]
		Object.defineProperty(nodes, 1, {
			get() {
				parent.removeChild(end)
				return b
			}
		})
		Object.defineProperty(nodes, 2, {
			get() {
				parent.appendChild(end)
				return c
			}
		})
		R.appendNodes(fragment, nodes)
		assert.deepEqual(Array.from(parent.children), [a, c])
		const other = R.c('div', null, fragment)
		assert.deepEqual(Array.from(other.children), [a, b, c])
	})

	test('batch insertion propagates an invalid hierarchy when the anchor has not moved', function () {
		const R = createDOMRenderer({ doc })
		const fragment = R.createFragment()
		const parent = R.c('div', null, fragment)
		assert.throws(() => R.appendNode(fragment, R.c('span'), parent))
	})

	test('a custom insertBefore override applies to every child in a batch', function () {
		const dom = createDOMRenderer({ doc })
		const calls = []
		const R = createRenderer({
			...dom.nodeOps,
			insertBefore(node, ref) {
				calls.push(node)
				dom.nodeOps.insertBefore(node, ref)
			}
		})
		const fragment = R.createFragment()
		const a = R.c('a')
		const b = R.c('b')
		R.appendNode(fragment, a, b)
		assert.deepEqual(calls, [a, b])
	})

	for (const parentage of ['host', 'core']) {
		for (const kind of ['element', 'fragment']) {
			test(`insertBefore preserves a self-referenced ${kind} with ${parentage} parent tracking`, function () {
				const dom = createDOMRenderer({ doc })
				const R = parentage === 'host' ? dom : createRenderer({ ...dom.nodeOps, getParent: undefined })
				const child = R.c('i')
				const node = kind === 'fragment' ? R.c(R.f, null, child) : child
				const before = R.c('a')
				const after = R.c('b')
				const outer = R.c(R.f, null, before, node, after)
				const first = R.c('div', null, outer)
				const second = R.c('section')

				R.insertBefore(node, node)
				assert.deepEqual(Array.from(first.children), [before, child, after])

				// The host can still look correct after losing logical membership.
				R.appendNode(second, outer)
				assert.equal(first.firstChild, null)
				assert.deepEqual(Array.from(second.children), [before, child, after])
			})
		}
	}

	test('fragment moves follow logical membership even when the host tree differs', function () {
		const R = createDOMRenderer({ doc })
		const outer = R.createFragment('outer')
		const inner = R.createFragment('inner')
		const a = R.c('a')
		const b = R.c('b')
		const c = R.c('i')
		const foreign = R.c('span')
		const first = R.c('div')
		const second = R.c('section')

		R.appendNode(outer, a, c)
		R.appendNode(first, outer)
		R.appendNode(inner, b)
		R.insertBefore(inner, c)
		R.insertBefore(c, a)
		first.insertBefore(foreign, b)
		first.removeChild(a)
		R.appendNode(second, outer)
		assert.equal(first.firstChild, foreign)
		assert.equal(first.lastChild, foreign)
		assert.deepEqual(Array.from(second.children), [c, a, b])

		R.insertBefore(b, a)
		R.removeNode(inner)
		R.appendNode(first, inner)
		assert.deepEqual(Array.from(first.children), [foreign])
		assert.deepEqual(Array.from(second.children), [c, b, a])
		R.removeNode(outer)
		R.appendNode(inner, a)
		R.appendNode(second, outer)
		assert.deepEqual(Array.from(first.children), [foreign, a])
		assert.deepEqual(Array.from(second.children), [c, b])
	})

	test('a failed bulk clear preserves nested owners and a successful clear releases direct children', function () {
		const R = createDOMRenderer({ doc })
		const outer = R.createFragment()
		const inner = R.createFragment()
		const deep = R.createFragment()
		const a = R.c('a')
		const b = R.c('b')
		const sibling = R.c('span')
		R.appendNode(deep, b)
		R.appendNode(inner, deep)
		R.appendNode(outer, a, inner)
		const parent = R.c('div', null, outer, sibling)
		assert.equal(R.clearFragment(outer), false)
		assert.equal(R.clearFragment(inner), false)
		R.insertBefore(a, b)
		R.removeNode(sibling)
		assert.equal(R.clearFragment(outer), true)
		assert.equal(parent.childElementCount, 0)
		R.appendNode(parent, inner)
		assert.deepEqual(Array.from(parent.children), [a, b])

		R.appendNode(outer, a)
		assert.equal(R.clearFragment(outer), false)
		R.removeNode(inner)
		assert.equal(R.clearFragment(outer), true)
		R.appendNode(parent, a, deep)
		assert.deepEqual(Array.from(parent.children), [a, b])
		R.removeNode(outer)
		assert.deepEqual(Array.from(parent.children), [a, b])
	})

	test('fragment ownership and delegated handlers leave no metadata on DOM objects', function () {
		const R = createDOMRenderer({ doc })
		const parent = R.c('div')
		const fragment = R.createFragment()
		const a = R.c('a')
		const b = Object.preventExtensions(R.c('b'))
		const Event = doc.defaultView?.Event ?? globalThis.Event
		const calls = []
		const nodes = [doc, parent, fragment, a, b]
		const keys = nodes.map(Reflect.ownKeys)
		const host = doc.body ?? doc
		host.appendChild(parent)
		try {
			R.appendNode(fragment, a, b)
			R.appendNode(parent, fragment)
			delegateTemplateEvent(R, a, 'click', () => calls.push('a'))
			delegateTemplateEvent(R, b, 'click', () => calls.push('b'))
			a.dispatchEvent(new Event('click', { bubbles: true }))
			R.insertBefore(b, a)
			b.dispatchEvent(new Event('click', { bubbles: true }))
			assert.deepEqual(calls, ['a', 'b'])
			assert.deepEqual(nodes.map(Reflect.ownKeys), keys)
			assert.equal(R.clearFragment(fragment), true)
			assert.deepEqual(nodes.map(Reflect.ownKeys), keys)
		} finally {
			host.removeChild(parent)
		}
	})

	test('copying DOM properties cannot transfer or overwrite logical parentage', function () {
		const R = createDOMRenderer({ doc })
		const a = R.c('a')
		const b = R.c('b')
		const fragment = R.createFragment()
		R.appendNode(fragment, a, b)
		const from = R.c('div', null, fragment)
		const to = R.c('div')
		Object.assign(b, a)
		R.appendNode(to, b)
		R.removeNode(fragment)
		assert.equal(to.firstChild, b)
		R.appendNode(from, fragment)
		assert.deepEqual(Array.from(from.children), [a])
	})

	test('each renderer tracks its own logical parent when a node moves between hosts', function () {
		const first = createDOMRenderer({ doc })
		const second = createRenderer(first.nodeOps)
		const a = first.createFragment()
		const b = second.createFragment()
		const x = first.c('div', null, a)
		const y = second.c('section', null, b)
		const node = first.c('span')
		const sibling = first.c('b')

		first.appendNode(a, node, sibling)
		second.appendNode(b, node)
		first.appendNode(a, node, node)
		assert.deepEqual(Array.from(x.children), [sibling, node])
		assert.equal(y.childElementCount, 0)

		second.removeNode(b)
		assert.deepEqual(Array.from(x.children), [sibling])
		second.appendNode(y, b)
		assert.equal(y.firstElementChild, node)
		first.removeNode(a)
		first.appendNode(x, a)
		assert.deepEqual(Array.from(x.children), [sibling, node])
		assert.equal(y.childElementCount, 0)
	})

	test('delegates can be replaced before and after a node becomes non-extensible', function () {
		const R = createDOMRenderer({ doc })
		const Event = doc.defaultView?.Event ?? globalThis.Event
		const parent = R.c('div')
		const host = doc.body ?? doc
		host.appendChild(parent)
		try {
			for (const preventFirst of [false, true]) {
				const node = R.c('button')
				const prototype = Object.getPrototypeOf(node)
				const keys = Reflect.ownKeys(node)
				const calls = []
				R.appendNode(parent, node)
				if (preventFirst) Object.preventExtensions(node)
				delegateTemplateEvent(R, node, 'click', () => calls.push('first'))
				node.dispatchEvent(new Event('click', { bubbles: true }))
				Object.preventExtensions(node)
				delegateTemplateEvent(R, node, 'click', () => calls.push('second'))
				delegateTemplateEvent(R, node, 'keydown', () => calls.push('key'))
				node.dispatchEvent(new Event('keydown', { bubbles: true }))
				node.dispatchEvent(new Event('click', { bubbles: true }))
				assert.deepEqual(calls, ['first', 'key', 'second'])
				assert.equal(Object.getPrototypeOf(node), prototype)
				assert.deepEqual(Reflect.ownKeys(node), keys)
			}
		} finally {
			host.removeChild(parent)
		}
	})

	test('non-extensible DOM nodes keep logical parents through repeated moves and clear', function () {
		const R = createDOMRenderer({ doc })
		const one = R.createFragment()
		const two = R.createFragment()
		const before = Object.preventExtensions(R.c('a'))
		const after = R.c('b')
		R.appendNode(one, before, after)
		const parent = R.c('div', null, one)
		Object.freeze(after)
		R.appendNode(two, after)
		R.insertBefore(before, after)
		assert.equal(parent.childElementCount, 0)
		R.removeNode(one)
		R.appendNode(parent, two)
		assert.deepEqual(Array.from(parent.children), [before, after])
		assert.equal(R.clearFragment(two), true)
		R.appendNode(one, after, before)
		R.appendNode(parent, one)
		R.removeNode(two)
		assert.deepEqual(Array.from(parent.children), [after, before])
	})

	test('a non-extensible fragment remains recognizable after detaching and clearing its owner', function () {
		const host = createDOMRenderer({ doc }).nodeOps
		const R = createRenderer({
			...host,
			createFragment() {
				return Object.preventExtensions(host.createFragment())
			}
		})
		const outer = R.createFragment()
		const inner = R.createFragment()
		const child = R.c('span')
		R.appendNode(inner, child)
		R.appendNode(outer, inner)
		const first = R.c('div', null, outer)
		assert.equal(R.clearFragment(outer), true)
		const second = R.c('section', null, inner)
		assert.equal(second.firstElementChild, child)
		R.removeNode(inner)
		R.appendNode(first, inner)
		assert.equal(first.firstElementChild, child)
		assert.equal(second.firstChild, null)
	})
}
