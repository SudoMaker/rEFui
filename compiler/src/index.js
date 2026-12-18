/* Copyright Yukino Song, SudoMaker Ltd. Licensed under the Apache License, Version 2.0. */

import { Compiler } from '@swc/core'
import { transform } from './emit.js'

const parser = { syntax: 'ecmascript', target: 'esnext', decorators: true, importAttributes: true }

export function compile(source, {
	mode = 'preserve', renderer, delegateEvents = false, classSelectors = false, inlineComponents = false,
	filename = 'input.js', inputSourceMap, sourceMaps = !!inputSourceMap
} = {}) {
	if (!['preserve', 'ops', 'template'].includes(mode)) throw new Error('Unknown rEFui compiler mode: ' + mode)
	for (const [name, value] of Object.entries({ delegateEvents, classSelectors, inlineComponents })) {
		if (typeof value !== 'boolean') throw new TypeError('Expected a boolean for ' + name)
	}
	const swc = new Compiler()
	if (renderer !== undefined) {
		let id
		if (typeof renderer === 'string') {
			try {
				id = swc.parseSync('let ' + renderer, parser).body[0].declarations[0].id
			} catch {}
		}
		if (id?.type !== 'Identifier' || id.value !== renderer) throw new TypeError('Expected a renderer identifier')
	}

	const previous = sourceMaps && inputSourceMap ? inputSourceMap : null
	const program = mode === 'preserve' ? null : swc.parseSync(source, parser, filename)
	if (!program || !transform(program, { mode, renderer, delegateEvents, classSelectors, inlineComponents })) {
		// Preserve comments, formatting and the host's original source map.
		return { code: source, map: typeof previous === 'string' ? JSON.parse(previous) : previous }
	}
	// Always emit JavaScript, even for .tsx filenames. Otherwise SWC
	// can run TypeScript import elision a second time.
	const result = swc.transformSync(program, {
		filename, configFile: false, swcrc: false, sourceMaps,
		jsc: { target: 'esnext', parser: { syntax: 'ecmascript' } },
		inputSourceMap: previous && typeof previous !== 'string' ? JSON.stringify(previous) : previous ?? false
	})
	return { code: result.code, map: result.map ? JSON.parse(result.map) : null }
}
