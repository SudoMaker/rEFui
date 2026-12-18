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

import { EffectScope, isSignal, nextTick, tick, bind, freeze, onCondition, onDispose, peek, scopeValid } from 'refui/signal'

function reverseMap(keyValsMap) {
	const reversed = {}
	for (let [key, vals] of Object.entries(keyValsMap)) {
		const valCount = vals.length
		for (let i = 0; i < vals.length; i++) {
			reversed[vals[i]] = key
		}
	}
	return reversed
}

function prefix(prefix, keyArr) {
	return Object.fromEntries(keyArr.map(function(i) {
		return [i, `${prefix}${i}`]
	}))
}

export const namespaces = {
	xml: 'http://www.w3.org/XML/1998/namespace',
	html: 'http://www.w3.org/1999/xhtml',
	svg: 'http://www.w3.org/2000/svg',
	math: 'http://www.w3.org/1998/Math/MathML',
	xlink: 'http://www.w3.org/1999/xlink'
}

export const tagAliases = {}

const attributes = ['class', 'style', 'viewBox', 'd', 'tabindex', 'role', 'for']

const namespaceToTagsMap = {
	svg: [
		'animate',
		'animateMotion',
		'animateTransform',
		'circle',
		'clipPath',
		'defs',
		'desc',
		'discard',
		'ellipse',
		'feBlend',
		'feColorMatrix',
		'feComponentTransfer',
		'feComposite',
		'feConvolveMatrix',
		'feDiffuseLighting',
		'feDisplacementMap',
		'feDistantLight',
		'feDropShadow',
		'feFlood',
		'feFuncA',
		'feFuncB',
		'feFuncG',
		'feFuncR',
		'feGaussianBlur',
		'feImage',
		'feMerge',
		'feMergeNode',
		'feMorphology',
		'feOffset',
		'fePointLight',
		'feSpecularLighting',
		'feSpotLight',
		'feTile',
		'feTurbulence',
		'filter',
		'foreignObject',
		'g',
		'line',
		'linearGradient',
		'marker',
		'mask',
		'metadata',
		'mpath',
		'path',
		'pattern',
		'polygon',
		'polyline',
		'radialGradient',
		'rect',
		'set',
		'stop',
		'svg',
		'switch',
		'symbol',
		'text',
		'textPath',
		'title',
		'tspan',
		'unknown',
		'use',
		'view'
	]
}

export const tagNamespaceMap = reverseMap(namespaceToTagsMap)
export const propAliases = prefix('attr:', attributes)

function scheduleClass(apply, target, value) {
	function write() {
		apply(target, value)
	}
	tick().then(write, write)
}

// A descriptor can be passed to several directives. Each mounted class
// belongs to its own renderer scope, even when the key is shared.
class ClassMatch {
	constructor(register, key) {
		this.register = register
		this.key = key
	}
}

// Browser templates frequently mount long runs of numeric IDs. A compact
// range avoids hashing each ID. Flattened DOM builds keep the native Map
// because the extra JS bookkeeping is more expensive on interpreters.
class IndexedClassBindings {
	slots = []
	base = 0
	occupied = 0
	other

	index(key, extend) {
		if (!Number.isSafeInteger(key)) return -1
		const size = this.slots.length
		if (extend && !size) this.base = key
		const i = key - this.base
		if (i >= 0 && i < size) return i
		// Don't grow across an existing map key, or indefinitely when a
		// sliding window releases IDs at the front.
		if (extend && i === size && !this.other?.size && size <= this.occupied * 2) return i
		return -1
	}

	get(key) {
		const i = this.index(key, false)
		return i < 0 ? this.other?.get(key) : this.slots[i]
	}

	set(key, value) {
		const i = this.index(key, true)
		if (i < 0) {
			(this.other ??= new Map()).set(key, value)
		} else {
			if (i === this.slots.length || !this.slots[i]) this.occupied++
			this.slots[i] = value
		}
	}

	delete(key) {
		const i = this.index(key, false)
		if (i < 0) this.other.delete(key)
		else {
			this.slots[i] = null
			this.occupied--
			if (!this.occupied) this.slots.length = 0
		}
	}
}

export function createClassSelector(source, indexed = false) {
	let selected = peek(source)
	let bindings = indexed ? new IndexedClassBindings() : new Map()
	let dynamic
	// Moving keys keep onCondition's tracking and lifetime. The matcher
	// belongs to the selector owner, not the first row with a moving key.
	const createDynamic = freeze(() => onCondition(source))

	// The row or the whole selector can be disposed between notification
	// and the deferred class write.
	function applyMatch(entry, value) {
		if (bindings && entry.node) entry.apply(entry.node, value)
	}

	function notify(key, value) {
		const entries = bindings.get(key)
		if (!entries) return
		if (entries instanceof Set) {
			for (const entry of entries) scheduleClass(applyMatch, entry, value)
		} else scheduleClass(applyMatch, entries, value)
	}

	source.connect(function () {
		const next = peek(source)
		if (next === selected) return
		notify(selected, false)
		selected = next
		if (!Number.isNaN(selected)) notify(selected, true)
	}, false)
	onDispose(function () {
		bindings = null
	})

	function release() {
		this.node = null
		const entries = bindings?.get(this.key)
		if (entries === this) bindings.delete(this.key)
		else if (entries instanceof Set) {
			entries.delete(this)
			if (entries.size === 1) bindings.set(this.key, entries.values().next().value)
		}
	}

	function register(node, apply) {
		if (!bindings || !scopeValid()) return
		const key = this.key
		const entry = { key, node, apply, destroy: release }
		const previous = bindings.get(key)
		if (!previous) bindings.set(key, entry)
		else if (previous instanceof Set) previous.add(entry)
		else bindings.set(key, new Set([previous, entry]))
		EffectScope._retain(entry)
		EffectScope._write(applyMatch, entry, key === selected)
	}

	return function match(key) {
		if (bindings && isSignal(key)) return (dynamic ??= createDynamic())(key)
		return new ClassMatch(register, key)
	}
}

export const directives = {
	style(key) {
		return function(node, val) {
			if (val === undefined || val === null) return

			const styleObj = node.style

			function handler(newVal) {
				return nextTick(function() {
					if (newVal === undefined || newVal === null || newVal === false) {
						styleObj[key] = 'unset'
					} else {
						styleObj[key] = newVal
					}
				})
			}

			bind(handler, val)
		}
	},
	class(key) {
		// Let the host validate the token once per cached directive. Other
		// classes and non-canonical whitespace still need DOMTokenList.
		let validated = false
		function applyClass(node, newVal) {
			if (validated) {
				const current = node.getAttribute?.('class')
				if (current === null || current === '' || current === key) {
					if (newVal || current !== null) node.setAttribute('class', newVal ? key : '')
					return
				}
			}
			if (newVal) node.classList.add(key)
			else node.classList.remove(key)
			validated = true
		}
		function updateClass() {
			scheduleClass(applyClass, this._target, this.sources.peek())
		}
		function initClass() {
			// Only mounting benefits from long runs of identical writes.
			// Subsequent changes use a single reaction with no batch storage.
			this.effect = updateClass
			EffectScope._write(applyClass, this._target, this.sources.peek())
		}
		return function(node, val) {
			if (val === undefined || val === null) return
			if (isSignal(val)) EffectScope._bind(val, node, initClass)
			else if (val instanceof ClassMatch) val.register(node, applyClass)
			else if (typeof val === 'function') bind(scheduleClass.bind(null, applyClass, node), val)
			else scheduleClass(applyClass, node, val)
		}
	}
}

function onDirective(prefix, key) {
	const handler = directives[prefix]
	if (handler) return handler(key)
}

export const defaults = {
	doc: document,
	namespaces,
	tagNamespaceMap,
	tagAliases,
	propAliases,
	onDirective
}
