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

import { EffectScope, isSignal, nextTick, peek, bind } from 'refui/signal'
import { createRenderer } from 'refui/renderer'
import { nop, cachedStrKeyNoFalsy, splitFirst, isPrimitive } from 'refui/utils'
import { isProduction } from 'refui/constants'
import { PrivateTarget } from '../private-slot.js'

/*
const NODE_TYPES = {
	ELEMENT_NODE: 1,
	ATTRIBUTE_NODE: 2,
	TEXT_NODE: 3,
	CDATA_SECTION_NODE: 4,
	ENTITY_REFERENCE_NODE: 5,
	PROCESSING_INSTRUCTION_NODE: 7,
	COMMENT_NODE: 8,
	DOCUMENT_NODE: 9,
	DOCUMENT_FRAGMENT_NODE: 11
}
*/

/*
Apply order:
1. Get namespace
2. Get alias
3. Create with namespace
*/

const defaultRendererID = 'DOM'

function updateText() {
	// Both callers bind a known signal. Only its value can be nested.
	const target = this._target
	const value = this.sources.peek()
	target.data = typeof value === 'string' ? value : String(peek(value) ?? '')
}

// Compiler output shares the inert tree only within the same renderer.
// Import once so clones belong to the live document, not the template document.
export function createTemplate(html) {
	const roots = new WeakMap()
	return function(renderer) {
		let root = roots.get(renderer)
		if (!root) {
			const template = renderer.createNode('template')
			template.innerHTML = html
			root = template.ownerDocument.importNode(template.content.firstChild, true)
			roots.set(renderer, root)
		}
		return root.cloneNode(true)
	}
}

const templateEvents = /* @__PURE__ */ cachedStrKeyNoFalsy(function(type) {
	const documents = new WeakSet()
	let nonExtensible
	// Each event type has a distinct private name, shared by all documents.
	class Delegate extends PrivateTarget {
		#handler

		constructor(node, handler) {
			super(node)
			this.#handler = handler
		}

		static dispatch(event) {
			for (let node = event.target; node; node = node.parentNode) {
				const handler = #handler in node ? node.#handler : nonExtensible?.get(node)
				if (handler && !node.disabled) return handler.call(node, event)
			}
		}

		static register(node, handler) {
			const doc = node.ownerDocument
			if (!documents.has(doc)) {
				doc.addEventListener(type, Delegate.dispatch)
				documents.add(doc)
			}
			if (#handler in node) {
				node.#handler = handler
				return
			}
			try {
				new Delegate(node, handler)
			} catch (error) {
				if (!(error instanceof TypeError)) throw error
				const handlers = nonExtensible ??= new WeakMap()
				handlers.set(node, handler)
			}
		}
	}
	return Delegate.register
})

export function delegateTemplateEvent(renderer, node, type, handler) {
	if (typeof handler === 'function') templateEvents(type)(node, handler)
	else renderer.setProps(node, { ['on:' + type]: handler })
}

// A template with one live property can use the DOM renderer's cached
// setter directly. Replacing setProps must still intercept the whole write.
const templateSetter = Symbol()
export function bindTemplateProp(renderer, node, key, value) {
	const resolve = renderer.setProps[templateSetter]
	if (resolve) resolve(key)(node, value)
	else renderer.setProps(node, { [key]: value })
}

// Reuse the cloned text slot for scalar children. Other children still need
// renderer normalization, including fragment ownership and lazy components.
export function bindTemplateChild(renderer, node, child, props) {
	const text = node.firstChild
	let nodes
	if (isSignal(child)) {
		EffectScope._bind(child, text, updateText)
	} else if (isPrimitive(child)) {
		const value = String(child ?? '')
		if (value) text.nodeValue = value
		else text.remove()
	} else {
		text.remove()
		nodes = renderer.normalizeElementChildren([child])
	}
	if (props) renderer.setProps(node, props)
	if (nodes?.length) renderer.appendNodes(node, nodes)
}

function createDOMRenderer({
	rendererID = defaultRendererID,
	doc = document,
	namespaces = {},
	tagNamespaceMap = {},
	tagAliases = {},
	propAliases = {},
	onDirective,
	layoutScheduling = 'microtask',
	macros = {}
} = {}) {
	// Native documents expose their element registry even when the host has
	// no global document. Only a layout-aware document owns this policy. Reads
	// and presentation barriers are still resolved by its native layout engine.
	const native = typeof doc.registerNativeElement === 'function'
	if (native && 'layoutScheduling' in doc && doc.layoutScheduling !== layoutScheduling) {
		doc.layoutScheduling = layoutScheduling
	}

	let eventPassiveSupported = false
	let eventOnceSupported = false

	try {
		const options = {
			passive: {
				get() {
					eventPassiveSupported = true
					return eventPassiveSupported
				}
			},
			once: {
				get() {
					eventOnceSupported = true
					return eventOnceSupported
				}
			}
		}
		const testEvent = '__refui_event_option_test__'
		doc.addEventListener(testEvent, nop, options)
		doc.removeEventListener(testEvent, nop, options)
	} catch (e) {
		// do nothing
	}

	// eslint-disable-next-line max-params
	function eventCallbackFallback(node, event, handler, options) {
		if (options.once && !eventOnceSupported) {
			const _handler = handler
			handler = function(...args) {
				_handler(...args)
				node.removeEventListener(event, handler, options)
			}
		}
		if (options.passive && !eventPassiveSupported) {
			const _handler = handler
			handler = function(...args) {
				nextTick(_handler.bind(null, ...args))
			}
		}

		return handler
	}

	function isNode(node) {
		return !!(node && node.cloneNode)
	}

	const getNodeCreator = cachedStrKeyNoFalsy(function(tagNameRaw) {
		let [nsuri, tagName] = tagNameRaw.split(':')
		if (!tagName) {
			tagName = nsuri
			nsuri = tagNamespaceMap[tagName]
		}
		tagName = tagAliases[tagName] || tagName
		if (nsuri) {
			nsuri = namespaces[nsuri] || nsuri
			return function() {
				return doc.createElementNS(nsuri, tagName)
			}
		}
		return function() {
			return doc.createElement(tagName)
		}
	})

	function createNode(tagName) {
		return getNodeCreator(tagName)()
	}
	function createAnchor(anchorName, explicit) {
		if (explicit || !isProduction && anchorName) {
			return doc.createComment(anchorName)
		}
		return doc.createTextNode('')
	}
	function createTextNode(text) {
		if (isSignal(text)) {
			const node = doc.createTextNode('')
			EffectScope._bind(text, node, updateText)
			return node
		}

		return doc.createTextNode(String(text ?? ''))
	}
	function createFragment() {
		return doc.createDocumentFragment()
	}

	function getParent(node) {
		return node.parentNode
	}
	function removeNode(node) {
		node.parentNode?.removeChild(node)
	}
	function clearChildren(parent, first, last) {
		if (parent.firstChild !== first || parent.lastChild !== last) return false
		parent.textContent = ''
		return true
	}
	function appendNode(parent, ...nodes) {
		const nodeCount = nodes.length
		for (let i = 0; i < nodeCount; i++) {
			parent.insertBefore(nodes[i], null)
		}
	}
	function insertBefore(node, ref) {
		ref.parentNode?.insertBefore(node, ref)
	}

	// Both hosts validate the reference before mutating the tree. Keep
	// this specialization with the operation so custom overrides still run.
	if (native || doc.defaultView?.Node) {
		insertBefore.forBatch = function(ref) {
			let parent
			return function(node) {
				parent ??= ref.parentNode
				try {
					parent?.insertBefore(node, ref)
				} catch (error) {
					// A connected callback can move the anchor. The old parent may
					// fail the hierarchy check before the host checks the reference.
					const current = ref.parentNode
					if (current === parent) throw error
					// Resonance reports a generic error for a stale reference.
					if (!native && error?.name !== 'NotFoundError' && error?.name !== 'HierarchyRequestError') throw error
					parent = current
					parent?.insertBefore(node, ref)
				}
			}
		}
	}

	const getListenerAdder = cachedStrKeyNoFalsy(function(event) {
		const [prefix, eventName] = event.split(':')
		if (prefix === 'on') {
			return function(node, cb) {
				if (!cb) return
				if (isSignal(cb)) {
					let currentHandler = null
					cb.connect(function() {
						const newHandler = peek(cb)
						if (currentHandler) node.removeEventListener(eventName, currentHandler)
						if (newHandler) node.addEventListener(eventName, newHandler)
						currentHandler = newHandler
					})
				} else node.addEventListener(eventName, cb)
			}
		} else {
			const optionsArr = prefix.split('-')
			optionsArr.shift()
			const options = {}
			const optionCount = optionsArr.length
			for (let i = 0; i < optionCount; i++) {
				if (optionsArr[i]) options[optionsArr[i]] = true
			}
			return function(node, cb) {
				if (!cb) return
				if (isSignal(cb)) {
					let currentHandler = null
					cb.connect(function() {
						let newHandler = peek(cb)
						if (currentHandler) node.removeEventListener(eventName, currentHandler, options)
						if (newHandler) {
							newHandler = eventCallbackFallback(node, eventName, newHandler, options)
							node.addEventListener(eventName, newHandler, options)
						}
						currentHandler = newHandler
					})
				} else node.addEventListener(eventName, eventCallbackFallback(node, eventName, cb, options), options)
			}
		}
	})

	function setAttr(node, attr, val) {
		if (val === undefined || val === null || val === false) return
		if (typeof val === 'string') {
			node.setAttribute(attr, val)
			return
		}

		bind(function(newVal) {
			if (newVal === undefined || newVal === null || newVal === false) node.removeAttribute(attr)
			else if (newVal === true) node.setAttribute(attr, '')
			else node.setAttribute(attr, newVal)
		}, val)
	}
	// eslint-disable-next-line max-params
	function setAttrNS(node, attr, val, ns) {
		if (val === undefined || val === null || val === false) return

		function handler(newVal) {
			if (newVal === undefined || newVal === null || newVal === false) node.removeAttributeNS(ns, attr)
			else if (newVal === true) node.setAttributeNS(ns, attr, '')
			else node.setAttributeNS(ns, attr, newVal)
		}

		bind(handler, val)
	}

	let pendingProps
	const getPropSetter = cachedStrKeyNoFalsy(resolvePropSetter)
	function resolvePropSetter(prop, allowDefer = true) {
		prop = propAliases[prop] || prop
		const [prefix, key] = splitFirst(prop, ':')
		if (key) {
			switch (prefix) {
				default: {
					if (prefix === 'on' || prefix.startsWith('on-')) {
						return getListenerAdder(prop)
					}
					if (onDirective) {
						const setter = onDirective(prefix, key, prop)
						if (setter) {
							return setter
						}
					}
					const nsuri = namespaces[prefix] || prefix
					return function(node, val) {
						return setAttrNS(node, key, val, nsuri)
					}
				}
				case 'm': {
					return function (node, val) {
						return macros[key](node, val)
					}
				}
				case 'attr': {
					return function(node, val) {
						return setAttr(node, key, val)
					}
				}
				case 'defer': {
					if (!allowDefer) return nop
					const setter = resolvePropSetter(key, false)
					return function(node, value) {
						const pending = pendingProps ??= new WeakMap()
						let queue = pending.get(node)
						if (!queue) pending.set(node, queue = [])
						queue.push(setter, value)
					}
				}
				case 'prop': {
					prop = key
				}
			}
		} else if (prop.indexOf('-') > -1) {
			return function(node, val) {
				return setAttr(node, prop, val)
			}
		}

		function assign(node, val) {
			if (val === undefined || val === null) return
			if (isSignal(val)) {
				val.connect(function() {
					node[prop] = peek(val)
				})
			} else {
				node[prop] = val
			}
		}

		// Inspect the actual native prototype once at binding time, after alias
		// and directive dispatch. Never invoke an SDK getter for validation.
		// Explicit prop: bindings can intentionally attach application metadata.
		if (!isProduction && native && prefix !== 'prop') {
			return function(node, val) {
				if (val !== undefined && val !== null && !(prop in node)) {
					console.warn(`Unknown native property "${prop}" on <${node.localName}>`)
				}
				assign(node, val)
			}
		}
		return assign
	}

	function setProps(node, props) {
		for (let prop in props) getPropSetter(prop)(node, props[prop])
	}
	setProps[templateSetter] = getPropSetter

	function useMacro({name, handler}) {
		macros[name] = handler
	}

	const nodeOps = {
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
		macros,
		useMacro
	}

	const renderer = createRenderer(nodeOps, rendererID)
	const createElement = renderer.createElement
	renderer.c = renderer.createElement = function(tag) {
		const node = createElement.apply(null, arguments)
		if (pendingProps && typeof tag === 'string') {
			const queue = pendingProps.get(node)
			if (queue) {
				pendingProps.delete(node)
				for (let i = 0; i < queue.length; i += 2) queue[i](node, queue[i + 1])
			}
		}
		return node
	}
	return renderer
}

export { createDOMRenderer, defaultRendererID }
