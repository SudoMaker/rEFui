import type { FilterPattern, Plugin } from 'vite'
import type { CompilerOptions } from './index.js'

/** Optimize JSX and TSX modules after Vite's JSX transform during builds. */
export function refui(options?: CompilerOptions & {
	include?: FilterPattern
	exclude?: FilterPattern
}): Plugin
