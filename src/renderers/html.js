/* Copyright Yukino Song, SudoMaker Ltd.
 *
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 * 	http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import { isSignal, nextTick, peek, bind, watch } from 'refui/signal'
import { createRenderer } from 'refui/renderer'
import { nop, cachedStrKeyNoFalsy, removeFromArr } from 'refui/utils'
import { isProduction } from 'refui/constants'
import { markNode, isNode } from 'refui/reflow'
import { cached } from 'refui/utils'

const FLAG_SELF_CLOSING = Symbol(isProduction ? '' : 'F_SelfClosing')
const KEY_TAG_NAME = Symbol(isProduction ? '' : 'K_TagName')

const escapeMap = {
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#039;',
	'&': '&amp;'
}

function escapeReplacer(match) {
	return escapeMap[match]
}
function escapeHtml(unsafe) {
	return `${unsafe}`.replace(/[<>"'&]/g, escapeReplacer)
}

function commentReplacer(match) {
	return match === '<' ? '[[' : ']]'
}
const escapeComment = cached(function(str) {
	return str.replace(/<|>/g, commentReplacer)
})

function makeNode(...node) {
	node.parent = null
	markNode(node)
	return node
}

function rawHTML(raw, ...exprs) {
	if (!Array.isArray(raw)) {
		raw = [raw]
	}
	raw = { raw }
	const node = makeNode()
	watch(function() {
		node[0] = String.raw(raw, ...exprs)
	})
	return node
}

const defaultRendererID = 'HTML'

function serialize(node) {
	return node.flat(Infinity).join('')
}

function createHTMLRenderer({
	rendererID = defaultRendererID,
	selfClosingTags = Object.fromEntries(
		['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'].map(
			function (i) {
				return [i, true]
			}
		)
	)
} = {}) {
	function createNode(tagName) {
		const node = makeNode(`<${tagName}`, [])
		if (selfClosingTags[tagName]) {
			node.push('/>')
			node[FLAG_SELF_CLOSING] = true
			node[KEY_TAG_NAME] = tagName
		} else {
			node.push('>', [], `</${tagName}>`)
		}
		node.nodeName = tagName
		return node
	}
	function createAnchor(anchorName, explicit) {
		if (explicit || (!isProduction && anchorName)) {
			return makeNode(`<!${escapeHtml(escapeComment(anchorName))}>`)
		}
		return makeNode()
	}
	function createTextNode(text) {
		if (isSignal(text)) {
			const node = makeNode('')
			text.connect(function () {
				const newData = peek(text) ?? ''
				node[0] = escapeHtml(String(newData))
			})
			return node
		}

		return makeNode(escapeHtml(String(text ?? '')))
	}
	function createFragment(name) {
		const frag = makeNode()
		if (!isProduction && name != null) {
			frag.debugChildren = []
			frag.push(createAnchor(`<${name}>`), frag.debugChildren, createAnchor(`</${name}>`))
		}
		return frag
	}
	function childrenOf(parent) {
		return parent.nodeName ? parent[3] : parent.debugChildren ?? parent
	}
	function getParent(node) {
		return node.parent
	}

	function revokeSelfClosing(parent) {
		if (parent[FLAG_SELF_CLOSING]) {
			parent.pop()
			parent.push('>', [], `</${parent[KEY_TAG_NAME]}>`)
			delete parent[FLAG_SELF_CLOSING]
			delete parent[KEY_TAG_NAME]
		}
	}

	function removeNode(node) {
		if (!node.parent) return
		removeFromArr(childrenOf(node.parent), node)
		node.parent = null
	}
	function clearChildren(parent, first, last) {
		const children = childrenOf(parent)
		const childCount = children.length
		if (first !== undefined && (children[0] !== first || children[childCount - 1] !== last)) return false
		for (let i = 0; i < childCount; i++) children[i].parent = null
		children.length = 0
		return true
	}
	function appendNode(parent, ...nodes) {
		revokeSelfClosing(parent)
		const children = childrenOf(parent)
		const nodeCount = nodes.length
		for (let i = 0; i < nodeCount; i++) {
			const node = nodes[i]
			removeNode(node)
			children.push(node)
			node.parent = parent
		}
	}
	function insertBefore(node, ref) {
		const parent = ref.parent
		if (node === ref || !parent) return
		removeNode(node)
		const children = childrenOf(parent)
		const index = children.indexOf(ref)
		if (index < 0) throw new ReferenceError('InsertBefore: Ref not in parent!')
		children.splice(index, 0, node)
		node.parent = parent
	}

	const getPropSetter = cachedStrKeyNoFalsy(function (key) {
		const [prefix, _key] = key.split(':')
		if (_key) {
			switch (prefix) {
				case 'attr': {
					key = _key
					break
				}
				default: {
					if (prefix === 'on' || prefix.startsWith('on-')) {
						return nop
					}
				}
			}
		}

		return function (propsNode, val) {
			if (isSignal(val)) {
				const propBody = [` ${key}="`, '', '"']
				const propNode = [propBody]
				propsNode.push(propNode)
				val.connect(function () {
					const newData = peek(val)
					if (newData === undefined || newData === null || newData === false) {
						propNode[0] = ''
						propBody[1] = ''
					} else if (newData === true) {
						propNode[0] = ` ${key}`
						propBody[1] = ''
					} else {
						propBody[1] = escapeHtml(newData)
						propNode[0] = propBody
					}
				})
			} else if (val === true) {
				propsNode.push(` ${key}`)
			} else if (val !== undefined && val !== null && val !== false) {
				propsNode.push(` ${key}="${escapeHtml(val)}"`)
			}
		}
	})

	function setProps(node, props) {
		if (!node.nodeName) return
		const propsNode = node[1]
		for (let key in props) {
			getPropSetter(key)(propsNode, props[key])
		}
	}

	const nodeOps = {
		groupedFragments: true,
		isNode,
		createNode,
		createAnchor,
		createTextNode,
		createFragment,
		getParent,
		setProps,
		insertBefore,
		appendNode,
		clearChildren,
		removeNode,
		rawHTML,
		serialize
	}

	return createRenderer(nodeOps, rendererID)
}

export { createHTMLRenderer, defaultRendererID }
