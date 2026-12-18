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

export const nullRefObject = { $ref: null }
export const emptyArr = []

// eslint-disable-next-line no-empty-function
export function nop() {}

export function cached(handler) {
	const store = new Map()
	return function(arg) {
		if (store.has(arg)) {
			return store.get(arg)
		}
		const val = handler(arg)
		store.set(arg, val)
		return val
	}
}

export function cachedStrKeyNoFalsy(handler) {
	const store = Object.create(null)
	return function(key) {
		return (store[key] || (store[key] = handler(key)))
	}
}

export function removeFromArr(arr, val) {
  // Keyed lists use Map identity. indexOf alone cannot find a NaN key.
  const index = Number.isNaN(val) ? arr.findIndex(Number.isNaN) : arr.indexOf(val)
  if (index > -1) {
    arr.splice(index, 1)
  }
}

export function isPrimitive(val) {
	// Avoid boxing scalar children. document.all also reports "undefined"
	// for typeof, but it is an object.
	switch (typeof val) {
		case 'object': return val === null
		case 'function': return false
		case 'undefined': return val === undefined
		default: return true
	}
}
export function isThenable(val) {
	return val && val.then?.call
}

export function splitFirst(val, splitter) {
	const idx = val.indexOf(splitter)
	if (idx < 0) return [val]
	const front = val.slice(0, idx)
	const back = val.slice(idx + splitter.length, val.length)
	return [front, back]
}

const staticSet = new WeakSet()
export function markStatic(component) {
	staticSet.add(component)
	return component
}
export function isStatic(component) {
	return staticSet.has(component)
}
