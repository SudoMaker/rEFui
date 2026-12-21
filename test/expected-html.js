import { isProduction } from 'refui/constants'

// Build expectations from the fragment names in the fixture, independently of the rendered tree.
export function fragmentHTML(name, content = '') {
	return isProduction ? content : `<![[${name}]]>${content}<![[/${name}]]>`
}
