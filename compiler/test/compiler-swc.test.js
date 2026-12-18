import assert from 'node:assert/strict'
import { SourceMap } from 'node:module'
import test from 'node:test'
import { parseSync, transformSync } from '@swc/core'
import { compile } from 'refui-compiler'
import { refui } from 'refui-compiler/rdev'

test('the rDEV post-transform composes real SWC TSX maps and leaves the module format to the host', async () => {
	const filename = 'example.tsx'
	const source = `export function App(props: { value: string }) {
  return <b>
    {props.value}
  </b>
}`
	const output = transformSync(source, {
		filename, configFile: false, swcrc: false, sourceMaps: true,
		jsc: {
			target: 'esnext',
			parser: { syntax: 'typescript', tsx: true },
			transform: { react: { runtime: 'automatic', importSource: 'refui' } }
		}
	})
	const hook = refui()
	const file = {
		ext: '.tsx', formatHint: 'module', kind: 'source', sourcePath: filename,
		sourceMap: JSON.parse(output.map), text: async () => output.code
	}
	assert.equal(hook.enforce, 'post')
	assert.ok(hook.match(file))
	assert.ok(hook.match({ ...file, ext: '.jsx' }))
	for (const patch of [{ kind: 'asset' }, { formatHint: 'commonjs' }, { ext: '.ts' }, { ext: '.js' }]) {
		assert.equal(hook.match({ ...file, ...patch }), false)
	}
	const result = await hook.transform(file)
	assert.equal(result.format, undefined)
	assert.match(result.code, /createNode\("b"\)/)
	assert.doesNotMatch(result.code, /\bjsx as /)
	assert.deepEqual(result.map.sourcesContent, [source])
	const lines = result.code.split('\n')
	const line = lines.findIndex(text => text.includes('props.value'))
	const entry = new SourceMap(result.map).findEntry(line, lines[line].indexOf('props.value'))
	assert.equal(entry.originalSource, filename)
	assert.equal(entry.originalLine, 2)
	assert.equal(entry.originalColumn, 5)
	const template = await refui({ mode: 'template' }).transform(file)
	assert.match(template.code, /createTemplate/)
	assert.match(template.code, /<b> <\/b>/)
	assert.equal(await refui({ mode: 'preserve' }).transform(file), undefined)
	assert.equal(await hook.transform({ ...file, text: async () => result.code }), undefined)
})

test('preserve and unrelated modules retain the exact source and input map', () => {
	const code = '// leading comment\nexport const x = "🦊";\n'
	const map = { version: 3, sources: ['x.ts'], names: [], mappings: ';AAAA' }
	for (const mode of ['preserve', 'template', 'ops']) {
		assert.deepEqual(compile(code, { mode, inputSourceMap: JSON.stringify(map) }), { code, map })
	}
	const unparsed = 'export const X = () => <p>unchanged</p>'
	assert.equal(compile(unparsed).code, unparsed)
	for (const renderer of ['R.c', 'default', ' R', 'R=fn', 'R/* name */', 'R; log()', 42]) {
		assert.throws(() => compile(code, { renderer }), /renderer identifier/)
	}
})

test('SWC syntax contexts distinguish aliases, shadowed calls, and mixed automatic runtime uses', () => {
	const source = `"use client";
		import { jsx as h, jsxs as many } from 'refui/jsx-runtime'
		import { init } from 'side-effects'
		const _render = 1, _renderer = 2, _block = 3
		export function other(h) { return h("b", {}) }
		export const View = C => many("div", {
			children: [h(C, {}), h("b", {children: _renderer})]
		})
	`
	const { code } = compile(source, { mode: 'ops', filename: 'input.tsx' })
	const output = parseSync(code)
	assert.equal(output.body[0].expression.value, 'use client')
	const imports = output.body.filter(n => n.type === 'ImportDeclaration')
	assert.ok(imports.some(n => n.source.value === 'side-effects'))
	const runtime = imports.filter(n => n.source.value === 'refui/jsx-runtime')
	assert.equal(runtime.length, 1)
	assert.deepEqual(runtime[0].specifiers.map(s => s.imported.value), ['jsx', 'block'])
	assert.match(code, /return h\("b", \{\}\)/)
	assert.match(code, /h\(C, \{\}\)/)
	assert.match(code, /function _render2\(_renderer2,/)
	assert.ok(code.includes('block as _block2'))
	assert.ok(code.includes('.createNode("b")'))
})

test('classic lowering requires an immutable resolved host, including across nested scopes', () => {
	for (const source of [
		'export const View = () => R.c("p")',
		'export const View = R => { R = replacement; return R.c("p") }',
		'export const View = R => { ({ R } = options); return R.c("p") }',
		'export const View = R => R.c?.("p")',
		'export const View = R => R?.c("p")',
		'import { R } from "refui/reflow"; export const View = () => R.c("p")'
	]) assert.equal(compile(source, { mode: 'ops', renderer: 'R' }).code, source)
	const mixed = `import { R } from 'refui'
		export const eager = R => R.c("b", null, "here")
		export const lazy = () => R.c("b", null, "later")`
	const { code } = compile(mixed, { mode: 'ops', renderer: 'R' })
	assert.ok(code.includes('R.createNode("b")'))
	assert.ok(code.includes('R.c("b", null, "later")'))
	const method = 'export class View { render(R) { return R.c("b", null, this.name) } }'
	assert.ok(compile(method, { mode: 'ops', renderer: 'R' }).code.includes('R.createNode("b")'))
})

test('generated identifiers avoid captures and classic return expressions keep their scope', () => {
	const source = `export const App = (R, _node, _text, _props) => {
		const _nodes = 'span'
		if (_props) return R.c('i', null, _text)
		return R.c('b', null, _node, _nodes)
	}`
	const { code } = compile(source, { mode: 'ops', renderer: 'R' })
	const js = transformSync(code, {
		swcrc: false, configFile: false, jsc: { target: 'esnext' }, module: { type: 'commonjs' }
	}).code
	const exports = {}
	Function('exports', js)(exports)
	const host = {
		createNode(tag) { return { tag } },
		normalizeElementChildren(values) { return values },
		appendNodes(node, children) { node.children = children }
	}
	assert.deepEqual(exports.App(host, 1, 2, true), { tag: 'i', children: [2] })
	assert.deepEqual(exports.App(host, 1, 2, false), { tag: 'b', children: [1, 'span'] })
})
