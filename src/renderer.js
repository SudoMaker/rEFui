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

import { isSignal } from 'refui/signal'
import { render, createComponent, Async } from 'refui/components'
import { removeFromArr, isThenable, isPrimitive, isStatic, nullRefObject } from 'refui/utils'
import { isProduction } from 'refui/constants'
import { PrivateTarget } from './private-slot.js'

const Fragment = '<>'

const dummyFutureHandler = function(props) {
	return props.result
}

const createAsync = function(future) {
	return createComponent(Async, { future }, dummyFutureHandler)
}

function fragmentOperations(nodeOps) {
	const {
		createAnchor,
		createFragment: createFragmentRaw,
		getParent: getParentRaw,
		removeNode: removeNodeRaw,
		appendNode: appendNodeRaw,
		insertBefore: insertBeforeRaw,
		clearChildren: clearChildrenRaw,
	} = nodeOps

	// Some hosts retain a fragment as one movable node. They already own
	// the complete tree, including parent links and nested group order.
	if (nodeOps.groupedFragments) {
		const groups = new WeakSet()
		return {
			createFragment(name) {
				const group = createFragmentRaw(name)
				groups.add(group)
				return group
			},
			isFragment(node) { return groups.has(node) },
			expandFragment(node) { return [node] },
			clearFragment(node) {
				return !!clearChildrenRaw && groups.has(node) && clearChildrenRaw(node)
			},
			appendNodes(parent, nodes) { appendNodeRaw(parent, ...nodes) },
			appendNode: appendNodeRaw,
			insertBefore: insertBeforeRaw,
			removeNode: removeNodeRaw
		}
	}

	const nativeParentage = typeof getParentRaw === 'function'
	const fragmentMap = new WeakMap()
	// Each renderer owns a distinct private name. The same wrapper can
	// participate in two logical trees without sharing either link.
	let sealedParents
	class ParentLink extends PrivateTarget {
		#parent

		constructor(node, parent) {
			super(node)
			this.#parent = parent
		}

		static get(node) {
			return #parent in node ? node.#parent : sealedParents?.get(node)
		}

		// Return the previous owner so a move can update both child lists.
		static set(node, parent) {
			if (#parent in node) {
				const previous = node.#parent
				node.#parent = parent
				return previous
			}
			try {
				new ParentLink(node, parent)
			} catch (error) {
				// Some engines reject field installation on sealed objects.
				if (!(error instanceof TypeError)) throw error
				const links = sealedParents ??= new WeakMap()
				const previous = links.get(node)
				links.set(node, parent)
				return previous
			}
		}

		static clear(node) {
			if (#parent in node) node.#parent = null
			else if (sealedParents?.has(node)) sealedParents.set(node, null)
		}
	}
	const getParent = nativeParentage
		? function (node) { return ParentLink.get(node) || getParentRaw(node) }
		: ParentLink.get

	function isFragment(i) {
		return i && fragmentMap.has(i)
	}

	function createFragment(name) {
		const fragment = createFragmentRaw()
		const anchorStart = createAnchor(isProduction ? '' : ((name === undefined || name === null) ? null : `<${name}>`))
		const anchorEnd = createAnchor(isProduction ? '' : ((name === undefined || name === null) ? null : `</${name}>`))
		appendNodeRaw(fragment, anchorStart, anchorEnd)
		// A fragment keeps its private slot even while detached. An unmarked
		// node therefore needs neither expansion nor logical unlinking.
		ParentLink.set(fragment, null)
		ParentLink.set(anchorStart, fragment)
		ParentLink.set(anchorEnd, fragment)
		fragmentMap.set(fragment, [anchorStart, [], anchorEnd, {
			connected: false,
			hasFragmentChildren: false
		}])
		return fragment
	}

	function flatChildrenReducer(result, i) {
		if (isFragment(i)) result.push(...expandFragment(i))
		else result.push(i)
		return result
	}
	function flattenChildren(children) {
		return children.reduce(flatChildrenReducer, [])
	}

	function _expandFragment(anchorStart, children, anchorEnd) {
		const flattened = flattenChildren(children)
		flattened.unshift(anchorStart)
		flattened.push(anchorEnd)
		return flattened
	}
	function expandFragment(node) {
		const frag = fragmentMap.get(node)
		const flags = frag[3]
		if (flags.connected) {
			return _expandFragment.apply(null, frag)
		}

		flags.connected = true
		return [node]
	}

	function disconnectClearedFragment(node) {
		const frag = fragmentMap.get(node)
		const flags = frag[3]
		if (flags.connected) {
			const expanded = _expandFragment.apply(null, frag)
			expanded.unshift(node)
			appendNodeRaw.apply(null, expanded)
			flags.connected = false
		}
	}

	function clearFragment(node) {
		if (!clearChildrenRaw || !isFragment(node)) {
			return false
		}

		const parent = ParentLink.get(node)
		if (!parent || isFragment(parent)) {
			return false
		}

		const [anchorStart, children, anchorEnd, flags] = fragmentMap.get(node)
		if (!flags.connected || !clearChildrenRaw(parent, anchorStart, anchorEnd)) {
			return false
		}

		const childCount = children.length
		if (flags.hasFragmentChildren) {
			for (let i = 0; i < childCount; i++) {
				const child = children[i]
				ParentLink.clear(child)
				if (isFragment(child)) disconnectClearedFragment(child)
			}
			flags.hasFragmentChildren = false
		} else {
			for (let i = 0; i < childCount; i++) ParentLink.clear(children[i])
		}
		children.length = 0
		appendNodeRaw(parent, anchorStart, anchorEnd)
		return true
	}

	function removeNode(node) {
		const parent = getParent(node)

		if (!parent) return

		if (isFragment(parent)) {
			const [, children] = fragmentMap.get(parent)
			removeFromArr(children, node)
		}

		ParentLink.clear(node)

		if (isFragment(node)) {
			const frag = fragmentMap.get(node)
			const flags = frag[3]
			if (flags.connected) {
				const expanded = _expandFragment.apply(null, frag)
				expanded.unshift(node)
				appendNodeRaw.apply(null, expanded)
				flags.connected = false
			}
		} else {
			removeNodeRaw(node)
		}
	}

	function unlinkMappedNode(node, parent, nodeIsFragment) {
		if (nodeIsFragment) return removeNode(node)
		// Only a fragment owns an ordinary host node logically.
		removeFromArr(fragmentMap.get(parent)[1], node)
		ParentLink.clear(node)
	}

	function appendNodes(parent, nodes) {
		const nodeCount = nodes.length
		if (!isFragment(parent)) {
			let flattened = null
			for (let i = 0; i < nodeCount; i++) {
				const node = nodes[i]
				const previous = nativeParentage && ParentLink.get(node)
				// Undefined means never linked. Detached fragments keep null.
				if (previous === undefined) {
					if (flattened) flattened.push(node)
					continue
				}
				const nodeIsFragment = isFragment(node)
				if (!nativeParentage) removeNode(node)
				else if (previous) unlinkMappedNode(node, previous, nodeIsFragment)
				if (!nativeParentage || nodeIsFragment) ParentLink.set(node, parent)

				if (nodeIsFragment) {
					const expanded = expandFragment(node)
					if (expanded.length !== 1 || expanded[0] !== node) {
						if (!flattened) flattened = nodes.slice(0, i)
						flattened.push(...expanded)
					} else if (flattened) {
						flattened.push(node)
					}
				} else if (flattened) {
					flattened.push(node)
				}
			}
			const rawNodes = flattened || nodes
			if (rawNodes.length === 1) appendNodeRaw(parent, rawNodes[0])
			else appendNodeRaw(parent, ...rawNodes)
		} else {
			const [, children, anchorEnd, flags] = fragmentMap.get(parent)
			// Only the physical insertion target can be shared. Link and insert
			// each child in order, including when a host callback reenters us.
			const insert = nodeCount > 1 && insertBeforeRaw.forBatch
				? insertBeforeRaw.forBatch(anchorEnd)
				: insertBeforeRaw
			for (let i = 0; i < nodeCount; i++) {
				const node = nodes[i]
				const nodeIsFragment = isFragment(node)
				if (nativeParentage && !nodeIsFragment) {
					const previous = ParentLink.set(node, parent)
					if (previous) removeFromArr(fragmentMap.get(previous)[1], node)
				} else {
					if (!nativeParentage || ParentLink.get(node)) removeNode(node)
					ParentLink.set(node, parent)
				}
				children.push(node)

				if (nodeIsFragment) {
					flags.hasFragmentChildren = true
					const expanded = expandFragment(node)
					const expandedLength = expanded.length
					for (let j = 0; j < expandedLength; j++) {
						insert(expanded[j], anchorEnd)
					}
				} else {
					insert(node, anchorEnd)
				}
			}
			return
		}
	}

	function appendNode(parent, ...nodes) {
		return appendNodes(parent, nodes)
	}

	function insertBefore(node, ref) {
		if (node === ref) return
		const nodeIsFragment = isFragment(node)
		if (!nativeParentage) {
			removeNode(node)
		} else {
			const previous = ParentLink.get(node)
			if (previous) unlinkMappedNode(node, previous, nodeIsFragment)
		}

		const parent = getParent(ref)

		if (isFragment(parent)) {
			ParentLink.set(node, parent)
			const [, children, anchorEnd, flags] = fragmentMap.get(parent)
			if (anchorEnd === ref) {
				children.push(node)
			} else {
				const idx = children.indexOf(ref)
				children.splice(idx, 0, node)
			}
			if (nodeIsFragment) flags.hasFragmentChildren = true
		} else if ((!nativeParentage || nodeIsFragment) && parent) {
			ParentLink.set(node, parent)
		}

		if (isFragment(ref)) {
			const [anchorStart] = fragmentMap.get(ref)
			ref = anchorStart
		}

		if (nodeIsFragment) {
			const expanded = expandFragment(node)
			const expandedLength = expanded.length
			for (let i = 0; i < expandedLength; i++) {
				insertBeforeRaw(expanded[i], ref)
			}
			return
		}

		return insertBeforeRaw(node, ref)
	}

	return { createFragment, isFragment, expandFragment, clearFragment, appendNodes, appendNode, insertBefore, removeNode }
}

function createRenderer(nodeOps, rendererID) {
	const { isNode, createNode, createTextNode, setProps } = nodeOps
	const fragments = fragmentOperations(nodeOps)
	const { createFragment, appendNodes, appendNode } = fragments

	function ensureElement(el) {
		while (typeof el === 'function') {
			el = el(renderer)
		}
		if (el === null || el === undefined || isNode(el)) return el
		if (isThenable(el)) {
			return render(createAsync(el), renderer)
		}
		if (Array.isArray(el)) {
			if (el.length > 1) {
				const fragment = createFragment('Array')
				appendNodes(fragment, normalizeChildren(el))
				return fragment
			} else if (el.length === 1) {
				return ensureElement(el[0])
			} else {
				return null
			}
		}
		return createTextNode(el)
	}

	// Share the recursive traversal across calls. Pass the pending text through
	// nested lists so each call can release its output without a closure cycle.
	function normalizeList(children, nodes, text) {
		const length = children.length
		for (let i = 0; i < length; i++) {
			text = normalizeChild(children[i], nodes, text)
		}
		return text
	}

	function normalizeChild(child, nodes, text) {
		if (child === null || child === undefined) return text
		if (isNode(child)) {
			if (text) nodes.push(createTextNode(text))
			nodes.push(child)
		} else if (isPrimitive(child)) {
			return text + String(child)
		} else if (isSignal(child)) {
			if (text) nodes.push(createTextNode(text))
			nodes.push(createTextNode(child))
		} else if (typeof child === 'function') {
			do {
				child = child(renderer)
			} while (typeof child === 'function')
			return normalizeChild(child, nodes, text)
		} else if (Array.isArray(child)) {
			return normalizeList(child, nodes, text)
		} else if (isThenable(child)) {
			if (text) nodes.push(createTextNode(text))
			nodes.push(render(createAsync(child), renderer))
		} else {
			try {
				return text + JSON.stringify(child)
			} catch (_) {
				return text + String(child)
			}
		}
		return ''
	}

	function normalizeChildren(children) {
		const nodes = []
		const text = normalizeList(children, nodes, '')
		if (text) nodes.push(createTextNode(text))
		return nodes
	}

	function normalizeElementChildren(children) {
		if (children.length !== 1) return children.length ? normalizeChildren(children) : children

		const child = children[0]
		if (child === null || child === undefined) {
			children.length = 0
		} else if (isNode(child)) {
			return children
		} else if (isPrimitive(child)) {
			const text = String(child)
			if (text) {
				children[0] = createTextNode(text)
			} else {
				children.length = 0
			}
		} else if (isSignal(child)) {
			children[0] = createTextNode(child)
		} else {
			return normalizeChildren(children)
		}
		return children
	}

	function createElement(tag, props, ...children) {
		if (typeof tag === 'string') {
			const normalizedChildren = normalizeElementChildren(children)
			const node = tag === Fragment ? createFragment('') : createNode(tag)

			if (props) {
				let $ref
				const propsProto = Object.getPrototypeOf(props)
				if (
					(propsProto !== Object.prototype && propsProto !== null) ||
					'$ref' in props || 'children' in props
				) {
					// `$ref` and `children` are renderer metadata, not node props.
					const { $ref: ref, children, ...nodeProps } = props
					$ref = ref
					setProps(node, nodeProps)
				} else {
					setProps(node, props)
				}
				if ($ref) {
					if (isSignal($ref)) {
						$ref.value = node
					} else if (typeof $ref === 'function') {
						$ref(node)
					} else if (!isProduction) {
						throw new Error(`Invalid $ref type: ${typeof $ref}`)
					}
				}
			}

			if (normalizedChildren.length) {
				appendNodes(node, normalizedChildren)
			}

			return node
		} else if (isThenable(tag)) {
			return render(createAsync(tag), renderer)
		}

		if (isStatic(tag)) {
			const { $ref, ..._props } = props ?? nullRefObject
			if (!$ref) {
				return ensureElement(tag(_props, ...children))
			}
		}

		return render(createComponent(tag, props, ...children), renderer)
	}

	function renderComponent(target, ...args) {
		const instance = createComponent.apply(null, args)
		const node = render(instance, renderer)
		if (target && node) appendNode(target, node)
		return instance
	}

	const renderer = {
		...nodeOps,
		...fragments,
		nodeOps,
		id: rendererID || Symbol('rEFui renderer'),
		normalizeChildren,
		normalizeElementChildren,
		createElement,
		ensureElement,
		Fragment,
		render: renderComponent,
		text: createTextNode,
		c: createElement,
		f: Fragment
	}

	return renderer
}

export { createRenderer, Fragment }
