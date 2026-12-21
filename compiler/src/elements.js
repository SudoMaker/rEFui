/* Copyright Yukino Song, SudoMaker Ltd. Licensed under the Apache License, Version 2.0. */

import { argument, body, call, isFunction, literal, member, parameter, walk } from './syntax.js'
import { templateHTML } from './template.js'

function properties(node) {
	const props = new Map()
	if (!node || node.type === 'NullLiteral') return props
	if (node.type !== 'ObjectExpression') return
	for (const prop of node.properties) {
		const shorthand = prop.type === 'Identifier'
		if (!shorthand && prop.type !== 'KeyValueProperty') return
		const key = shorthand ? prop : prop.key
		if (key.type !== 'Identifier' && key.type !== 'StringLiteral') return
		const name = key.value
		if (props.has(name) || name === '__proto__' || name === '$ref') return
		// Moving an earlier children expression after later props can
		// change the order of side effects.
		if (name === 'children' && prop !== node.properties.at(-1)) return
		props.set(name, shorthand ? prop : prop.value)
	}
	return props
}

function element(node, kind) {
	if (node.arguments.some(a => a.spread)) return
	const [tag, input, ...args] = node.arguments.map(a => a.expression)
	if (tag?.type !== 'StringLiteral' || tag.value === '<>' || (kind !== 'classic' && args.length)) return
	const props = properties(input)
	if (!props) return
	let children = args
	for (const [name, value] of props) {
		if (name.startsWith('defer:') || name.startsWith('m:')) return
		if (name === 'children') {
			if (kind === 'classic') return
			if (kind === 'jsxs') {
				if (value.type !== 'ArrayExpression' || value.elements.some(a => !a || a.spread)) return
				children = value.elements.map(a => a.expression)
			} else children = [value]
			props.delete(name)
		}
	}
	return { tag: tag.value, props, children, span: node.span, automatic: kind !== 'classic' }
}

// A match signal is writable and shared by key. One escaping read rules out
// replacing its producer with a selector that only updates class bindings.
function specializeClasses(analysis, elements, helper, template) {
	const { calls, binding, constants, imported } = analysis
	const classValues = new Set()
	for (const el of elements.values()) {
		for (const [name, value] of el.props) {
			if (name.startsWith('class:') && name !== 'class:') classValues.add(value)
		}
	}
	function usedOnlyBy(init, allowed) {
		const refs = binding(constants.get(init))?.refs
		return refs?.length && refs.every(ref => allowed.has(ref))
	}
	const matchers = new Map()
	const classMatches = new Set()
	for (const node of calls) {
		if (node.arguments.length !== 1 || node.arguments[0].spread) continue
		if (classValues.has(node) || usedOnlyBy(node, classValues)) matchers.set(node.callee, node)
	}
	for (const node of calls) {
		if (node.arguments.length !== 1 || node.arguments[0].spread ||
			!imported(node.callee, 'onCondition', 'refui/signal') || !usedOnlyBy(node, matchers)) continue
		node.callee = helper('createClassSelector', 'refui/browser')
		if (template) node.arguments.push(argument(literal(true)))
		for (const ref of binding(constants.get(node)).refs) classMatches.add(matchers.get(ref))
	}
	return classMatches
}

// Only merge two-stage functions with one unconditional return. Preserve any
// receiver, recursive name, suspension point or independently scoped resource.
function componentBody(fn, { binding, kinds }, renderer) {
	if (!isFunction(fn) || fn.async || fn.generator || fn.params.length > 1) return
	if (fn.type === 'FunctionExpression' && binding(fn.identifier)?.refs.length) return
	const stmts = fn.body.stmts
	if (stmts && stmts.at(-1)?.type !== 'ReturnStatement') return
	const setup = stmts?.slice(0, -1) ?? []
	for (const s of setup) {
		if (s.type === 'ExpressionStatement' && s.expression.type !== 'StringLiteral') continue
		if (s.type !== 'VariableDeclaration' || !['const', 'let', 'var'].includes(s.kind)) return
	}
	const render = stmts ? stmts.at(-1).argument : fn.body
	if (!isFunction(render) || render.async || render.generator || render.params.length !== 1) return
	const host = render.params[0].pat ?? render.params[0]
	if (host.type !== 'Identifier' || host.value !== renderer || binding(render.identifier)?.refs.length) return
	const block = render.body.stmts
	if (block && (block.length !== 1 || block[0].type !== 'ReturnStatement')) return
	const result = block ? block[0].argument : render.body
	if (kinds.get(result) !== 'classic' || result.arguments[0]?.expression.type !== 'StringLiteral') return
	let unsafe = false
	walk(fn, node => {
		if (['ThisExpression', 'Super', 'MetaProperty', 'AwaitExpression', 'YieldExpression'].includes(node.type) ||
			(node.type === 'Identifier' && (node.value === 'arguments' || node.value === 'eval'))) unsafe = true
	})
	if (!unsafe) return { setup, host, result, render }
}

function appendParam(fn, id) {
	fn.params.push(fn.type === 'ArrowFunctionExpression' ? id : parameter(id))
}

function fuseRows(analysis, directChildren, renderer, template, classMatches) {
	const { calls, kinds, binding, imported } = analysis
	for (const node of calls) {
		const args = node.arguments
		if (args.some(a => a.spread)) continue
		let row
		if (args.length === 2 && imported(node.callee, 'For', 'refui/components')) {
			// An escaped list may be mounted with another renderer.
			if (!directChildren.has(node)) continue
			row = args[1]
		} else if (args.length === 3 && kinds.get(node) === 'classic' &&
			imported(args[0].expression, 'For', 'refui/components')) {
			const props = properties(args[1].expression)
			if (!props || props.has('children')) continue
			row = args[2]
		} else continue

		const entry = binding(row.expression)
		if (entry && (!entry.local || entry.refs.length !== 1 || entry.refs[0] !== row.expression)) continue
		const fn = entry ? entry.init : row.expression
		const parts = componentBody(fn, analysis, renderer)
		if (!parts) continue
		// Callback-producing templates benefit from a separate render scope.
		// For invokes it immediately in the same owner. Put class-only setup
		// there so callbacks capturing row props don't retain its descriptors.
		const { setup, render, result } = parts
		let keepRender = false
		if (template) walk(result, n => { if (isFunction(n)) keepRender = true })
		if (keepRender && (!classMatches || !setup.length || !setup.every(stmt =>
			stmt.declarations?.every(decl => classMatches.has(decl.init))))) continue
		let conflict = false
		walk([...fn.params, ...setup], n => {
			if (n.type === 'Identifier' && (n.value === renderer ||
				(keepRender && n.value === render.identifier?.value))) conflict = true
		})
		if (conflict) continue
		const target = keepRender ? render : fn
		target.body = body([...setup, {
			type: 'ReturnStatement', span: result.span, argument: result
		}], target.body.span)
		if (keepRender) {
			fn.body.stmts.splice(0, setup.length)
			continue
		}
		fn.params.unshift(fn.type === 'ArrowFunctionExpression' ? parts.host : parameter(parts.host))
		const host = (directChildren.get(node) ?? node).callee.object
		row.expression = call(member(row.expression, 'bind'), literal(null), host)
	}
}

// Private leaf components can bind a subtree of their caller's clone.
// Reserve the second parameter only when every use is a plain component
// call, with no children, ref, spread or observable function identity.
function collectLeaves(analysis, directChildren, renderer, read, components, targets) {
	const { binding, kinds, uid } = analysis
	const sites = new Map()
	for (const [node, type] of kinds) {
		if (type !== 'classic' || node.arguments.length > 2 || node.arguments.some(a => a.spread)) continue
		const tag = node.arguments[0]?.expression
		if (tag?.type !== 'Identifier') continue
		const props = properties(node.arguments[1]?.expression)
		if (props && !props.has('children')) sites.set(tag, node)
	}
	for (const tag of sites.keys()) {
		const entry = binding(tag)
		if (!entry?.local || entry.refs[0] !== tag || !entry.refs.every(ref => sites.has(ref))) continue
		const children = entry.refs.map(ref => sites.get(ref)).filter(site => directChildren.has(site))
		if (!children.length) continue
		const fn = entry.init
		const parts = componentBody(fn, analysis, renderer)
		if (!parts || (fn.params[0]?.pat ?? fn.params[0])?.type === 'RestElement') continue
		const tree = read(parts.result)
		if (!tree || !templateHTML(tree)) continue
		const passive = !parts.setup.length && !fn.params.length && !tree.needsBinding
		if (!passive) {
			const target = uid('target')
			if (!fn.params.length) appendParam(fn, uid('props'))
			appendParam(fn, target)
			targets.set(parts.result, target)
		}
		for (const site of children) {
			if (!passive) components.set(site, { ...tree, component: site })
			else if (!site.arguments[1] || site.arguments[1].expression.type === 'NullLiteral') {
				// Preserve the TDZ check even for a static lexical component.
				components.set(site, entry.lexical ? { ...tree, component: site.arguments[0].expression } : tree)
			}
		}
	}
}

export function prepare(analysis, { renderer, classSelectors, inlineComponents, mode }, helper) {
	const elements = new Map()
	const directChildren = new Map()
	const template = mode === 'template'
	for (const [node, type] of analysis.kinds) {
		const el = element(node, type)
		if (!el) continue
		elements.set(node, el)
		if (!el.automatic && inlineComponents) {
			for (const child of el.children) directChildren.set(child, node)
		}
	}

	const components = new Map()
	const targets = new Map()
	function read(node, merge = false) {
		const el = elements.get(node)
		if (!el) return
		const tree = { ...el, elements: [], children: [] }
		if (el.children.length === 1 && el.children[0].type === 'StringLiteral') {
			tree.text = el.children[0].value
		} else if (el.children.length) {
			const nested = el.children.map(child => {
				if (merge && components.has(child)) return components.get(child)
				if (elements.get(child)?.automatic === el.automatic) return read(child, merge)
			})
			if (nested.every(Boolean)) tree.elements = nested
			else tree.children = el.children
		}
		return tree
	}

	const classMatches = classSelectors && specializeClasses(analysis, elements, helper, template)
	if (inlineComponents && renderer) {
		fuseRows(analysis, directChildren, renderer, template, classMatches)
		if (template) collectLeaves(analysis, directChildren, renderer, read, components, targets)
	}
	return { elements, read, targets }
}
