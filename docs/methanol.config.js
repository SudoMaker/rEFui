import Sitemap from 'vite-plugin-sitemap'

export default ({ mode }) => ({
	site: {
		name: 'rEFui Docs',
		copyright: '© 2023–2027 Yukino Song, SudoMaker Ltd.',
		repoBase: 'https://github.com/SudoMaker/rEFui/tree/main/docs/pages/'
	},
	publicDir: './assets',
	navigation: 'hybrid',
	hosting: 'cloudflare-pages',
	deploy: { project: 'refui' },
	pagefind: true,
	pwa: true,
	vite: {
		plugins: [
			Sitemap({
				hostname: 'https://refui.sudomaker.com'
			})
		]
	}
})
