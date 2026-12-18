/* Copyright Yukino Song, SudoMaker Ltd. Licensed under the Apache License, Version 2.0. */

import { analyze, argument, body, call, declare, identifier, literal, member, parameter, statement, synthetic, walk } from './syntax.js'
import { prepare } from './elements.js'
import { containers, delegatable, isAttribute, templateHTML } from './template.js'

const array = values => ({ type: 'ArrayExpression', span: synthetic, elements: values.map(argument) })

export function transform(program, options) {
	const { mode, renderer, delegateEvents, inlineComponents } = options
	const analysis = analyze(program, renderer)
	if (!analysis.kinds.size) return false
	const { uid } = analysis
	const imports = new Map()
	const templates = new Map()
	const declarations = []
	const renders = []

	function helper(name, source) {
		if (!imports.has(source)) imports.set(source, new Map())
		const names = imports.get(source)
		if (!names.has(name)) names.set(name, uid(name))
		return names.get(name)
	}
	const { elements, read, targets } = prepare(analysis, options, helper)

	function lower(node, el) {
		const { automatic, span } = el
		if (!automatic) {
			// Do not move a suspension point into a generated synchronous closure.
			let suspends = false
			walk(node, n => {
				if (n.type === 'AwaitExpression' || n.type === 'YieldExpression') suspends = true
			})
			if (suspends) return
		}
		const target = targets.get(node)
		const merge = !automatic && !target && inlineComponents && mode === 'template'
		let tree = read(node, merge)
		const host = automatic ? uid('renderer') : node.callee.object
		const stmts = []
		const params = [host]
		const values = []
		const op = (name, ...args) => call(member(host, name), ...args)
		function local(name, init) {
			const id = uid(name)
			stmts.push(declare(id, init, span))
			return id
		}
		function capture(expr) {
			if (!automatic) return expr
			const id = uid('value')
			params.push(id)
			values.push(expr)
			return id
		}

		const markup = mode === 'template' && templateHTML(tree)
		let root
		if (markup) {
			if (!templates.has(markup)) {
				const id = uid('clone')
				declarations.push(declare(id, call(helper('createTemplate', 'refui/dom'), literal(markup)), span))
				templates.set(markup, id)
			}
			const clone = call(templates.get(markup), host)
			root = local('root', target
				? { type: 'BinaryExpression', span, operator: '||', left: target, right: clone }
				: clone)
			// A remount must receive a fresh tree.
			if (target) stmts.push(statement({
				type: 'AssignmentExpression', span, operator: '=', left: target, right: literal(null)
			}))
		} else if (merge) tree = read(node)

		function emit(el, clone) {
			if (el.component) {
				if (el.component.type === 'Identifier') {
					stmts.push(statement({ type: 'UnaryExpression', span: el.span, operator: 'void', argument: el.component }))
				} else {
					const [tag, props] = el.component.arguments
					stmts.push(statement(op('c', tag.expression, props?.expression ?? literal(null), clone)))
				}
				return clone
			}
			const props = []
			const events = []
			// Use the same event dispatch for HTML nodes that fall back to ops.
			const delegate = mode === 'template' && delegateEvents && containers.has(el.tag)
			for (const [name, expr] of el.props) {
				if (clone && isAttribute(name) && expr.type === 'StringLiteral') continue
				if (delegate && name.startsWith('on:') && delegatable.has(name.slice(3))) {
					events.push([name.slice(3), local('handler', capture(expr))])
				} else {
					const value = clone || delegate ? local('value', capture(expr)) : expr
					props.push({ type: 'KeyValueProperty', key: literal(name), value })
				}
			}
			// Evaluate props before children and apply them after normalization.
			const single = clone && props.length === 1 && el.children.length !== 1
			let data
			if (!single && props.length) {
				const obj = { type: 'ObjectExpression', span: el.span, properties: props }
				data = local('props', clone || delegate ? obj : capture(obj))
			}
			const children = []
			if (clone) {
				let cursor
				for (let i = 0; i <= el.lastBinding; i++) {
					const child = el.elements[i]
					cursor = local('child', cursor ? member(cursor, 'nextSibling') : member(clone, 'firstChild'))
					if (child.needsBinding) emit(child, cursor)
				}
			} else {
				for (const child of el.elements) children.push(emit(child))
				if (el.text) children.push(local('text', op('createTextNode', literal(el.text))))
			}
			let current = clone
			if (clone && el.children.length === 1) {
				const args = [host, clone, capture(el.children[0])]
				if (data) args.push(data)
				stmts.push(statement(call(helper('bindTemplateChild', 'refui/dom'), ...args)))
			} else {
				const dynamic = el.children.length && local('nodes',
					op('normalizeElementChildren', array(el.children.map(capture))))
				if (!clone) current = local('node', op('createNode', literal(el.tag)))
				if (single) {
					const { key, value } = props[0]
					stmts.push(statement(call(helper('bindTemplateProp', 'refui/dom'), host, current, key, value)))
				} else if (data) stmts.push(statement(op('setProps', current, data)))
				if (dynamic) stmts.push({
					type: 'IfStatement', span: el.span, test: member(dynamic, 'length'),
					consequent: statement(op('appendNodes', current, dynamic)), alternate: null
				})
				else if (!clone && children.length) stmts.push(statement(op('appendNodes', current, array(children))))
			}
			for (const [type, handler] of events) {
				stmts.push(statement(call(helper('delegateTemplateEvent', 'refui/dom'), host, current, literal(type), handler)))
			}
			return current
		}

		const result = emit(tree, root)
		stmts.push({ type: 'ReturnStatement', span, argument: result })
		if (!automatic) return stmts
		const render = uid('render')
		renders.push({
			type: 'FunctionDeclaration', span, identifier: render, declare: false, ctxt: 0,
			params: params.map(parameter), body: body(stmts, span), decorators: [], async: false, generator: false
		})
		return { ...call(helper('block', 'refui/jsx-runtime'), render, ...values), span }
	}

	let changed = false
	const liveJSX = new Set()
	walk(program, (node, inList) => {
		if (node.type === 'ImportDeclaration') return false
		if (node.type === 'Identifier') {
			const entry = analysis.binding(node)
			if (entry?.source === 'refui/jsx-runtime') liveJSX.add(entry.id)
			return
		}
		// Returning the generated statements directly avoids an extra IIFE in
		// ordinary render functions. Calls in expression position need one.
		const arrow = node.type === 'ArrowFunctionExpression'
		const returning = inList && node.type === 'ReturnStatement'
		const expr = arrow ? node.body : returning ? node.argument : node
		const el = elements.get(expr)
		if (!el || (el.automatic && expr !== node)) return
		const result = lower(expr, el)
		if (!result) return
		changed = true
		if (el.automatic || returning) return result
		if (arrow) {
			node.body = body(result, expr.span)
			return
		}
		return call({
			type: 'ArrowFunctionExpression', span: expr.span, ctxt: 0, params: [],
			body: body(result, expr.span), async: false, generator: false
		})
	})

	if (!changed) return false
	const header = []
	for (const [source, names] of imports) {
		const specifiers = Array.from(names, ([name, local]) => ({
			type: 'ImportSpecifier', span: synthetic, local, imported: identifier(name), isTypeOnly: false
		}))
		if (source === 'refui/jsx-runtime') {
			// A post-transform can be the final step before rDEV executes the
			// module. Keep any jsx/jsxs still needed for fallback calls.
			const existing = program.body.find(node => node.type === 'ImportDeclaration' &&
				node.source.value === source && node.specifiers.some(s => s.type === 'ImportSpecifier'))
			if (existing) {
				existing.specifiers = existing.specifiers.filter(s => {
					const name = (s.imported ?? s.local).value
					return s.type !== 'ImportSpecifier' || liveJSX.has(s.local) || (name !== 'jsx' && name !== 'jsxs')
				})
				existing.specifiers.push(...specifiers)
				continue
			}
		}
		header.unshift({
			type: 'ImportDeclaration', span: synthetic, specifiers, source: literal(source),
			typeOnly: false, with: null, phase: 'evaluation'
		})
	}
	// Keep helper imports ahead of user imports as in the original transform.
	// Directives must stay first, and clone factories follow the imports.
	let index = 0
	while (program.body[index]?.type === 'ExpressionStatement' &&
		program.body[index].expression.type === 'StringLiteral') index++
	program.body.splice(index, 0, ...header)
	while (program.body[index]?.type === 'ImportDeclaration') index++
	program.body.splice(index, 0, ...declarations)
	program.body.push(...renders)
	return true
}
