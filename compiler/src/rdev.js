/* Copyright Yukino Song, SudoMaker Ltd. Licensed under the Apache License, Version 2.0. */

export function refui(options = {}) {
	return {
		name: 'refui-compiler',
		enforce: 'post',
		match(file) {
			return file.kind === 'source' && file.formatHint === 'module' &&
				(file.ext === '.jsx' || file.ext === '.tsx')
		},
		async transform(file) {
			if (options.mode === 'preserve') return
			// rDEV evaluates the recipe for discovery as well as in the live
			// provider. Load the native SWC peer only in the compiler worker.
			const { compile } = await import('./index.js')
			const source = await file.text()
			const result = compile(source, {
				mode: 'ops', ...options, filename: file.sourcePath, inputSourceMap: file.sourceMap
			})
			if (result.code !== source) return result
		}
	}
}
