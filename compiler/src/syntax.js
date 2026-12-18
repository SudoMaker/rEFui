/* Copyright Yukino Song, SudoMaker Ltd. Licensed under the Apache License, Version 2.0. */

// SWC uses untagged records for arguments and array items. Visit their
// expressions too. Only statement-list rewrites return multiple nodes.
export function walk(node, visit, inList = false) {
	if (!node || typeof node !== 'object') return node
	if (Array.isArray(node)) {
		for (let i = 0; i < node.length; i++) {
			const child = walk(node[i], visit, true)
			if (child === node[i]) continue
			if (Array.isArray(child)) {
				node.splice(i, 1, ...child)
				i += child.length - 1
			} else node[i] = child
		}
		return node
	}
	if (node.type) {
		const result = visit(node, inList)
		if (result === false) return node
		if (result !== undefined) return walk(result, visit)
	}
	for (const key in node) {
		if (key === 'span' || !node[key] || typeof node[key] !== 'object') continue
		const child = walk(node[key], visit)
		if (child !== node[key]) node[key] = child
	}
	return node
}

// A property name has no syntax context. SWC's resolver gives a shadowing
// declaration and every use of that declaration a distinct (name, ctxt) pair.
function key(id) {
	if (id?.type === 'Identifier' && Number.isInteger(id.ctxt)) return id.ctxt + ':' + id.value
}

export function isFunction(node) {
	return node?.type === 'FunctionDeclaration' || node?.type === 'ArrowFunctionExpression' ||
		node?.type === 'FunctionExpression'
}

export function analyze(program, renderer) {
	const identifiers = new Set()
	const bindings = new Map()
	const uses = new Map()
	const exported = new Set()
	const written = new Set()
	const calls = []
	const optional = new Set()
	const constants = new Map()

	function declare(id, info) {
		const name = key(id)
		if (name) bindings.set(name, { id, ...info })
	}

	walk(program, node => {
		if (node.type === 'Identifier') {
			identifiers.add(node.value)
			const name = key(node)
			if (name) {
				if (!uses.has(name)) uses.set(name, [])
				uses.get(name).push(node)
			}
		} else if (node.type === 'ImportDeclaration') {
			for (const spec of node.specifiers) {
				declare(spec.local, {
					source: node.source.value,
					imported: spec.type === 'ImportSpecifier' ? (spec.imported ?? spec.local).value : null
				})
			}
		} else if (node.type === 'ExportDeclaration') {
			exported.add(node.declaration)
		} else if (node.type === 'ExportDefaultDeclaration') {
			exported.add(node.decl)
		} else if (node.type === 'VariableDeclaration') {
			for (const decl of node.declarations) {
				if (decl.id.type !== 'Identifier') continue
				const local = !exported.has(node) && node.kind === 'const'
				declare(decl.id, { local, init: decl.init, lexical: true })
				if (local && decl.init) constants.set(decl.init, decl.id)
			}
		} else if (isFunction(node)) {
			if (node.identifier) declare(node.identifier, {
				local: !exported.has(node) && node.type === 'FunctionDeclaration', init: node
			})
			if (renderer && node.type === 'ArrowFunctionExpression') {
				for (const param of node.params) declare(param)
			}
		} else if (renderer && node.type === 'Parameter') {
			// Ordinary functions, class methods and object methods wrap a
			// parameter pattern. Arrow functions carry the pattern directly.
			declare(node.pat)
		} else if (node.type === 'CallExpression') {
			if (!optional.has(node)) calls.push(node)
		} else if (node.type === 'OptionalChainingExpression') {
			optional.add(node.base)
		} else if (renderer && (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression' ||
			node.type === 'ForInStatement' || node.type === 'ForOfStatement')) {
			walk(node.left ?? node.argument, target => {
				if (target.type === 'Identifier' && target.value === renderer) written.add(key(target))
				if (target.type === 'MemberExpression' || target.type === 'VariableDeclaration') return false
			})
		}
	})

	const binding = id => bindings.get(key(id))
	for (const [name, entry] of bindings) {
		entry.refs = uses.get(name).filter(ref => ref !== entry.id)
	}
	function imported(id, name, source) {
		const entry = binding(id)
		return entry?.imported === name && (entry.source === 'refui' || entry.source === source)
	}

	const kinds = new Map()
	for (const call of calls) {
		const callee = call.callee
		const entry = binding(callee)
		if (entry?.source === 'refui/jsx-runtime' && (entry.imported === 'jsx' || entry.imported === 'jsxs')) {
			kinds.set(call, entry.imported)
		} else if (renderer && callee.type === 'MemberExpression' && callee.property.type === 'Identifier' &&
			callee.property.value === 'c' && callee.object.value === renderer && binding(callee.object) &&
			!written.has(key(callee.object)) && !imported(callee.object, 'R', 'refui/reflow')) {
			kinds.set(call, 'classic')
		}
	}

	// Hoisted helpers and locals must not shadow expressions copied into a
	// generated block, including references to otherwise unbound globals.
	const counters = new Map()
	function uid(base) {
		let index = counters.get(base) ?? 0
		let value
		do {
			index++
			value = '_' + base + (index === 1 ? '' : index)
		} while (identifiers.has(value))
		counters.set(base, index)
		identifiers.add(value)
		return identifier(value)
	}
	return { calls, binding, constants, imported, kinds, uid }
}

// @swc/core exposes the resolved syntax tree and emitter, but no JS node
// factory. Keep the generated shapes here and retain spans on user expressions.
export const synthetic = { start: 0, end: 0 }
export const identifier = value => ({ type: 'Identifier', span: synthetic, ctxt: 0, value, optional: false })
export function literal(value) {
	if (value === null) return { type: 'NullLiteral', span: synthetic }
	if (typeof value === 'boolean') return { type: 'BooleanLiteral', span: synthetic, value }
	// Keep generated markup and property names in the same quoted form
	// regardless of the host's JSX emitter.
	return { type: 'StringLiteral', span: synthetic, value, raw: JSON.stringify(value) }
}
export const member = (object, name) => ({
	type: 'MemberExpression', span: synthetic, object, property: identifier(name)
})
export const argument = expression => ({ expression, spread: null })
export const call = (callee, ...args) => ({
	type: 'CallExpression', span: synthetic, ctxt: 0, callee, arguments: args.map(argument)
})
export const statement = expression => ({ type: 'ExpressionStatement', span: expression.span, expression })
export const declare = (id, init, span = synthetic) => ({
	type: 'VariableDeclaration', span, kind: 'const', ctxt: 0, declare: false,
	declarations: [{ type: 'VariableDeclarator', span, id, init, definite: false }]
})
export const body = (stmts, span) => ({ type: 'FunctionBody', span, stmts })
export const parameter = pat => ({ type: 'Parameter', span: pat.span, decorators: [], pat })
