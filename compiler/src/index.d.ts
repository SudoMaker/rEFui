export interface CompilerOptions {
	/** Default is preserve. Template mode requires the browser preset. */
	mode?: 'preserve' | 'ops' | 'template'
	/** Opt in to classic calls on this concrete renderer, e.g. R.c(). */
	renderer?: string
	/** Dispatch to the nearest enabled template handler at the document. Defaults to false. */
	delegateEvents?: boolean
	/** Share class-only onCondition bindings in template or ops mode. Requires the browser preset. */
	classSelectors?: boolean
	/** Fuse eligible local components and For methods on the configured classic renderer. */
	inlineComponents?: boolean
}

export interface SourceMap {
	version: number
	sources: string[]
	sourcesContent?: (string | null)[]
	names: string[]
	mappings: string
}

export interface CompileOptions extends CompilerOptions {
	filename?: string
	/** Compose the preceding JSX transform's map with the new one. */
	inputSourceMap?: SourceMap | string | null
	/** Defaults to true when an input map is supplied. */
	sourceMaps?: boolean
}

/** Optimize JavaScript ES modules after JSX lowering. Unchanged input retains its original map. */
export function compile(source: string, options?: CompileOptions): { code: string, map: SourceMap | null }
