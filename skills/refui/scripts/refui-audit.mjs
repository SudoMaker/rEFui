#!/usr/bin/env node
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2] ?? '.')

const IGNORE_DIRS = new Set([
	'.git',
	'node_modules',
	'dist',
	'build',
	'out',
	'.next',
	'.turbo',
	'.cache',
	'.wrangler',
	'coverage',
])

const CODE_EXTS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts'])
const CONFIG_HINTS = [
	'.swcrc', 'tsconfig.json', 'bunfig.toml', '.babelrc', '.babelrc.json', '.babelrc.cjs',
	...['vite.config', 'rspack.config', 'methanol.config', 'rapp'].flatMap(
		base => Array.from(CODE_EXTS, ext => base + ext)
	)
]

function walk(dir, outFiles) {
	let entries
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true })
	} catch (error) {
		console.warn(`[refui-audit] Skipped directory ${dir}. ${error.message}`)
		return
	}

	for (const entry of entries) {
		if (entry.isDirectory()) {
			if (IGNORE_DIRS.has(entry.name)) continue
			walk(path.join(dir, entry.name), outFiles)
			continue
		}
		if (!entry.isFile()) continue
		const ext = path.extname(entry.name)
		if (!CODE_EXTS.has(ext)) continue
		outFiles.push(path.join(dir, entry.name))
	}
}

// These are static hints. Never execute a project's build configuration.
function recordJsxMode(modes, options) {
	if (options?.jsxImportSource === 'refui' || options?.jsx === 'automatic' ||
		(options?.runtime === 'automatic' && options.importSource === 'refui')) modes.add('automatic')
	if (options?.jsxFactory === 'R.c' || options?.jsxFragment === 'R.f' || options?.jsxFragmentFactory === 'R.f' ||
		options?.pragma === 'R.c' || options?.pragmaFrag === 'R.f') modes.add('classic')
}

/**
 * Load the target project's SWC installation without making the skill own a
 * compiler dependency. The current working directory is a useful second root
 * when one package audits a sibling source tree in the same workspace.
 */
async function loadProjectSwc() {
	for (const base of new Set([root, process.cwd()])) {
		try {
			const requireFromProject = createRequire(path.join(base, 'package.json'))
			const entry = requireFromProject.resolve('@swc/core')
			return await import(pathToFileURL(entry).href)
		} catch {}
	}
	return null
}

/** Visit every SWC syntax node exactly once. */
function visitSyntax(node, visitor) {
	if (!node || typeof node !== 'object') return
	if (visitor(node) === false) return
	for (const value of Object.values(node)) {
		if (Array.isArray(value)) {
			for (const child of value) visitSyntax(child, visitor)
		} else if (value && typeof value === 'object') visitSyntax(value, visitor)
	}
}

/** Use SWC's resolved identifier contexts rather than guessing lexical scope. */
function bindingKey(node) {
	return node?.type === 'Identifier' && Number.isInteger(node.ctxt)
		? `${node.ctxt}:${node.value}` : null
}

function collectRefuiBindings(syntax) {
	const named = new Map(), namespaces = new Set()
	for (const statement of syntax.body ?? []) {
		const source = statement.source?.value
		if (statement.type !== 'ImportDeclaration' ||
			!['refui', 'refui/components', 'refui/signal'].includes(source) || statement.typeOnly) continue
		for (const specifier of statement.specifiers ?? []) {
			if (specifier.type === 'ImportNamespaceSpecifier') namespaces.add(bindingKey(specifier.local))
			else if (specifier.type === 'ImportSpecifier' && !specifier.isTypeOnly) {
				named.set(bindingKey(specifier.local), specifier.imported?.value ?? specifier.local.value)
			}
		}
	}
	return { named, namespaces }
}

function refuiAPI(node, bindings) {
	if (node?.type === 'Identifier') return bindings.named.get(bindingKey(node))
	if ((node?.type === 'MemberExpression' || node?.type === 'JSXMemberExpression') &&
		bindings.namespaces.has(bindingKey(node.object)) && node.property?.type === 'Identifier') {
		return node.property.value
	}
}

function isDirectJSX(branch) {
	const value = branch?.type === 'JSXExpressionContainer' ? branch.expression : branch
	return value?.type === 'JSXElement' || value?.type === 'JSXFragment'
}

/** Convert SWC's one-based UTF-8 byte position into a one-based source line. */
function sourceLine(text, position) {
	return Buffer.from(text).subarray(0, Math.max(0, position - 1))
		.toString('utf8').split('\n').length
}

/** Review JSX at the point where its arguments are evaluated. Nested JSX
 * gets its own visit, including JSX returned from a For item method. */
export function auditJSX(syntax, text, filePath) {
	const bindings = collectRefuiBindings(syntax)
	const imports = new Set(), modes = new Set(), snapshots = new Set(), missingTrack = []
	const configuration = CONFIG_HINTS.includes(path.basename(filePath))
	visitSyntax(syntax, node => {
		if (node.type === 'ImportDeclaration' && !node.typeOnly &&
			(!node.specifiers.length || node.specifiers.some(s => !s.isTypeOnly))) {
			const source = node.source.value
			imports.add(source)
			if (source === 'refui/jsx-runtime' || source === 'refui/jsx-dev-runtime') modes.add('automatic')
		}
		if (configuration && node.type === 'ObjectExpression') {
			const options = Object.create(null)
			for (const prop of node.properties) {
				if (prop.type === 'KeyValueProperty' && prop.value.type === 'StringLiteral' &&
					(prop.key.type === 'Identifier' || prop.key.type === 'StringLiteral')) {
					options[prop.key.value] = prop.value.value
				}
			}
			recordJsxMode(modes, options)
		}
		if (node.type === 'JSXOpeningElement' && refuiAPI(node.name, bindings) === 'For') {
			// A spread may supply track or override reactive. Runtime keys and
			// dynamic flags require inspecting the actual data.
			const attrs = node.attributes
			if (attrs.some(a => a.type === 'SpreadElement' || a.name?.value === 'track')) return
			const flag = attrs.find(a => a.name?.value === 'reactive')
			const value = flag?.value?.expression
			if (flag && (flag.value == null || (value?.type === 'BooleanLiteral' && value.value))) {
				missingTrack.push(sourceLine(text, node.span.start))
			}
		}
		if (node.type !== 'JSXExpressionContainer') return
		visitSyntax(node.expression, expr => {
			switch (expr.type) {
				case 'JSXElement': case 'JSXFragment':
				case 'FunctionExpression': case 'ArrowFunctionExpression': case 'ClassExpression':
				case 'MethodProperty': case 'GetterProperty': case 'SetterProperty':
				case 'AssignmentExpression': case 'UpdateExpression':
					return false
				case 'MemberExpression':
					if (expr.property.type === 'Identifier' && expr.property.value === 'value') {
						snapshots.add(sourceLine(text, expr.property.span.start))
					}
			}
		})
	})
	return { imports, modes, snapshots, missingTrack }
}

/**
 * Audit one parsed module for eager If branches and ignored extra children.
 * rEFui receives the first two children as true/false branch values; JSX has
 * already constructed a direct element before If can inspect its condition.
 */
export function auditIfBranches(syntax, text, filePath) {
	const warnings = []
	const bindings = collectRefuiBindings(syntax)
	let boundaries = 0
	visitSyntax(syntax, (node) => {
		if (node.type !== 'JSXElement' || refuiAPI(node.opening?.name, bindings) !== 'If') return
		boundaries++
		const children = node.children.filter((child) =>
			!(child.type === 'JSXText' && !child.value.trim()) &&
			!(child.type === 'JSXExpressionContainer' &&
				child.expression?.type === 'JSXEmptyExpression')
		)
		const elseAttribute = node.opening.attributes.find((attribute) =>
			attribute.type === 'JSXAttribute' && attribute.name?.value === 'else'
		)
		const reasons = []
		if (children.length > 2) reasons.push(`has ${children.length} children; only true/false are consumed`)
		if (elseAttribute && children.length > 1) {
			reasons.push('declares both an else prop and a second child')
		}
		for (const [index, child] of children.slice(0, 2).entries()) {
			if (isDirectJSX(child)) reasons.push(`${index ? 'false' : 'true'} branch JSX is evaluated before If; confirm enclosing-owner lifetime is intentional`)
		}
		if (elseAttribute && isDirectJSX(elseAttribute.value)) {
			reasons.push('else JSX is evaluated before If; confirm enclosing-owner lifetime is intentional')
		}
		if (reasons.length) {
			warnings.push({
				filePath,
				line: sourceLine(text, node.span.start),
				reason: reasons.join('; '),
			})
		}
	})
	return { boundaries, warnings }
}

/**
 * Bounded syntax audit, not whole-program dataflow or a proof of divergence.
 * Only locally constructed signals and inline callbacks are recognized. SWC
 * binding contexts distinguish shadowed identifiers; aliases/helpers remain
 * manual-review cases. Nested functions are not assumed to execute now, and
 * reads after an await do not belong to synchronous dependency discovery.
 */
export function auditSignalFeedback(syntax, text, filePath) {
	const bindings = collectRefuiBindings(syntax)
	const signals = new Map(), warnings = []
	let scopes = 0
	visitSyntax(syntax, (node) => {
		if (node.type === 'VariableDeclarator' && bindingKey(node.id) &&
			node.init?.type === 'CallExpression' &&
			['signal', 'computed', '$'].includes(refuiAPI(node.init.callee, bindings))) {
			signals.set(bindingKey(node.id), node.id.value)
		}
	})
	const signalKey = (node) => signals.has(bindingKey(node)) ? bindingKey(node) : null
	visitSyntax(syntax, (node) => {
		if (node.type !== 'CallExpression') return
		const api = refuiAPI(node.callee, bindings)
		let callback, tracked = true, sources = []
		if (['watch', 'useEffect', 'computed', '$'].includes(api)) callback = node.arguments[0]?.expression
		else if (api === 'signal') callback = node.arguments[1]?.expression
		else if (api === 'connect') {
			callback = node.arguments[1]?.expression
			tracked = false
			const source = node.arguments[0]?.expression
			sources = source?.type === 'ArrayExpression' ? source.elements.map((item) => item?.expression) : [source]
		} else if (node.callee.type === 'MemberExpression' && node.callee.property?.value === 'connect' && signalKey(node.callee.object)) {
			callback = node.arguments[0]?.expression
			tracked = false
			sources = [node.callee.object]
		}
		if (!['ArrowFunctionExpression', 'FunctionExpression'].includes(callback?.type)) return
		scopes++
		const reads = new Set(sources.map(signalKey).filter(Boolean)), writes = new Set()
		if (api === 'signal' && signalKey(node.arguments[0]?.expression)) reads.add(signalKey(node.arguments[0].expression))
		let suspended = false
		function scan(body, trackReads) {
			visitSyntax(body, (part) => {
				if (['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration', 'ClassExpression', 'ClassDeclaration', 'MethodProperty', 'GetterProperty', 'SetterProperty'].includes(part.type)) return false
				const reading = trackReads && !suspended
				if (part.type === 'AwaitExpression') {
					// Its operand runs before suspension; later reads are conservatively
					// untracked even if the await is conditional. Writes can still notify
					// dependencies discovered before suspension.
					scan(part.argument, trackReads)
					suspended = true
					return false
				}
				if (part.type === 'AssignmentExpression' || part.type === 'UpdateExpression') {
					const target = part.left ?? part.argument
					const key = target?.type === 'MemberExpression' && target.property?.value === 'value' && signalKey(target.object)
					if (key) {
						writes.add(key)
						if (reading && part.operator !== '=') reads.add(key)
						if (part.right) scan(part.right, trackReads)
						return false
					}
				}
				if (part.type === 'MemberExpression' && part.property?.value === 'value' && reading && signalKey(part.object)) reads.add(signalKey(part.object))
				if (part.type !== 'CallExpression') return
				const called = refuiAPI(part.callee, bindings)
				if (called === 'untrack') {
					const fn = part.arguments[0]?.expression
					if (['ArrowFunctionExpression', 'FunctionExpression'].includes(fn?.type)) {
						const parentSuspended = suspended
						scan(fn.body, false)
						suspended = parentSuspended
					}
					return false
				}
				if (part.callee.type === 'MemberExpression') {
					const key = signalKey(part.callee.object), method = part.callee.property?.value
					if (key && reading && ['get', 'touch', 'hasValue'].includes(method)) reads.add(key)
					if (key && ['set', 'trigger'].includes(method)) writes.add(key)
				}
				if (reading && ['read', 'readAll', 'touch'].includes(called)) {
					for (const argument of part.arguments) if (signalKey(argument.expression)) reads.add(signalKey(argument.expression))
				}
				if (called === 'write' && signalKey(part.arguments[0]?.expression)) writes.add(signalKey(part.arguments[0].expression))
			})
		}
		scan(callback.body, tracked)
		for (const key of writes) {
			if (reads.has(key)) warnings.push({ filePath, line: sourceLine(text, node.span.start), signal: signals.get(key),
				reason: `${api ?? 'connect'} scope subscribes to and writes signal "${signals.get(key)}"; it may schedule itself repeatedly. Confirm the update is intentional and terminates.` })
		}
	})
	return { scopes, warnings }
}

async function main() {
	if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
		console.error(`[refui-audit] Expected a project directory at ${root}`)
		process.exit(1)
	}

	console.log(`[refui-audit] Root: ${root}`)
	const modes = new Set(), imports = new Set()
	for (const name of CONFIG_HINTS) {
		const file = path.join(root, name)
		if (!fs.existsSync(file)) continue
		console.log(`[refui-audit] Config hint: ${name}`)
		if (name !== '.swcrc' && name !== 'tsconfig.json') continue
		try {
			const config = JSON.parse(fs.readFileSync(file, 'utf8'))
			if (name === 'tsconfig.json') recordJsxMode(modes, config.compilerOptions)
			else for (const rule of [config].flat()) recordJsxMode(modes, rule.jsc?.transform?.react)
		} catch {
			console.log(`[refui-audit] Check ${name} manually. Only strict JSON is inspected here.`)
		}
	}

	const swc = await loadProjectSwc()
	const ifWarnings = [], feedbackWarnings = [], snapshots = [], missingTrack = [], parseFailures = []
	let ifBoundaries = 0
	let reactiveScopes = 0
	const files = []
	if (swc) walk(root, files)
	for (const filePath of files) {
		try {
			const text = fs.readFileSync(filePath, 'utf8')
			const ext = path.extname(filePath)
			const typescript = ['.ts', '.tsx', '.mts', '.cts'].includes(ext)
			const syntax = await swc.parse(text, typescript
				? { syntax: 'typescript', tsx: ext === '.tsx', decorators: true }
				: { syntax: 'ecmascript', jsx: true, decorators: true })
			const jsx = auditJSX(syntax, text, filePath)
			for (const mode of jsx.modes) modes.add(mode)
			for (const source of jsx.imports) imports.add(source)
			for (const line of jsx.missingTrack) missingTrack.push({ filePath, line })
			if (jsx.snapshots.size) {
				const lines = text.split('\n')
				for (const line of jsx.snapshots) snapshots.push({ filePath, line, snippet: lines[line - 1].trim() })
			}
			const result = auditIfBranches(syntax, text, filePath)
			ifBoundaries += result.boundaries
			ifWarnings.push(...result.warnings)
			const feedback = auditSignalFeedback(syntax, text, filePath)
			reactiveScopes += feedback.scopes
			feedbackWarnings.push(...feedback.warnings)
		} catch (error) {
			parseFailures.push({ filePath, error: error?.message || String(error) })
		}
	}

	console.log(`[refui-audit] JSX mode guess: ${[...modes].join(' ') || 'unknown'}`)
	if (!swc) {
		console.log('[refui-audit] Source checks unavailable. Could not load @swc/core from the project or working directory.')
		return
	}

	const adapters = ['refui-compiler', 'refui-compiler/vite', 'refui-compiler/rspack', 'refui-compiler/rdev']
	console.log(`[refui-audit] Compiler imports: ${adapters.filter(name => imports.has(name)).join(', ') || 'none'}`)
	const hosts = [
		(imports.has('refui/dom') || imports.has('refui/browser')) && 'DOM',
		imports.has('refui/html') && 'HTML',
		imports.has('refui/reflow') && 'Reflow',
		[...imports].some(name => name === 'refurbish' || name.startsWith('refurbish/')) && 'refurbish(HMR)',
	]
	console.log(`[refui-audit] Renderer hints: ${hosts.filter(Boolean).join(', ') || 'none'}`)

	console.log(`[refui-audit] If ownership: ${ifBoundaries} boundaries parsed, ${ifWarnings.length} advisory warnings.`)
	for (const warning of ifWarnings) console.log(`- ${path.relative(root, warning.filePath)}:${warning.line} ${warning.reason}`)
	console.log(`[refui-audit] Signal feedback: ${reactiveScopes} recognizable scopes, ${feedbackWarnings.length} advisory warnings.`)
	for (const warning of feedbackWarnings) console.log(`- ${path.relative(root, warning.filePath)}:${warning.line} ${warning.reason}`)
	for (const { filePath, line } of missingTrack) {
		console.log(`- ${path.relative(root, filePath)}:${line} Reactive For requires track. Choose a unique, stable record key.`)
	}
	console.log(`[refui-audit] Possible JSX snapshots from .value reads: ${snapshots.length}`)
	for (const hit of snapshots.slice(0, 30)) console.log(`- ${path.relative(root, hit.filePath)}:${hit.line} ${hit.snippet}`)
	if (snapshots.length > 30) console.log(`- ... (${snapshots.length - 30} more)`)
	if (parseFailures.length) {
		console.log(`[refui-audit] Syntax coverage incomplete: ${parseFailures.length} files could not be read or parsed.`)
		for (const failure of parseFailures.slice(0, 10)) {
			console.log(`- ${path.relative(root, failure.filePath)} ${failure.error.trim().split('\n')[0]}`)
		}
	}
	console.log('[refui-audit] Findings are advisory. Review intentional snapshots, eager children and convergent updates in context.')
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) {
	main().catch((error) => {
		console.error(`[refui-audit] ${error?.stack || error}`)
		process.exitCode = 1
	})
}
