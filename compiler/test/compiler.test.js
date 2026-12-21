import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { parseSync } from '@swc/core'
import { transformSync as esbuild } from 'esbuild'
import { JSDOM } from 'jsdom'
import { compile as optimize } from 'refui-compiler'
import { createComponent, dispose, render } from 'refui/components'
import { isProduction } from 'refui/constants'
import { createDOMRenderer } from 'refui/dom'
import { createHTMLRenderer } from 'refui/html'
import { wrap } from 'refui/jsx-runtime'
import { R as reflow } from 'refui/reflow'
import { nextTick, signal } from 'refui/signal'
import { fragmentHTML } from '../../test/expected-html.js'

function compile(source, mode, automatic = false, options = {}) {
	const lowered = esbuild(source, {
		loader: 'tsx',
		jsx: automatic ? 'automatic' : 'transform',
		jsxImportSource: 'refui',
		jsxFactory: 'R.c',
		jsxFragment: 'R.f'
	}).code
	const { code } = optimize(lowered, { mode, renderer: 'R', ...options })
	const module = {}
	const js = esbuild(code, { format: 'cjs' }).code
	Function('module', 'require', js)(module, createRequire(import.meta.url))
	return { code, ...module.exports }
}

test('preserve keeps the existing calls and ops lowers classic TSX to renderer operations', function() {
	const source = 'export const App = (R, n: number) => <div id="test"><b>count</b><i>{n}</i></div>'
	const original = compile(source, 'preserve')
	const flat = compile(source, 'ops')
	assert.ok(original.code.includes('R.c('))
	assert.ok(!flat.code.includes('R.c('))
	assert.ok(flat.code.includes('R.createNode('))
	assert.ok(!flat.code.includes('createTemplate'))
	const R = createHTMLRenderer()
	assert.equal(R.serialize(flat.App(R, 12)), R.serialize(original.App(R, 12)))
	assert.throws(() => compile(source, 'unknown'), /compiler mode/)
})

test('class selector lowering requires a local matcher with exclusively class-bound results', function() {
	function transform(source, mode = 'ops', classSelectors = true) {
		return optimize(source, { mode, renderer: 'R', classSelectors }).code
	}
	const source = `
		import { onCondition as byKey } from 'refui'
		const match = byKey(selected)
		function Row(item) {
			const active = match(item.id)
			return R => R.c('div', { 'class:active': active }, R.c('i', { 'class:other': match(item.other) }))
		}
	`
	for (const mode of ['ops', 'template']) {
		assert.match(transform(source, mode), /createClassSelector as/)
		assert.doesNotMatch(transform(source, mode, false), /createClassSelector/)
	}
	assert.ok(transform(source, 'template').includes('(selected, true)'))
	assert.ok(transform(source, 'ops').includes('(selected)'))
	assert.doesNotMatch(transform(source, 'preserve'), /createClassSelector/)
	assert.throws(() => transform(source, 'ops', 1), /classSelectors/)
	const automatic = `
		import { onCondition } from 'refui/signal'
		import { jsx as h } from 'refui/jsx-runtime'
		const match = onCondition(selected)
		const item = h('a', { 'class:active': match(key) })
	`
	assert.match(transform(automatic), /createClassSelector as/)
	for (const code of [
		source + 'match(1).value = true',
		source + 'export { match }',
		source.replace('const match', 'export const match'),
		source.replace('const active', 'let active'),
		source.replace('return R =>', 'log(active.value); return R =>'),
		source.replace('byKey(selected)', 'byKey(selected, invert)'),
		source.replace('class:other', 'title'),
		source.replace("'class:active': active", "...props, 'class:active': active"),
		source.replace("R.c('div'", 'R.c(Component'),
		source.replace("from 'refui'", "from 'other'"),
		automatic.replace('const item', 'consume(match); const item')
	]) assert.doesNotMatch(transform(code), /createClassSelector/)
})

test('ops preserves prop and child evaluation order, primitive merging and fragment parenting', function() {
	const source = `export const App = (R, record, fragment) =>
		<section id={record('parent')}><span title={record('child')}>{record('text')}</span>
		<div>{['a', null, 'b']}{fragment}{false}</div></section>`
	for (const mode of ['preserve', 'ops']) {
		const { App } = compile(source, mode)
		const R = createHTMLRenderer()
		const fragment = R.c(R.f, null, '!')
		const order = []
		const root = App(R, key => { order.push(key); return key }, fragment)
		assert.deepEqual(order, ['parent', 'child', 'text'])
		assert.equal(R.serialize(root), `<section id="parent"><span title="child">text</span><div>ab${fragmentHTML('', '!')}false</div></section>`)
		R.removeNode(fragment)
		assert.equal(R.serialize(root), '<section id="parent"><span title="child">text</span><div>abfalse</div></section>')
	}
})

test('compiled element normalization consumes only its own array of children', function() {
	const source = 'export const App = (R, child) => <section><span>{child}</span></section>'
	const { App } = compile(source, 'ops')
	const R = createHTMLRenderer()
	const nested = Object.freeze(['left', null, Object.freeze(['right'])])
	assert.equal(R.serialize(App(R, nested)), '<section><span>leftright</span></section>')
	assert.equal(nested.length, 3)
	assert.equal(R.serialize(App(R, '')), '<section><span></span></section>')
	assert.equal(R.serialize(App(R, 0)), '<section><span>0</span></section>')
	const fragment = R.c(R.f, null, 'moved')
	const parent = App(R, fragment)
	assert.equal(R.serialize(parent), `<section><span>${fragmentHTML('', 'moved')}</span></section>`)
	R.removeNode(fragment)
	assert.equal(R.serialize(parent), '<section><span></span></section>')
})

test('automatic JSX captures values once and retains lazy creation, updates and cleanup', async function() {
	const { App, code } = compile(`export const App = ({ read, value }) =>
		<section><span>{read()}</span><b>{value}</b></section>`, 'ops', true)
	assert.ok(code.includes('block as'))
	let reads = 0
	const value = signal('one')
	const view = createComponent(App, { read: () => ++reads, value })
	const R = createHTMLRenderer()
	const node = render(view, R)
	assert.equal(reads, 1)
	assert.equal(R.serialize(node), '<section><span>1</span><b>one</b></section>')
	value.value = 'two'
	await nextTick()
	assert.equal(R.serialize(node), '<section><span>1</span><b>two</b></section>')
	dispose(view)
	value.value = 'three'
	await nextTick()
	assert.equal(R.serialize(node), '<section><span>1</span><b>two</b></section>')
	try {
		wrap(R)
		const direct = App({ read: () => ++reads, value: 'wrapped' })
		assert.equal(R.serialize(direct), '<section><span>2</span><b>wrapped</b></section>')
	} finally {
		wrap(reflow)
	}
})

test('template clones only trusted static structure and binds each instance separately', function() {
	const source = `export const App = (R, value, handler) =>
		<tr class="a &amp; b"><td>1 &lt; 2</td><td><a on:click={handler}>{value}</a></td></tr>`
	const { App, code } = compile(source, 'template')
	assert.ok(code.includes('createTemplate'))
	const doc = new JSDOM().window.document
	const R = createDOMRenderer({ doc, propAliases: { class: 'attr:class' } })
	let calls = 0
	const one = App(R, '<b>input</b>', () => calls++)
	const two = App(R, 'second', () => calls += 2)
	assert.notEqual(one, two)
	assert.equal(one.ownerDocument, doc)
	assert.equal(one.className, 'a & b')
	assert.equal(one.firstChild.textContent, '1 < 2')
	assert.equal(one.querySelector('a').innerHTML, '&lt;b&gt;input&lt;/b&gt;')
	two.querySelector('a').click()
	assert.equal(calls, 2)
	const other = new JSDOM().window.document
	const node = App(createDOMRenderer({ doc: other, propAliases: { class: 'attr:class' } }), 'other', () => {})
	assert.equal(node.ownerDocument, other)
})

test('single template props use the renderer setter after child evaluation and honor overrides', async function() {
	const doc = new JSDOM().window.document
	const calls = []
	const R = createDOMRenderer({ doc, onDirective(prefix, key) {
		if (prefix === 'class') return (node, value) => calls.push([key, node.textContent, value])
	} })
	const source = `export const App = (R, read) =>
		<div class:active={read('value')}><span>{read('child')}</span></div>`
	const { App, code } = compile(source, 'template')
	assert.match(code, /bindTemplateProp/)
	function read(key) { calls.push(key); return key }
	App(R, read)
	assert.deepEqual(calls.splice(0), ['value', 'child', ['active', 'child', 'value']])
	const setProps = R.setProps
	R.setProps = function(node, props) {
		calls.push(props)
		setProps(node, props)
	}
	App(R, read)
	assert.deepEqual(calls, ['value', 'child', { 'class:active': 'value' }, ['active', 'child', 'value']])

	const { View } = compile('export const View = ({ value }) => <div id={value}><i /></div>', 'template', true)
	const value = signal('before')
	const view = createComponent(View, { value })
	const node = render(view, R)
	assert.equal(node.id, 'before')
	value.value = 'after'
	await nextTick()
	assert.equal(node.id, 'after')
	dispose(view)
	assert.equal(value.connected, false)
})

test('template text slots reuse cloned nodes and preserve non-text children', async function() {
	const { App, code } = compile('export const App = (R, child) => <div><span>{child}</span></div>', 'template')
	assert.ok(code.includes('bindTemplateChild'))
	const doc = new JSDOM().window.document
	const R = createDOMRenderer({ doc })
	const slot = child => App(R, child).firstChild
	for (const child of [null, undefined, '']) assert.equal(slot(child).childNodes.length, 0)
	for (const child of [0, false, 42n, '<br>']) {
		const span = slot(child)
		assert.equal(span.childNodes.length, 1)
		assert.equal(span.firstChild.data, String(child))
	}
	const element = doc.createElement('i')
	assert.equal(slot(element).firstChild, element)
	assert.equal(slot(() => Object.freeze(['a', null, 'b'])).innerHTML, 'ab')
	const fragment = R.c(R.f, null, 'moved')
	const parent = slot(fragment)
	assert.equal(parent.textContent, 'moved')
	R.removeNode(fragment)
	assert.equal(parent.textContent, '')

	const auto = compile('export const View = ({ value }) => <p>{value}</p>', 'template', true)
	const value = signal(null)
	const view = createComponent(auto.View, { value })
	const node = render(view, R)
	const text = node.firstChild
	assert.equal(text.data, '')
	value.value = '<b>'
	await nextTick()
	assert.equal(node.firstChild, text)
	assert.equal(node.innerHTML, '&lt;b&gt;')
	dispose(view)
	assert.equal(value.connected, false)
})

test('template delegation uses the nearest enabled handler and the original event', function() {
	const source = `export const App = (R, record) =>
		<section on:click={() => record('outer')}>
			<button id={record('id')} on:click={record('click')} data-value={record('data')}>
				<span>{record('label')}</span>
			</button>
		</section>`
	const { App } = compile(source, 'template', false, { delegateEvents: true })
	const calls = []
	function record(key) {
		calls.push(key)
		if (key === 'click') return function(event) {
			calls.push([this, event.target, event.currentTarget])
			event.preventDefault()
		}
		return key
	}
	for (const doc of [new JSDOM().window.document, new JSDOM().window.document]) {
		const R = createDOMRenderer({ doc })
		const node = App(R, record)
		const button = node.firstChild
		const span = button.firstChild
		assert.deepEqual(calls.splice(0), ['id', 'click', 'data', 'label'])
		assert.equal(button.dataset.value, 'data')
		span.click()
		assert.equal(calls.length, 0)
		doc.body.appendChild(node)
		const click = new doc.defaultView.MouseEvent('click', { bubbles: true, cancelable: true })
		assert.equal(span.dispatchEvent(click), false)
		assert.deepEqual(calls.splice(0), [[button, span, doc]])
		assert.equal(click.currentTarget, null)
		button.disabled = true
		span.click()
		assert.deepEqual(calls.splice(0), ['outer'])
		span.addEventListener('click', event => event.stopPropagation())
		span.click()
		assert.equal(calls.length, 0)
	}
})

test('automatic templates share a document delegate and keep reactive listeners native', async function() {
	const { View } = compile(`export const View = ({ click, key, other }) =>
		<div on:click={click} on:keydown={key}><span on:click={other}>test</span></div>`,
		'template', true, { delegateEvents: true })
	const doc = new JSDOM().window.document
	const R = createDOMRenderer({ doc })
	const calls = []
	const other = signal(() => calls.push('first'))
	const view = createComponent(View, { click: () => calls.push('click'), key: () => calls.push('key'), other })
	const node = render(view, R)
	node.firstChild.click()
	other.value = () => calls.push('second')
	await nextTick()
	node.firstChild.click()
	doc.body.appendChild(node)
	const sibling = createComponent(View, { click: () => calls.push('sibling') })
	const second = render(sibling, createDOMRenderer({ doc }))
	doc.body.appendChild(second)
	second.click()
	node.click()
	node.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { bubbles: true }))
	assert.deepEqual(calls, ['first', 'second', 'sibling', 'click', 'key'])
	dispose(sibling)
	dispose(view)
	assert.equal(other.connected, false)
})

test('cloned event targets share document listeners without marking nodes or coupling to fragments', function () {
	const { App } = compile(`export const App = (R, log) =>
		<section on:click={() => log('outer')}>
			<button on:click={() => log('inner')} on:keydown={event => log(event.key)}>
				<span>label</span>
			</button>
		</section>`, 'template', false, { delegateEvents: true })
	for (const doc of [new JSDOM().window.document, new JSDOM().window.document]) {
		const R = createDOMRenderer({ doc })
		const calls = []
		const first = App(R, value => calls.push('a:' + value))
		const next = App(R, value => calls.push('b:' + value))
		const button = first.firstChild
		const label = button.firstChild
		const expected = Reflect.ownKeys(doc.createElement('section'))
		const fragment = R.createFragment()
		R.appendNode(fragment, first, next)
		const parent = R.c('div', null, fragment)
		doc.body.appendChild(parent)
		label.click()
		button.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
		R.insertBefore(next, first)
		next.firstChild.click()
		button.disabled = true
		label.click()
		R.removeNode(fragment)
		label.click()
		R.appendNode(parent, fragment)
		label.click()
		assert.equal(R.clearFragment(fragment), true)
		doc.body.appendChild(first)
		button.disabled = false
		label.click()
		assert.deepEqual(calls, ['a:inner', 'a:Enter', 'b:inner', 'a:outer', 'a:outer', 'a:inner'])
		for (const node of [first, next, button, label]) assert.deepEqual(Reflect.ownKeys(node), expected)
	}
})

test('an inline delegate follows its element outside the cloned tree', function () {
	const { App } = compile(`export const App = (R, log) =>
		<section on:click={() => log('outer')}>
			<button on:click={() => log('inner')}><span>label</span></button>
		</section>`, 'template', false, { delegateEvents: true })
	const doc = new JSDOM().window.document
	const calls = []
	const root = App(createDOMRenderer({ doc }), value => calls.push(value))
	const button = root.firstChild
	const copy = button.cloneNode(true)
	doc.body.append(root, button, copy)
	button.firstChild.click()
	copy.firstChild.click()
	root.click()
	assert.deepEqual(calls, ['inner', 'outer'])
})

test('a dynamic outer listener does not hide the statically bound child', function () {
	const { App } = compile(`export const App = (R, outer, inner) =>
		<section on:click={outer}><button on:click={() => inner()}>test</button></section>`,
		'template', false, { delegateEvents: true })
	const doc = new JSDOM().window.document
	const calls = []
	const root = App(createDOMRenderer({ doc }), () => calls.push('outer'), () => calls.push('inner'))
	doc.body.appendChild(root)
	root.firstChild.click()
	root.click()
	assert.deepEqual(calls, ['inner', 'outer'])
})

test('template delegation includes ordinary HTML even when props require renderer ops', function() {
	const source = 'export const App = (R, handler) => <button type="button" on:click={handler}>Run</button>'
	const { App, code } = compile(source, 'template', false, { delegateEvents: true })
	assert.ok(code.includes('delegateTemplateEvent'))
	const doc = new JSDOM().window.document
	const R = createDOMRenderer({ doc })
	const calls = []
	const button = App(R, event => calls.push(event.currentTarget))
	doc.body.appendChild(button)
	button.click()
	assert.deepEqual(calls, [doc])
})

test('delegation is opt-in and restricted to plain bubbling events in template mode', function() {
	const source = 'export const App = (R, cb) => <a on:click={cb}>press</a>'
	for (const mode of ['preserve', 'ops', 'template']) {
		const { code } = compile(source, mode, false, { delegateEvents: mode !== 'template' })
		assert.ok(!code.includes('delegateTemplateEvent'))
	}
	const { code } = compile(`export const App = (R, cb) => [
		<div on:scroll={cb} on:custom={cb}/>, <input on:click={cb}/>, <a on-once:click={cb}/>
	]`,
		'template', false, { delegateEvents: true })
	assert.ok(code.includes('createTemplate'))
	assert.ok(!code.includes('delegateTemplateEvent'))
	assert.throws(() => compile(source, 'template', false, { delegateEvents: 'true' }), /delegateEvents/)
})

test('template falls back when an attribute name would change the parsed tree', function() {
	const { code } = compile(`export const App = R => R.c('div', { 'data-note onclick': 'example' })`, 'template')
	assert.ok(!code.includes('createTemplate'))
})

test('classic return statements share a single template and leave imported Reflow lazy', function() {
	const { code } = compile(`export function Row(R, label) {
		return <tr><td class="name">{label}</td><td>static</td></tr>
	}`, 'template')
	const declarations = parseSync(code).body.filter(node => node.type === 'VariableDeclaration')
	assert.equal(declarations.flatMap(node => node.declarations).length, 1)
	const lazy = compile(`import { R } from 'refui'
		export const App = () => <div>still lazy</div>`, 'ops')
	assert.equal(typeof lazy.App(), 'function')
})

test('automatic template preserves mixed children, static siblings and reactive bindings', async function() {
	const { App, code } = compile(`export const App = ({ value }) =>
		<section><span>first</span><b data-name="text" aria-label={value}>hello {value}!</b><i>last</i></section>`, 'template', true)
	assert.ok(code.includes('createTemplate'))
	const doc = new JSDOM().window.document
	const R = createDOMRenderer({ doc })
	const value = signal('one')
	const view = createComponent(App, { value })
	const node = render(view, R)
	assert.equal(node.outerHTML, '<section><span>first</span><b data-name="text" aria-label="one">hello one!</b><i>last</i></section>')
	value.value = 'two'
	await nextTick()
	assert.equal(node.querySelector('b').textContent, 'hello two!')
	assert.equal(node.querySelector('b').getAttribute('aria-label'), 'two')
	dispose(view)
	value.value = 'three'
	await nextTick()
	assert.equal(node.querySelector('b').textContent, 'hello two!')
})

test('unsafe template shapes and renderer metadata stay on compatible paths', function() {
	const { code } = compile(`export const Table = R => <table><tr><td>cell</td></tr></table>`, 'template')
	assert.ok(!code.includes('createTemplate'))
	const { code: metadata } = compile(`export const App = (R, ref, props, C) =>
		<C><input $ref={ref}/><div {...props}/><select defer:value="1"/><a m:link="url"/></C>`, 'ops')
	assert.ok(!metadata.includes('createNode'))
	const { code: unrelated } = compile('export const App = other => other.c("p", null, "test")', 'template')
	assert.ok(!unrelated.includes('createTemplate'))
	const { code: asyncCode } = compile('export const App = async (R, data) => <p>{await data}</p>', 'ops')
	assert.ok(asyncCode.includes('R.c('))
})

test('local For methods capture the renderer once and keep independent setup and cleanup', async function () {
	const source = `
		import { For as List, onDispose } from 'refui'
		function Entry({ item, index }) {
			const label = item.label
			item.log('setup', item.id)
			onDispose(() => item.log('dispose', item.id))
			return function renderEntry(R) {
				return R.c('li', null, R.c('b', null, index), R.c('i', null, label))
			}
		}
		export function App({ entries }) {
			return R => R.c('ol', null, List({ entries, track: 'id', indexed: true }, Entry))
		}
	`
	for (const mode of ['ops', 'template']) {
		const { code, App } = compile(source, mode, false, { inlineComponents: true })
		assert.match(code, /Entry\.bind\(null, R\)/)
		assert.doesNotMatch(code, /function renderEntry/)
		const R = mode === 'ops' ? createHTMLRenderer() : createDOMRenderer({ doc: new JSDOM().window.document })
		const log = []
		const entries = signal([1, 2].map(id => ({
			id, label: signal('item' + id), log: (...args) => log.push(args)
		})))
		const [a, b] = entries.peek()
		const view = createComponent(App, { entries })
		const root = render(view, R)
		const html = () => R.serialize ? R.serialize(root) : root.outerHTML
		function expectedList(rows) {
			if (mode === 'ops') return `<ol>${fragmentHTML('For', rows)}</ol>`
			return isProduction ? `<ol>${rows}</ol>` : `<ol><!--<For>-->${rows}<!--</For>--></ol>`
		}
		// For assigns positions after the initial item methods have run.
		await nextTick()
		assert.equal(html(), expectedList('<li><b>0</b><i>item1</i></li><li><b>1</b><i>item2</i></li>'))
		entries.set([b, a])
		b.label.set('updated')
		await nextTick()
		assert.equal(html(), expectedList('<li><b>0</b><i>updated</i></li><li><b>1</b><i>item1</i></li>'))
		assert.deepEqual(log, [['setup', 1], ['setup', 2]])
		entries.set([a])
		await nextTick()
		assert.deepEqual(log.at(-1), ['dispose', 2])
		dispose(view)
		assert.deepEqual(log, [['setup', 1], ['setup', 2], ['dispose', 2], ['dispose', 1]])
	}
})

test('a shared template keeps child instances, setup order, remounts and disposal independent', async function () {
	const source = `
		import { getCurrentSelf, onDispose } from 'refui'
		function Icon() {
			return R => R.c('i', { class: 'icon' }, 'icon')
		}
		function Label({ value, name, log }) {
			const self = getCurrentSelf()
			log('setup', name, self)
			onDispose(() => log('dispose', name, self))
			return R => R.c('b', { 'data-name': name }, value)
		}
		export function App({ a, b, log }) {
			return R => R.c('section', null,
				R.c(Icon, null),
				R.c(Label, { value: a, name: log('prop', 'a'), log }),
				R.c(Label, { value: b, name: log('prop', 'b'), log }))
		}
	`
	const { App, code } = compile(source, 'template', false, { inlineComponents: true })
	assert.ok(code.includes('<section><i class=\\"icon\\">icon</i><b> </b><b> </b></section>'))
	assert.doesNotMatch(code, /R\.c\(Icon/)
	const doc = new JSDOM().window.document
	const R = createDOMRenderer({ doc })
	const a = signal('one'), b = signal('two')
	const calls = []
	const owners = []
	function log(action, name, self) {
		calls.push([action, name])
		if (action === 'setup') owners.push(self)
		return name
	}
	const view = createComponent(App, { a, b, log })
	assert.equal(calls.length, 0)
	const root = render(view, R)
	assert.deepEqual(calls, [['prop', 'a'], ['setup', 'a'], ['prop', 'b'], ['setup', 'b']])
	assert.equal(root.outerHTML, '<section><i class="icon">icon</i><b data-name="a">one</b><b data-name="b">two</b></section>')
	assert.notEqual(owners[0], owners[1])
	assert.notEqual(owners[0], view)
	const again = render(owners[0], R)
	assert.notEqual(again, root.children[1])
	assert.equal(again.outerHTML, root.children[1].outerHTML)
	dispose(owners[0])
	a.set('ignored')
	b.set('updated')
	await nextTick()
	assert.equal(again.textContent, 'one')
	assert.equal(root.textContent, 'icononeupdated')
	dispose(view)
	assert.deepEqual(calls.slice(4), [['dispose', 'a'], ['dispose', 'b']])
})

test('row fusion requires a private method with a concrete renderer at the list call', function () {
	const prefix = `
		import { For } from 'refui'
		const Row = ({item}) => R => R.c('li', null, item)
	`
	const direct = `export const App = R => R.c('ol', null, For({ entries: [] }, Row))`
	const lower = (source, mode = 'ops') => compile(source, mode, false, { inlineComponents: true }).code
	assert.match(lower(prefix + direct), /Row\.bind\(null, R\)/)
	assert.match(lower(prefix + 'export const App = R => <For entries={[]}>{Row}</For>'), /Row\.bind\(null, R\)/)
	assert.doesNotMatch(compile(prefix + direct, 'template').code, /Row\.bind/)
	assert.doesNotMatch(lower(prefix + direct, 'preserve'), /Row\.bind/)
	assert.throws(() => compile(prefix + direct, 'ops', false, { inlineComponents: 1 }), /inlineComponents/)
	for (const source of [
		prefix + direct + '; export { Row }',
		prefix + 'export const list = () => For({ entries: [] }, Row)',
		prefix + 'export const App = (R, For) => R.c("div", null, For({ entries: [] }, Row))',
		prefix + 'export const App = R => R.c(For, { entries: [], $ref() {} }, Row)',
		prefix + 'export const App = (R, Child) => R.c(Child, null, For({ entries: [] }, Row))',
		prefix + 'import { R } from "refui/reflow"; export const App = () => R.c("ul", null, For({ entries: [] }, Row))',
		'import { For } from "refui"; function Row() { return function(R) { return R.c("li", null, arguments.length) } };' + direct,
		'import { For } from "refui"; function Row({item}) { if (!item) return null; return R => R.c("li") };' + direct,
		'import { For } from "refui"; function Row({item}) { const n = R.name; return R => R.c("li", null, n) };' + direct
	]) assert.doesNotMatch(lower(source), /Row\.bind/)
})

test('merged templates fall back on unsafe HTML, escaped components, children and refs', function () {
	const leaf = 'const Child = ({name}) => R => R.c("div", null, name);'
	const lower = source => compile(leaf + source, 'template', false, { inlineComponents: true })
	const source = 'export const App = R => R.c("section", null, R.c(Child, { name: "text" }))'
	for (const program of [
		source + '; export { Child }',
		'export const App = (R, ref) => <section><Child $ref={ref} name="text" /></section>',
		'export const App = (R, props) => <section><Child {...props} /></section>',
		'export const App = R => <section><Child>content</Child></section>'
	]) assert.ok(!lower(program).code.includes('<section><div>'))
	const { code, App } = lower('export const App = R => <p><Child name="text" /></p>')
	assert.ok(!code.includes('<p><div>'))
	const R = createDOMRenderer({ doc: new JSDOM().window.document })
	assert.equal(App(R).outerHTML, '<p><div>text</div></p>')
})

test('a child skipped by classic lowering still binds its own content and events', async function () {
	const { App } = compile(`
		const Child = ({ log }) => R => R.c('button', {
			'on:click': async () => log(await Promise.resolve('clicked'))
		}, 'ready')
		export const App = (R, log) => R.c('section', null, R.c(Child, { log }))
	`, 'template', false, { inlineComponents: true })
	const R = createDOMRenderer({ doc: new JSDOM().window.document })
	const calls = []
	const node = App(R, value => calls.push(value))
	assert.equal(node.outerHTML, '<section><button>ready</button></section>')
	node.firstChild.click()
	await Promise.resolve()
	assert.deepEqual(calls, ['clicked'])
})

test('eliding a static child preserves lexical initialization and earlier sibling effects', function () {
	const { App } = compile(`
		export function App(R, log) {
			const node = <div><b>{log()}</b><Icon /></div>
			const Icon = () => R => <i>!</i>
			return node
		}
	`, 'template', false, { inlineComponents: true })
	const R = createDOMRenderer({ doc: new JSDOM().window.document })
	let calls = 0
	assert.throws(() => App(R, () => ++calls), ReferenceError)
	assert.equal(calls, 1)
})

test('template rows with callbacks keep their render scope while folding static children', async function () {
	const { App, code } = compile(`
		import { For } from 'refui'
		function Icon() { return R => <i>!</i> }
		function Entry({ item }) {
			return R => <button on:click={() => item.log(item.id)}><Icon /></button>
		}
		export const App = ({ entries }) => R => <div>{For({ entries, track: 'id' }, Entry)}</div>
	`, 'template', false, { inlineComponents: true, delegateEvents: true })
	assert.doesNotMatch(code, /Entry\.bind/)
	assert.ok(code.includes('<button><i>!</i></button>'))
	const doc = new JSDOM().window.document
	const R = createDOMRenderer({ doc })
	const calls = []
	const entries = signal([1, 2].map(id => ({ id, log: value => calls.push(value) })))
	const view = createComponent(App, { entries })
	const root = render(view, R)
	doc.body.appendChild(root)
	await nextTick()
	root.firstElementChild.firstChild.click()
	entries.set(entries.peek().slice().reverse())
	await nextTick()
	root.firstElementChild.firstChild.click()
	assert.deepEqual(calls, [1, 2])
	dispose(view)
})

test('class-only row setup stays local to rendering without capturing matches in click handlers', async function (t) {
	const doc = new JSDOM().window.document
	const prev = globalThis.document
	globalThis.document = doc
	t.after(() => {
		if (prev === undefined) delete globalThis.document
		else globalThis.document = prev
	})
	const { defaults } = await import('refui/browser')
	const { code, App } = compile(`
		import { For, onCondition } from 'refui'
		export function App({ entries, selection }) {
			const match = onCondition(selection)
			function Row({ item }) {
				const active = match(item.key)
				return function renderRow(R) {
					return <button class:active={active} on:click={() => selection.set(item.id)}>{item.label}</button>
				}
			}
			return R => <div>{For({ entries, track: 'id' }, Row)}</div>
		}
	`, 'template', false, { classSelectors: true, inlineComponents: true, delegateEvents: true })
	const app = parseSync(code).body.find(n => n.declaration?.identifier?.value === 'App').declaration
	const row = app.body.stmts.find(n => n.identifier?.value === 'Row')
	assert.equal(row.body.stmts.length, 1)
	const renderRow = row.body.stmts[0].argument
	assert.equal(renderRow.identifier.value, 'renderRow')
	assert.equal(renderRow.body.stmts[0].declarations[0].id.value, 'active')
	const key = signal(2), selection = signal(1)
	const a = { id: 1, key: 1, label: signal('a') }
	const b = { id: 2, key, label: signal('b') }
	const entries = signal([a, b])
	const view = createComponent(App, { entries, selection })
	const root = render(view, createDOMRenderer({ ...defaults, doc }))
	doc.body.appendChild(root)
	await nextTick()
	const [first, second] = root.children
	assert.equal(first.className, 'active')
	entries.set([b, a])
	await nextTick()
	assert.equal(root.firstElementChild, second)
	second.click()
	await nextTick()
	assert.equal(selection.peek(), 2)
	assert.equal(first.className, '')
	assert.equal(second.className, 'active')
	key.value = 1
	first.click()
	await nextTick()
	assert.equal(second.className, 'active')
	entries.set([a])
	await nextTick()
	assert.equal(key.connected, false)
	assert.equal(b.label.connected, false)
	assert.equal(first.className, 'active')
	dispose(view)
	await nextTick()
	assert.equal(a.label.connected, false)
	assert.equal(selection.connected, false)
})

test('template class matches stay in setup across side effects and render name conflicts', function () {
	for (const [extra, name] of [['log(item)', 'renderRow'], ['', 'match']]) {
		const { code } = optimize(`
			import { For, onCondition } from 'refui'
			const match = onCondition(selection)
			function Row({ item }) {
				const active = match(item.key)
				${extra}
				return function ${name}(R) {
					return R.c('button', { 'class:active': active, 'on:click': () => item.choose() })
				}
			}
			export const App = R => R.c('div', null, For({entries}, Row))
		`, { renderer: 'R', mode: 'template', classSelectors: true, inlineComponents: true })
		const row = parseSync(code).body.find(n => n.identifier?.value === 'Row')
		assert.equal(row.body.stmts[0].declarations[0].id.value, 'active')
	}
})
