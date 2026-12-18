/* Copyright Yukino Song, SudoMaker Ltd. Licensed under the Apache License, Version 2.0. */

import { isDeepStrictEqual } from 'node:util'
import { defaultTreeAdapter as dom, html, parseFragment, serialize } from 'parse5'

// Only ordinary HTML containers. Custom elements, foreign namespaces, raw text,
// form controls and tags with special construction behavior use renderer ops.
export const containers = new Set([
	'a', 'article', 'aside', 'b', 'blockquote', 'button', 'caption', 'code', 'dd',
	'div', 'dl', 'dt', 'em', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header',
	'i', 'label', 'li', 'main', 'nav', 'ol', 'p', 'section', 'small', 'span', 'strong',
	'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul'
])

// Only plain bubbling events. Capture, once, passive and custom events
// retain the renderer's native registration path.
export const delegatable = new Set([
	'click', 'dblclick', 'contextmenu', 'input', 'change', 'keydown', 'keyup',
	'focusin', 'focusout', 'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout',
	'pointerdown', 'pointerup', 'pointermove', 'pointerover', 'pointerout', 'pointercancel'
])

export function isAttribute(name) {
	return name === 'class' || name === 'id' || (!name.includes(':') && (name.startsWith('aria-') || name.startsWith('data-')))
}

function skeleton(tree) {
	if (!containers.has(tree.tag)) return null
	const node = dom.createElement(tree.tag, html.NS.HTML, [])
	for (const [name, prop] of tree.props) {
		if (isAttribute(name) && prop.type === 'StringLiteral') {
			node.attrs.push({ name, value: prop.value })
		} else if (!name.startsWith('on:') && !name.startsWith('class:') && !isAttribute(name)) {
			return null
		}
	}
	if (tree.text) dom.insertText(node, tree.text)
	// A nonempty placeholder survives parsing and deep cloning as a Text node.
	if (tree.children.length === 1) dom.insertText(node, ' ')
	for (const child of tree.elements) {
		const el = skeleton(child)
		if (!el) return null
		dom.appendChild(node, el)
	}
	tree.lastBinding = tree.elements.findLastIndex(child => child.needsBinding)
	tree.needsBinding = !!tree.component || tree.lastBinding >= 0 || tree.children.length > 0 || node.attrs.length !== tree.props.size
	return node
}

export function templateHTML(tree) {
	const node = skeleton(tree)
	if (!node) return null
	const fragment = dom.createDocumentFragment()
	dom.appendChild(fragment, node)
	const markup = serialize(fragment)
	// The HTML parser may add tbody, close a paragraph or relocate children.
	// Only use firstChild / nextSibling paths for trees that round-trip exactly.
	if (!isDeepStrictEqual(parseFragment(markup), fragment)) return null
	return markup
}
