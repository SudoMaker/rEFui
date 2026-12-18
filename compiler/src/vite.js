/* Copyright Yukino Song, SudoMaker Ltd. Licensed under the Apache License, Version 2.0. */

import { createFilter } from 'vite'
import { compile } from './index.js'

export function refui({
	include = ['**/*.jsx', '**/*.tsx'], exclude = '**/node_modules/**', mode = 'ops', ...options
} = {}) {
	const filter = createFilter(include, exclude)
	return {
		name: 'refui-compiler',
		apply: 'build',
		enforce: 'post',
		transform(code, id, context) {
			if (mode === 'preserve' || !filter(id) || (mode === 'template' && context?.ssr)) return null
			// Vite chains each transform's map with the preceding stages.
			const result = compile(code, { ...options, mode, filename: id, sourceMaps: true })
			return result.code === code ? null : result
		}
	}
}
