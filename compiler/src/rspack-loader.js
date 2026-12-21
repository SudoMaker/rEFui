/* Copyright Yukino Song, SudoMaker Ltd. Licensed under the Apache License, Version 2.0. */

import { compile } from './index.js'

export default function refuiLoader(source, inputSourceMap, data) {
	const result = compile(source, {
		...this.getOptions(),
		filename: this.resourcePath,
		sourceMaps: this.sourceMap || !!inputSourceMap,
		inputSourceMap
	})
	this.callback(null, result.code, result.map, data)
}
