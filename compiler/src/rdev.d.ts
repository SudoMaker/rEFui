import type { CompilerOptions, SourceMap } from './index.js'

/** Post-process rDEV's SWC output for JSX and TSX modules. Defaults to ops. */
export function refui(options?: CompilerOptions): {
	name: 'refui-compiler'
	enforce: 'post'
	match(file: { kind: string, formatHint: string, ext: string }): boolean
	transform(file: {
		text(): Promise<string>
		sourcePath: string
		sourceMap?: SourceMap
	}): Promise<{ code: string, map: SourceMap | null } | undefined>
}
