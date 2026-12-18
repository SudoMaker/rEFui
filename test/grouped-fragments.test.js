import assert from 'node:assert/strict'
import test from 'node:test'

import { createComponent, dispose, For, render } from 'refui/components'
import { nextTick, onDispose, signal } from 'refui/signal'
import { createRenderer } from 'refui/renderer'
import { createHTMLRenderer } from 'refui/html'
import { fragmentHTML } from './expected-html.js'

test('a grouped host moves a fragment as one child without core anchors or per-child inserts', function () {
	const host = createHTMLRenderer().nodeOps
	const inserts = []
	const R = createRenderer({
		...host,
		createAnchor() { throw new Error('Unexpected anchor') },
		insertBefore(node, ref) {
			inserts.push(node)
			host.insertBefore(node, ref)
		}
	})
	const inner = R.createFragment()
	const outer = R.createFragment()
	const a = R.c('a', null, 'A')
	const b = R.c('b', null, 'B')
	const end = R.c('i')
	R.appendNodes(inner, [a, b])
	R.appendNode(outer, inner)
	const first = R.c('div', null, outer)
	const second = R.c('p', null, end)
	assert.equal(R.isFragment(inner), true)
	assert.equal(R.isFragment(a), false)
	assert.deepEqual(R.expandFragment(outer), [outer])
	assert.equal(R.getParent(a), inner)
	assert.equal(R.getParent(inner), outer)
	assert.equal(R.getParent(outer), first)
	R.insertBefore(outer, end)
	assert.deepEqual(inserts, [outer])
	assert.equal(R.serialize(first), '<div></div>')
	assert.equal(R.serialize(second), '<p><a>A</a><b>B</b><i></i></p>')
	assert.equal(R.getParent(a), inner)
	assert.equal(R.getParent(outer), second)
	R.removeNode(outer)
	assert.equal(R.serialize(second), '<p><i></i></p>')
	assert.equal(R.serialize(outer), '<a>A</a><b>B</b>')
})

test('clearing a group releases only its direct children and preserves live nested groups', async function () {
	const R = createHTMLRenderer()
	const value = signal('first')
	const nested = R.c(R.f, null, R.c('i', null, value))
	const sibling = R.c('span')
	const direct = R.c('b')
	const group = R.c(R.f, null, direct, nested)
	const parent = R.c('div', null, group, sibling)
	assert.equal(R.clearFragment(parent), false)
	assert.equal(R.clearFragment(group), true)
	assert.equal(R.getParent(group), parent)
	assert.equal(R.getParent(direct), null)
	assert.equal(R.getParent(nested), null)
	assert.equal(R.getParent(sibling), parent)
	assert.equal(R.serialize(parent), `<div>${fragmentHTML('')}<span></span></div>`)
	value.set('second')
	await nextTick()
	R.appendNode(group, nested)
	assert.equal(R.serialize(parent), `<div>${fragmentHTML('', fragmentHTML('', '<i>second</i>'))}<span></span></div>`)
	R.insertBefore(direct, nested)
	assert.equal(R.clearFragment(nested), true)
	assert.equal(R.serialize(parent), `<div>${fragmentHTML('', '<b></b>' + fragmentHTML(''))}<span></span></div>`)
})

test('grouped hosts may omit bulk clear and parent lookup', function () {
	const host = createHTMLRenderer().nodeOps
	const R = createRenderer({ ...host, clearChildren: undefined, getParent: undefined })
	const group = R.c(R.f, null, 'text')
	const parent = R.c('div', null, group)
	assert.equal(R.clearFragment(group), false)
	assert.equal(R.serialize(parent), `<div>${fragmentHTML('', 'text')}</div>`)
	R.removeNode(group)
	assert.equal(R.serialize(parent), '<div></div>')
})

test('For moves multi-node rows as groups and clears only its own list', async function () {
	const host = createHTMLRenderer().nodeOps
	const cleared = []
	const moves = []
	const R = createRenderer({
		...host,
		insertBefore(node, ref) {
			moves.push(node)
			host.insertBefore(node, ref)
		},
		clearChildren(...args) {
			cleared.push(args)
			return host.clearChildren(...args)
		}
	})
	const entries = signal([{ id: 1 }, { id: 2 }, { id: 3 }])
	const disposed = []
	const view = createComponent(For, { entries, track: 'id', name: null }, ({ item }) => {
		onDispose(() => disposed.push(item.id))
		const row = R.createFragment()
		R.appendNode(row, R.c('b', null, item.id), R.c('i'))
		return row
	})
	const list = render(view, R)
	const parent = R.c('div', null, R.c('u'), list, R.c('s'))
	await nextTick()
	const [one, two, three] = entries.peek()
	entries.set([three, two, one])
	await nextTick()
	assert.equal(R.serialize(parent), '<div><u></u><b>3</b><i></i><b>2</b><i></i><b>1</b><i></i><s></s></div>')
	assert.ok(moves.length > 0 && moves.every(R.isFragment))
	assert.deepEqual(disposed, [])
	entries.set([])
	await nextTick()
	assert.deepEqual(cleared, [[list]])
	assert.equal(R.serialize(parent), '<div><u></u><s></s></div>')
	dispose(view)
	assert.deepEqual(disposed.sort(), [1, 2, 3])
})
