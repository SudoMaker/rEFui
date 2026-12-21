/* Copyright Yukino Song, SudoMaker Ltd. Licensed under the Apache License, Version 2.0. */

import { fileURLToPath } from 'node:url'

export function refui({
	include = /\.[jt]sx$/, exclude = /[\\/]node_modules[\\/]/, mode = 'ops', ...options
} = {}) {
	return {
		apply(compiler) {
			// Rspack applies its production defaults when mode is omitted.
			if ((compiler.options.mode ?? 'production') !== 'production' || mode === 'preserve') return
			// Keep the project's JSX loader and apply the compiler to its output.
			compiler.options.module.rules.push({
				test: include,
				exclude,
				resourceQuery: /^$/,
				enforce: 'post',
				loader: fileURLToPath(new URL('./rspack-loader.js', import.meta.url)),
				options: { ...options, mode }
			})
		}
	}
}
