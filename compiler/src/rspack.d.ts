import type { RspackPluginInstance, RuleSetCondition } from '@rspack/core'
import type { CompilerOptions } from './index.js'

/** Optimize JSX and TSX modules after the project's loaders in production. */
export function refui(options?: CompilerOptions & {
	include?: RuleSetCondition
	exclude?: RuleSetCondition
}): RspackPluginInstance
