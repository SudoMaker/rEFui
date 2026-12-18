import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { rspack } from '@rspack/core'
import { JSDOM } from 'jsdom'
import { build, resolveConfig, version } from 'vite'
import { refui as rspackPlugin } from 'refui-compiler/rspack'
import { refui as vitePlugin } from 'refui-compiler/vite'

const entry = fileURLToPath(new URL('./bundlers/label.tsx', import.meta.url))
const source = readFileSync(entry, 'utf8').split('\n')
const jsx = { runtime: 'automatic', importSource: 'refui', throwIfNamespace: false }

async function buildVite(mode, environment = 'production') {
	// Vite otherwise chooses the JSX runtime from the test runner's NODE_ENV.
	const development = environment === 'development'
	const result = await build({
		configFile: false, publicDir: false, logLevel: 'error',
		...version.startsWith('7.')
			? { esbuild: { jsx: 'automatic', jsxImportSource: 'refui', jsxDev: development } }
			: { oxc: { jsx: { ...jsx, development } } },
		plugins: [vitePlugin({ mode, delegateEvents: true })],
		build: {
			write: false, minify: false, target: 'esnext', sourcemap: true,
			lib: { entry, formats: ['iife'], name: 'Label' }
		}
	})
	const chunk = (Array.isArray(result) ? result[0] : result).output.find(asset => asset.type === 'chunk')
	// jsx-runtime also imports the dev wrapper. Check the export actually used by the bundle.
	assert.equal(Object.values(chunk.modules).some(mod => mod.renderedExports.includes('jsxDEV')), development)
	return chunk
}

async function buildRspack(mode, environment = 'production') {
	const compiler = rspack({
		entry, target: 'web', mode: environment,
		devtool: 'source-map', optimization: { minimize: false },
		output: { filename: 'label.js' },
		module: {
			rules: [{
				test: /\.tsx$/,
				loader: 'builtin:swc-loader',
				options: {
					jsc: { target: 'esnext', parser: { syntax: 'typescript', tsx: true }, transform: { react: jsx } }
				}
			}]
		},
		plugins: [rspackPlugin({ mode, delegateEvents: true })]
	})
	let result
	// Inspect the final assets in memory before Rspack writes to disk.
	compiler.hooks.shouldEmit.tap('inspect-output', compilation => {
		if (!compilation.errors.length) {
			const code = compilation.getAsset('label.js').source.source().toString()
			const map = JSON.parse(compilation.getAsset('label.js.map').source.source().toString())
			result = { code, map }
		}
		return false
	})
	try {
		const stats = await new Promise((resolve, reject) => {
			compiler.run((error, stats) => error ? reject(error) : resolve(stats))
		})
		if (stats.hasErrors()) assert.fail(stats.toString({ all: false, errors: true, errorDetails: true }))
		return result
	} finally {
		await new Promise((resolve, reject) => compiler.close(error => error ? reject(error) : resolve()))
	}
}

for (const [name, bundle, environment = 'production'] of [
	['Vite', buildVite],
	['Vite', buildVite, 'development'],
	['Rspack', buildRspack]
]) {
	const devJSX = environment === 'development'
	for (const mode of ['template', 'ops', 'preserve']) {
		const output = devJSX ? `preserves development JSX in ${mode} mode` : `emits runnable ${mode} output`
		test(`${name} ${output} and maps event handlers to TSX`, async () => {
			const { code, map } = await bundle(mode, environment)
			assert.equal(code.includes('<b> </b><button>Change</button>'), !devJSX && mode === 'template')
			assert.equal(code.includes('.createNode("b")'), !devJSX && mode === 'ops')
			const lines = code.split('\n')
			const line = lines.findIndex(text => text.includes('.set(') && text.includes('updated'))
			assert.ok(line >= 0)
			const mapped = new SourceMap(map).findEntry(line, lines[line].indexOf('updated'))
			assert.ok(mapped.originalSource.endsWith('/label.tsx'))
			assert.equal(mapped.originalLine, source.findIndex(text => text.includes('updated')))
			assert.equal(mapped.originalColumn, source[mapped.originalLine].indexOf("'updated'"))

			const { window } = new JSDOM('', { runScripts: 'outside-only' })
			try {
				window.eval(code)
				const value = window.document.querySelector('#counter b')
				assert.equal(value.textContent, 'initial')
				window.document.querySelector('button').click()
				await new Promise(setImmediate)
				assert.equal(value.textContent, 'updated')
			} finally {
				window.close()
			}
		})
	}
}

test('development keeps the original JSX pipeline for HMR', async () => {
	const config = await resolveConfig({ configFile: false, plugins: [vitePlugin()] }, 'serve')
	assert.ok(!config.plugins.some(plugin => plugin.name === 'refui-compiler'))
	const { code } = await buildRspack('template', 'development')
	assert.ok(!code.includes('<b> </b><button>Change</button>'))
	assert.ok(!code.includes('.createNode("b")'))
})

test('Vite leaves virtual, asset, dependency and server template modules alone', () => {
	const plugin = vitePlugin({ mode: 'template' })
	const js = 'import {jsx} from "refui/jsx-runtime"; export const View = () => jsx("b", {})'
	for (const id of ['\0virtual:app.tsx', '/app.tsx?raw', '/app.jsx?url', '/node_modules/lib/main.tsx']) {
		assert.equal(plugin.transform(js, id), null)
	}
	assert.equal(plugin.transform(js, '/app.tsx', { ssr: true }), null)
	assert.ok(plugin.transform(js, '/app.tsx', { ssr: false }).code.includes('createTemplate'))
})
