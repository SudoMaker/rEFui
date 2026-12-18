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

import {
	collectDisposers,
	tick,
	nextTick,
	read,
	peek,
	watch,
	onDispose,
	freeze,
	signal,
	isSignal,
	scopeValid,
	EffectScope
} from 'refui/signal'
import { hotEnabled, enableHMR } from 'refui/hmr'
import { nop, emptyArr, removeFromArr, isThenable, markStatic, nullRefObject } from 'refui/utils'
import { isProduction } from 'refui/constants'

const KEY_CTX = Symbol(isProduction ? '' : 'K_Ctx')

const rootUserCtx = Object.create(null)
let currentCtx = null
let currentUserCtx = rootUserCtx

function _captured({ ctx, user }, ...args) {
	const prevCtx = currentCtx
	const prevUserCtx = currentUserCtx
	currentCtx = ctx
	currentUserCtx = user

	try {
		return this(...args)
	} finally {
		currentUserCtx = prevUserCtx
		currentCtx = prevCtx
	}
}

const _invalidateCapture = function () {
	this.ctx = null
	this.user = rootUserCtx
}
function _capture(fn) {
	const state = { ctx: currentCtx, user: currentUserCtx }
	onDispose(_invalidateCapture.bind(state))
	return _captured.bind(fn, state)
}
function capture(fn) {
	return freeze(_capture(fn))
}

function _runInSnapshot(fn, ...args) {
	return fn(...args)
}
function snapshot() {
	return capture(_runInSnapshot)
}

function render(instance, R) {
	const ctx = instance[KEY_CTX]
	if (!ctx) {
		return
	}

	const renderComponent = ctx.render
	if (!renderComponent || typeof renderComponent !== 'function') {
		return R.ensureElement(renderComponent)
	}

	return runComponentScope(ctx, renderComponent, R)[0]
}

function dispose(instance) {
	const ctx = instance[KEY_CTX]
	if (!ctx) {
		return
	}

	ctx.destroy()
}

function getCurrentSelf() {
	return currentCtx?.self
}

async function _lazyLoad(loader, ident, ...args) {
	const run = snapshot()
	if (!this.cache) {
		this.cache = new Promise(async function (resolve, reject) {
			let result = await loader()

			if (result && !((ident === undefined || ident === null) && typeof result === 'function')) {
				result = result[ident ?? 'default']
			}

			if (!result) {
				reject(new SyntaxError('Lazy loader failed to resolve component'))
				return
			}

			if (hotEnabled) {
				const component = result
				result = function (...args) {
					return function (R) {
						return R.c(component, ...args)
					}
				}
			}

			resolve(result)
		})
	}

	return run(await this.cache, ...args)
}
function lazy(loader, ident) {
	return _lazyLoad.bind({ cache: null }, loader, ident)
}

function memo(fn) {
	let cached = null
	let initialized = false
	const captured = capture(fn)
	return function (...args) {
		if (!initialized) {
			cached = captured(...args)
			initialized = true
		}
		return cached
	}
}
function useMemo(fn) {
	return function () {
		return memo(fn)
	}
}

function keepAlive(fn) {
	return memo(function (...args) {
		const renderFn = fn(...args)
		return memo(function (R) {
			return R.ensureElement(renderFn)
		})
	})
}
function useKeepAlive(fn) {
	return function () {
		return keepAlive(fn)
	}
}

function dummyRun(fn, R) {
	let result = null
	const cleanup = collectDisposers(function () {
		result = R.ensureElement(fn())
	})
	return [result, cleanup]
}
function _fnCleanup() {
	tick().then(this, this)
}
function Fn({ name = 'Fn', ctx, catch: catchErr }, handler, handleErr) {
	if (!handler) {
		return nop
	}

	if (!catchErr) {
		catchErr = handleErr
	}

	const ownerCtx = currentCtx

	return function (R) {
		const fragment = R.createFragment(name)
		let currentRender = null
		let currentDispose = null
		let currentRemove = null

		onDispose(function (batch) {
			const disposeCurrent = currentDispose
			currentRender = currentDispose = currentRemove = null
			disposeCurrent?.(batch)
		})

		watch(
			_capture(function () {
				const newHandler = read(handler)

				if (!newHandler) {
					currentDispose?.()
					currentRender = currentDispose = null
					return
				}

				const newRender = newHandler(ctx)
				if (newRender === currentRender) {
					return
				}

				currentRender = newRender
				if (newRender !== undefined && newRender !== null) {
					const prevDispose = currentDispose
					const prevRemove = currentRemove
					const renderReplacement = function () {
						let newResult = null
						let errored = false
						try {
							newResult = R.ensureElement(newRender)
						} catch (err) {
							errored = true
							const errorHandler = peek(catchErr)
							if (errorHandler) {
								newResult = R.ensureElement(errorHandler(err, name, ctx))
							} else {
								throw err
							}
						}

						if (errored && newResult == null) {
							if (prevDispose) onDispose(prevDispose)
							return
						}

						prevDispose?.()
						if (newResult != null) {
							// A clear may already have disposed the previous scope, but
							// its deferred removal still needs to see the reselected node.
							prevRemove?.(newResult)
							R.appendNode(fragment, newResult)
							let mounted = newResult
							currentRemove = function remove(keep) {
								if (currentRemove === remove) currentRemove = null
								const retired = mounted
								mounted = null
								if (retired && retired !== keep) R.removeNode(retired)
							}
							onDispose(_fnCleanup.bind(currentRemove))
						}
					}
					const renderResult = ownerCtx
						? runComponentScope(ownerCtx, renderReplacement, R)
						: dummyRun(renderReplacement, R)
					currentDispose = renderResult[1]
				} else {
					currentDispose?.()
					currentDispose = null
				}
			})
		)

		return fragment
	}
}
markStatic(Fn)

function finishIndexedChunks(oldKeys, target, cursor, R, fragment, getItemNode, positions) {
	const size = oldKeys.length
	const next = new Uint32Array(size + 1)
	const prev = new Uint32Array(size + 1)
	const tree = new Uint32Array(size + 1)
	for (let i = 0; i < size; i++) {
		positions.set(oldKeys[i], i)
		next[i] = i + 1
		prev[i] = i ? i - 1 : size
		tree[i + 1] = ((i + 1) & -(i + 1)) >>> 0
	}
	next[size] = 0
	prev[size] = size - 1

	function rank(end) {
		let total = 0
		for (let i = end; i; i -= (i & -i) >>> 0) total += tree[i]
		return total
	}
	function unlink(i) {
		next[prev[i]] = next[i]
		prev[next[i]] = prev[i]
		for (let n = i + 1; n <= size; n += (n & -n) >>> 0) tree[n]--
	}

	const front = [], back = []
	let pending = size
	while (cursor < target.length) {
		front.length = back.length = 0
		let scan = next[size]
		let frontStart = -1
		while (scan < size && cursor < target.length) {
			const idx = positions.get(target[cursor])
			if (idx < scan) break
			if (idx > scan) {
				if (frontStart >= 0) front.push(frontStart, cursor)
				back.push(scan, rank(idx) - rank(scan))
				frontStart = cursor
			}
			scan = next[idx]
			unlink(idx)
			pending--
			cursor++
		}
		if (frontStart >= 0) front.push(frontStart, cursor)
		back.push(scan, pending - rank(scan))

		for (let i = 0; i < front.length; i += 2) {
			const start = back[i], count = back[i + 1]
			const nextStart = back[i + 2], nextCount = back[i + 3]
			if (front[i + 1] - front[i] <= count) {
				const anchor = getItemNode(oldKeys[start])
				back[i + 2] = start
				back[i + 3] = count + nextCount
				for (let j = front[i]; j < front[i + 1]; j++) R.insertBefore(getItemNode(target[j]), anchor)
			} else if (nextCount) {
				const anchor = getItemNode(oldKeys[nextStart])
				let keyIndex = start
				for (let j = 0; j < count; j++, keyIndex = next[keyIndex]) R.insertBefore(getItemNode(oldKeys[keyIndex]), anchor)
				back[i + 2] = start
				back[i + 3] = count + nextCount
			} else {
				const moved = new Array(count)
				let keyIndex = start
				for (let j = 0; j < count; j++, keyIndex = next[keyIndex]) moved[j] = getItemNode(oldKeys[keyIndex])
				R.appendNode(fragment, ...moved)
			}
		}
	}
}

// Keep the temporary collections small. A dense change is cheaper to reconcile
// with a fresh map, which also handles duplicate keys in the usual way.
const sparseKeyLimit = 32
function diffSparseKeys(before, after, rows, records) {
	let left = before.length, right = after.length
	if (left !== right) {
		// A splice shifts the matching suffix by the change in length.
		while (left && right && before[left - 1] === after[right - 1]) {
			left--
			right--
		}
	}
	const removed = new Set(), added = new Map()
	let positions = []
	const shared = Math.min(left, right), end = Math.max(left, right)
	for (let i = 0; i < end; i++) {
		if (i < shared && (before[i] === after[i] || Object.is(before[i], after[i]))) continue
		if (i < left) removed.add(before[i])
		if (i < right) {
			if (added.has(after[i])) return null
			added.set(after[i], rows[i])
			// An isolated edit has a stable right-hand anchor. For adjacent
			// changes the range planner can move fewer nodes.
			if (positions) {
				if (positions.length && positions[positions.length - 1] === i - 1) positions = null
				else positions.push(i)
			}
		}
		if (removed.size > sparseKeyLimit || added.size > sparseKeyLimit) return null
	}
	for (const id of added.keys()) {
		// A moved key occurs on both sides. Any other existing key
		// would duplicate one of the unchanged positions.
		if (removed.delete(id)) added.delete(id)
		else if (records ? records.has(id) : before.includes(id)) return null
	}
	return { removed: [...removed], added, positions }
}

// Strict order proves uniqueness without hashing. Only compare primitives
// of the same type so object keys never invoke coercion hooks.
function orderedKeys(keys) {
	const type = typeof keys[0]
	if (type !== 'number' && type !== 'string' && type !== 'bigint') return false
	if (keys.length === 1) return true
	if (typeof keys[1] !== type) return false
	const ascending = keys[0] < keys[1]
	for (let i = 1; i < keys.length; i++) {
		if (typeof keys[i] !== type) return false
		if (!(ascending ? keys[i - 1] < keys[i] : keys[i - 1] > keys[i])) return false
	}
	return true
}

function For({ name = 'For', entries, track, indexed, reactive, expose }, itemTemplate) {
	const keyed = track !== undefined && track !== null
	if (reactive && !keyed) throw new TypeError('Reactive For items require a track key')
	let currentData = []

	const keepRecords = !!(reactive || expose)
	// Plain tracked rows start in mount order. Only a general edit needs
	// a persistent key index. A full clear starts fresh in array mode.
	const deferIndex = keyed && !keepRecords && !indexed
	let kv = keyed && !deferIndex && new Map()
	let ks = indexed && new Map()
	let items = deferIndex ? [] : new Map()
	let mountKeys = null
	let renderedFragment = null
	let renderedRenderer = null
	let cleared = false

	function _clear(nextItems) {
		let errors
		const linear = Array.isArray(items)
		try {
			if ((linear ? items.length : items.size) && renderedFragment) {
				cleared = renderedRenderer.clearFragment(renderedFragment)
			}
		} catch (error) {
			errors = [error]
		}
		if (linear) {
			for (let i = 0; i < items.length; i++) {
				try {
					items[i].destroy(true)
				} catch (error) {
					(errors ??= []).push(error)
				}
			}
		} else {
			for (const scope of items.values()) {
				try {
					scope.destroy(true)
				} catch (error) {
					(errors ??= []).push(error)
				}
			}
		}
		cleared = false
		items = nextItems
		mountKeys = null
		if (ks) ks = new Map()
		if (errors) {
			if (errors.length === 1) throw errors[0]
			throw new AggregateError(errors, 'Multiple For cleanups failed')
		}
	}

	function flushKS() {
		if (ks) {
			const currentDataLength = currentData.length
			for (let i = 0; i < currentDataLength; i++) {
				const sig = ks.get(currentData[i])
				sig.set(i)
			}
		}
	}

	function clearRows() {
		if (!currentData.length) return
		try {
			_clear(deferIndex ? [] : new Map())
		} finally {
			if (kv) kv = deferIndex ? null : new Map()
			currentData = []
		}
	}

	function _disposeMount(fragment) {
		if (renderedFragment !== fragment) return
		try {
			clearRows()
		} finally {
			renderedFragment = null
			renderedRenderer = null
		}
	}

	if (expose) {
		function getItem(itemKey) {
			if (reactive) return kv.get(itemKey)?.peek()
			return kv ? kv.get(itemKey) : itemKey
		}
		function remove(itemKey) {
			if (!isSignal(entries)) throw new TypeError('For.remove requires an entries signal')
			const data = peek(entries)
			if (!data?.length) return
			const key = peek(track)
			for (let i = 0; i < data.length; i++) {
				const id = keyed ? data[i][key] : data[i]
				if (id === itemKey || Object.is(id, itemKey)) {
					data.splice(i, 1)
					entries.trigger()
					return
				}
			}
		}
		function clear() {
			if (!isSignal(entries)) throw new TypeError('For.clear requires an entries signal')
			try {
				clearRows()
			} finally {
				if (entries.peek()?.length) entries.set([])
			}
		}

		expose({
			getItem,
			remove,
			clear
		})
	}

	return function (R) {
		const fragment = R.createFragment(name)
		renderedFragment = fragment
		renderedRenderer = R
		onDispose(_disposeMount.bind(null, fragment))

		function renderItem(props) {
			return R.ensureElement(itemTemplate(props)) || R.createAnchor()
		}

		function cleanupItem(batch) {
			const { key, node } = this
			this.key = this.node = null
			if (cleared) return
			if (!batch) {
				items.delete(key)
				if (ks) ks.delete(key)
				if (kv) kv.delete(key)
			}
			R.removeNode(node)
		}

		function mountItem(itemKey, item, index) {
			// Publish only after setup succeeds, leaving a disposable prefix
			// if a later item fails.
			const scope = EffectScope._owned(cleanupItem)
			scope.node = scope._setup(renderItem, { item, index })
			scope.key = itemKey
			return scope
		}

		function getItemNode(itemKey) {
			if (mountKeys) return items[mountedIndex(itemKey)].node
			const existing = items.get(itemKey)
			if (existing) return existing.node
			const item = kv ? kv.get(itemKey) : itemKey
			let index = ks ? ks.get(itemKey) : 0
			if (ks && !index) {
				index = signal(0)
				ks.set(itemKey, index)
			}
			const scope = mountItem(itemKey, item, index)
			items.set(itemKey, scope)
			return scope.node
		}

		// A sparse move changes currentData, not disposal order. Only the
		// bounded set of moved/removed keys and their anchors use this lookup.
		function mountedIndex(id) {
			return Number.isNaN(id) ? mountKeys.findIndex(Number.isNaN) : mountKeys.indexOf(id)
		}

		function removeMounted(id) {
			if (!mountKeys) return items.get(id).destroy()
			const i = mountedIndex(id)
			const scope = items[i]
			if (i === 0) {
				mountKeys.shift()
				items.shift()
			} else if (i === items.length - 1) {
				mountKeys.pop()
				items.pop()
			} else {
				mountKeys.splice(i, 1)
				items.splice(i, 1)
			}
			// Both entries are already detached. Skip keyed map deletion.
			scope.destroy(true)
		}

		// Apply a single deletion to the private key list. On a mismatch, hand
		// the scanned prefix to the general diff without rereading any getters.
		function tryRemoveRange(before, data, key, rows) {
			const count = rows.length, drop = before.length - count
			let gap = count, offset = 0
			for (let i = 0; i < count; i++) {
				const row = data[i]
				const hole = row === undefined && !(i in data)
				const id = hole ? undefined : row[key]
				if (!hole) {
					rows[i] = row
					const prev = before[i + offset]
					if (id === prev || Object.is(id, prev)) continue
					if (!offset && id === before[i + drop]) {
						gap = i
						offset = drop
						continue
					}
				}
				const keys = before.slice(0, i + offset)
				if (offset) keys.splice(gap, drop)
				if (hole) keys.length++
				else keys[i] = id
				return keys
			}

			const removed = before.splice(gap, drop)
			if (mountKeys === before) {
				// Keep the rest owned if an earlier disposer throws.
				const scopes = items
				for (let i = gap; i < gap + drop; i++) scopes[i].destroy(true)
				scopes.splice(gap, drop)
			} else {
				for (const id of removed) removeMounted(id)
			}
		}

		function mountRange(keys, rows, changes) {
			const before = currentData
			// Appending preserves the entire prefix. A disjoint replacement
			// can release the whole old fragment before mounting the next one.
			let start = 0
			if (before.length) {
				if (keys.length > before.length && before.every((id, i) => id === keys[i] || Object.is(id, keys[i]))) {
					start = before.length
				} else if (changes) return false
			}
			// Repeated keys require the normal last-record-wins map before
			// any item methods run. A sparse append was already validated.
			const unique = !changes && !orderedKeys(keys) ? new Set(keys) : null
			if (unique && unique.size !== keys.length) return false
			if (before.length && !start) {
				if (unique) {
					if (before.some(id => unique.has(id))) return false
				} else {
					const first = keys[0], last = keys[keys.length - 1]
					const low = first < last ? first : last
					const high = first < last ? last : first
					for (const id of before) {
						if (typeof id !== typeof low || !(id < low || id > high)) return false
					}
				}
				_clear([])
			}
			currentData = keys
			mountKeys = start && mountKeys !== before ? mountKeys.concat(keys.slice(start)) : keys
			// The row snapshot is private. Reuse its consumed prefix for nodes.
			for (let i = start; i < keys.length; i++) {
				const scope = mountItem(keys[i], rows[i], 0)
				items.push(scope)
				rows[i - start] = scope.node
			}
			if (start) rows.length -= start
			R.appendNodes(fragment, rows)
			return true
		}

		// eslint-disable-next-line complexity
		watch(
			_capture(function () {
				/* eslint-disable max-depth */
				const data = read(entries)
				if (!data || !data.length) return clearRows()

				const oldData = currentData
				let previousRecords = null, changes
				// After a sparse edit, lists without record subscribers or getItem
				// use the mounted scopes as their complete key index.
				const unindexed = Array.isArray(items)
				let records = unindexed ? null : kv || items
				const sparse = keyed && oldData.length && (!records || records.size === oldData.length)
					&& Math.abs(data.length - oldData.length) <= sparseKeyLimit
				if (reactive || sparse || unindexed) {
					const key = read(track)
					let keys, rows = data
					if (reactive) {
						keys = oldData.length === data.length ? oldData : new Array(data.length)
						for (let i = 0; i < data.length; i++) {
							const id = data[i][key]
							if (keys === oldData) {
								if (id === oldData[i] || Object.is(id, oldData[i])) continue
								keys = oldData.slice(0, i)
							}
							keys[i] = id
						}
						if (keys === oldData) {
							for (let i = 0; i < keys.length; i++) kv.get(keys[i]).set(data[i])
							return
						}
					} else {
						// Read each entry and key once, even if we fall back to a full map.
						const count = data.length, drop = oldData.length - count
						rows = new Array(count)
						let i = 0
						if (unindexed && drop > 0 && (sparse || mountKeys === oldData)) {
							keys = tryRemoveRange(oldData, data, key, rows)
							if (!keys) return
							i = keys.length
							keys.length = count
						} else keys = new Array(count)

						// Equal-length edits may be isolated moves with stable anchors.
						let gap = unindexed && !drop ? count : -1, moves
						for (; i < count; i++) {
							const row = data[i]
							if (row === undefined && !(i in data)) {
								gap = -1
								continue
							}
							rows[i] = row
							const id = row[key]
							keys[i] = id
							if (gap >= 0 && id !== oldData[i] && !Object.is(id, oldData[i])) {
								if (gap === i - 1 || moves?.size === sparseKeyLimit) gap = -1
								else {
									if (!moves) moves = new Map()
									moves.set(oldData[i], i)
									gap = i
								}
							}
						}
						if (gap >= 0) {
							if (!moves) return
							// Every displaced key must return exactly once. The
							// unchanged right neighbors provide stable anchors.
							const positions = [...moves.values()]
							if (positions.every(i => moves.delete(keys[i]))) {
								changes = { removed: emptyArr, added: moves, positions }
							}
						}
					}
					if (sparse && !changes) changes = diffSparseKeys(oldData, keys, rows, records)
					if (unindexed && (!changes?.positions || changes.added.size)) {
						if (mountRange(keys, rows, changes)) return
						records = new Map()
						for (const scope of items) records.set(scope.key, scope)
						items = records
						mountKeys = null
					}
					previousRecords = records
					if (!changes) {
						const next = new Map()
						for (let i = 0; i < keys.length; i++) {
							const id = keys[i]
							if (reactive && next.has(id)) throw new TypeError('Reactive For items require unique keys')
							next.set(id, reactive ? kv.get(id) || signal(rows[i]) : rows[i])
						}
						kv = next
						if (kv.size !== keys.length) previousRecords = null
					} else if (!keepRecords) {
						kv = changes.added
					} else {
						for (const id of changes.removed) kv.delete(id)
						if (reactive) {
							for (const [id, row] of changes.added) kv.set(id, signal(row))
						} else {
							for (let i = 0; i < keys.length; i++) {
								if (kv.get(keys[i]) !== rows[i]) kv.set(keys[i], rows[i])
							}
						}
					}
					currentData = keys
					if (reactive && previousRecords.size) {
						const inserted = changes?.added.size && changes.added
						for (let i = 0; i < keys.length; i++) {
							const id = keys[i]
							if (!inserted || !inserted.has(id)) previousRecords.get(id)?.set(rows[i])
						}
					}
				} else if (keyed) {
					previousRecords = records
					kv = new Map()
					const key = read(track)
					currentData = data.map(function (i) {
						const itemKey = i[key]
						kv.set(itemKey, i)
						return itemKey
					})
					if (previousRecords.size !== oldData.length || kv.size !== currentData.length) previousRecords = null
				} else currentData = [...data]

				let appendStart = 0

				if (changes?.positions) {
					// The key scan already identified every changed position.
					// A pure deletion leaves no rows to move.
					for (const id of changes.removed) removeMounted(id)
					for (const i of changes.positions) {
						const node = getItemNode(currentData[i])
						if (i + 1 === currentData.length) R.appendNode(fragment, node)
						else R.insertBefore(node, getItemNode(currentData[i + 1]))
					}
					appendStart = currentData.length
				} else if (oldData.length) {
					const currentDataLength = currentData.length
					let obsoleteDataKeys
					if (changes) obsoleteDataKeys = changes.removed
					else if (previousRecords) {
						obsoleteDataKeys = emptyArr
						for (let i = 0; i < oldData.length; i++) {
							const id = oldData[i]
							if (kv.has(id)) continue
							if (obsoleteDataKeys === emptyArr) obsoleteDataKeys = []
							obsoleteDataKeys.push(id)
						}
					} else {
						obsoleteDataKeys = [...new Set([...currentData, ...oldData])].slice(currentDataLength)
					}

					if (obsoleteDataKeys.length === oldData.length) {
						_clear(new Map())
					} else {
						const obsoleteDataKeysLength = obsoleteDataKeys.length
						if (obsoleteDataKeysLength) {
							for (let i = 0; i < obsoleteDataKeysLength; i++) {
								items.get(obsoleteDataKeys[i]).destroy()
								removeFromArr(oldData, obsoleteDataKeys[i])
							}
						}

						// Unique keys already have a lookup table. Otherwise keep the
						// identity-based set difference for additions.
						const added = changes ? changes.added : previousRecords ? null : new Set(
							[...new Set([...oldData, ...currentData])].slice(oldData.length)
						)
						const hasNewRows = added ? added.size > 0 : oldData.length !== currentDataLength
						let cursor = 0, passes = 0
						let front, back
						while (oldData.length && cursor < currentDataLength) {
							let skipEnd = 0
							let frontStart = -1, backStart = -1
							if (front) front.length = back.length = 0
							const oldLength = oldData.length
							for (let oldCursor = 0; oldCursor < oldLength;) {
								const oldKey = oldData[oldCursor]
								const key = currentData[cursor]
								const fresh = hasNewRows && cursor < currentDataLength
									&& (added ? added.has(key) : !previousRecords.has(key))
								if (fresh || (cursor < currentDataLength && (oldKey === key || Object.is(oldKey, key)))) {
									if (backStart !== -1) {
										back.push(backStart, skipEnd)
										backStart = -1
										frontStart = cursor
									}
									if (fresh) R.insertBefore(getItemNode(key), getItemNode(oldKey))
									else oldCursor++
									cursor++
								} else {
									if (backStart === -1) {
										if (!back) { front = []; back = [] }
										if (frontStart !== -1) front.push(frontStart, cursor)
										backStart = skipEnd
									}
									// Skip a whole unmatched run. indexOf cannot find a
									// NaN key, so keep comparing those with Object.is.
									let end = oldCursor + 1
									if (!Number.isNaN(key)) {
										end = oldData.indexOf(key, end)
										if (end === -1) end = oldLength
									}
									if (skipEnd !== oldCursor) oldData.copyWithin(skipEnd, oldCursor, end)
									skipEnd += end - oldCursor
									oldCursor = end
								}
							}
							if (back) {
								if (backStart === -1) {
									if (frontStart !== -1) front.push(frontStart, cursor)
									back.push(skipEnd, skipEnd)
								} else back.push(backStart, skipEnd)

								for (let i = 0; i < front.length; i += 2) {
									const f0 = front[i], f1 = front[i + 1]
									const b0 = back[i], b1 = back[i + 1]
									if (f1 - f0 <= b1 - b0) {
										const anchor = getItemNode(oldData[b0])
										back[i + 2] = b0
										for (let j = f0; j < f1; j++) R.insertBefore(getItemNode(currentData[j]), anchor)
									} else if (back[i + 3] > b1) {
										const anchor = getItemNode(oldData[b1])
										for (let j = b0; j < b1; j++) R.insertBefore(getItemNode(oldData[j]), anchor)
										back[i + 2] = b0
									} else {
										const moved = new Array(b1 - b0)
										for (let j = b0; j < b1; j++) moved[j - b0] = getItemNode(oldData[j])
										R.appendNode(fragment, ...moved)
									}
								}
							}
							oldData.length = skipEnd
							if (previousRecords && !hasNewRows && ++passes === 3 && oldData.length >= 64) {
								// The indexed planner overwrites its map with positions.
								const positions = previousRecords === kv || previousRecords === items ? new Map() : previousRecords
								finishIndexedChunks(oldData, currentData, cursor, R, fragment, getItemNode, positions)
								cursor = currentDataLength
							}
						}
						appendStart = cursor
					}
				}

				if (appendStart < currentData.length) {
					const newData = currentData
					const newDataLength = newData.length - appendStart
					const newNodes = new Array(newDataLength)
					for (let i = 0; i < newDataLength; i++) {
						newNodes[i] = getItemNode(newData[i + appendStart])
					}
					R.appendNodes(fragment, newNodes)
				}

				if (changes && !keepRecords) kv = null
				flushKS()
			})
		)

		return fragment
	}
}
markStatic(For)

function If(props, trueBranch, falseBranch) {
	let { condition } = props
	if (Object.hasOwn(props, 'else')) {
		falseBranch = props.else
	}
	if (Object.hasOwn(props, 'true')) {
		condition = props.true
	}

	if (isSignal(condition)) {
		condition = condition.get.bind(condition)
	}

	if (typeof condition === 'function') {
		return Fn({ name: 'If' }, function () {
			if (condition()) {
				return trueBranch
			} else {
				return falseBranch
			}
		})
	}

	if (condition) return trueBranch
	return falseBranch
}
markStatic(If)

function _dynContainer(name, catchErr, ctx, props, ...children) {
	let current = null
	let renderFn = null

	return Fn(
		{ name, ctx },
		() => {
			const component = read(this)
			if (current === component) {
				return renderFn
			}

			if (component === undefined || component === null) {
				return (current = renderFn = null)
			}

			current = component
			renderFn = function (R) {
				if (!hotEnabled && typeof component === 'function' && !props.$ref) {
					return R.ensureElement(component(props, ...children))
				}
				return R.c(component, props, ...children)
			}

			return renderFn
		},
		catchErr
	)
}
function Dynamic({ is, current, ...props }, ...children) {
	if (current) {
		props.$ref = current
	}
	return _dynContainer.call(is, 'Dynamic', null, null, props, ...children)
}
markStatic(Dynamic)

let currentFutureList = null

// Internal, no document/.d.ts needed
// DON'T USE UNLESS YOU UNDERSTAND WHAT IT DOES
function _asyncContainer(name, fallback, catchErr, onLoad, suspensed, props, children) {
	const component = signal()
	let currentDispose = null
	let disposed = false
	let _resolve = null

	onDispose(function () {
		disposed = true
	})

	// `this` should and is guaranteed to be a Promise
	let resolvedFuture = this
	if (onLoad) {
		resolvedFuture = resolvedFuture.then(async function (val) {
			if (disposed) {
				return
			}
			await onLoad()
			return val
		})
	}

	resolvedFuture = resolvedFuture.then(
		capture(function (result) {
			if (disposed) {
				_resolve?.()
				return
			}
			currentDispose?.()
			currentDispose = watch(function () {
				component.set(read(result))
			})
		})
	)

	if (catchErr) {
		resolvedFuture = resolvedFuture.catch(
			capture(function (error) {
				if (disposed) {
					_resolve?.()
					return
				}
				currentDispose?.()
				currentDispose = watch(function () {
					const handler = read(catchErr)
					if (handler) {
						if (typeof handler === 'function') {
							component.set(handler({ ...props, error }, ...children))
						} else {
							component.set(handler)
						}
					}
				})
			})
		)
	}

	if (fallback) {
		nextTick(
			capture(function () {
				if (disposed || component.peek()) {
					_resolve?.()
					return
				}
				currentDispose?.()
				currentDispose = watch(function () {
					const handler = read(fallback)
					if (handler) {
						if (typeof handler === 'function') {
							component.set(function () {
								return handler({ ...props }, ...children)
							})
						} else {
							component.set(handler)
						}
					}
				})
			})
		)
	}

	if (!fallback && suspensed && currentFutureList) {
		let resolve = null
		let reject = null
		const promise = new Promise(function (r, j) {
			resolve = r
			reject = j
		})
		_resolve = resolve
		currentFutureList.push(resolvedFuture, promise)
		let currentFn = component.peek()
		let currentRender = null

		const _props = {
			...props,
			name: null,
			onLoad() {
				resolve()
			},
			catch(props) {
				const _handler = peek(catchErr)
				if (_handler) {
					const handled = _handler(props)
					resolve()
					return handled
				} else {
					reject(props.error)
				}
			}
		}

		return Fn({ name: isProduction ? null : `${name}(suspensed)` }, function () {
			const renderFn = component.get()
			if (currentFn === renderFn) {
				return currentRender
			}
			currentFn = renderFn
			return (currentRender = Suspense(_props, renderFn))
		})
	}

	return Fn({ name }, component.get.bind(component))
}

function Async(
	{ name = 'Async', future, fallback, catch: catchErr, onLoad, suspensed = true, ...props },
	then,
	now,
	handleErr
) {
	while (typeof future === 'function') {
		future = future()
	}
	future = (isThenable(future) ? future : Promise.resolve(future)).then(
		capture(function (result) {
			let lastResult = null
			let lastHandler = null
			return Fn({ name: 'Then' }, function () {
				if (!scopeValid()) {
					return
				}
				const handler = read(then)
				if (handler === lastHandler) {
					return lastResult
				}
				lastHandler = handler
				return (lastResult = handler?.({ ...props, result }))
			})
		})
	)
	return _asyncContainer.bind(future, name, fallback ?? now, catchErr ?? handleErr, onLoad, suspensed, props, emptyArr)
}
markStatic(Async)

function prepareSuspense(R, children) {
	const prevFutureList = currentFutureList
	currentFutureList = []
	try {
		const future = new Promise(function (resolve) {
			resolve(children.map(R.ensureElement))
		})
		return currentFutureList.length
			? Promise.all(currentFutureList).then(() => future)
			: future
	} finally {
		currentFutureList = prevFutureList
	}
}

function Suspense({ name = 'Suspense', fallback, catch: catchErr, onLoad, ...props }, ...children) {
	if (!children.length) {
		return
	}

	return function (R) {
		const future = prepareSuspense(R, children)
		return _asyncContainer.call(future, name, fallback, catchErr, onLoad, false, props, children)(R)
	}
}
markStatic(Suspense)

function Transition(
	{
		name = 'Transition',
		data,
		onLoad: userOnLoad,
		fallback,
		loading: userLoading,
		pending: userPending,
		catch: catchErr
	},
	then,
	now,
	handleErr
) {
	return function (R) {
		const loading = isSignal(userLoading) ? userLoading : signal(false)
		const pending = isSignal(userPending) ? userPending : signal(false)
		const currentElement = signal()
		data ??= Object.create(null)

		let current = null
		let candidate = null
		let initial = null
		let stopFallback = null
		let disposed = false

		onDispose(function () {
			disposed = true
			current = candidate = initial = null
			loading.set(false)
			pending.set(false)
		})

		function createState() {
			const entered = signal(false)
			return {
				__proto__: null,
				loading,
				pending,
				leaving: signal(false),
				entered,
				entering: entered.inverse(),
				data
			}
		}

		function commit(view, element) {
			const previous = current
			current = view
			currentElement.set(element)
			if (view !== initial) {
				initial = null
				stopFallback?.()
				stopFallback = null
			}
			if (previous !== view) previous?.scope?.destroy()
		}

		async function handoff(view, element) {
			const isFallback = view === initial
			if (!isFallback && candidate !== view) return
			if (!isFallback) loading.set(false)

			function swap() {
				if (view === current || view !== (isFallback ? initial : candidate)) return
				commit(view, element)
			}

			if (userOnLoad) {
				current?.state.leaving.set(true)
				await userOnLoad(view.state, !!current, function () {
					swap()
					return nextTick()
				})
			}
			swap()
		}

		async function load(view, future) {
			try {
				await handoff(view, await future)
			} catch (error) {
				if (candidate !== view) return
				const handler = peek(catchErr ?? handleErr)
				if (handler == null) throw error
				commit(view, typeof handler === 'function'
					? () => handler({ error, state: view.state })
					: handler)
			} finally {
				if (candidate === view) {
					candidate = null
					loading.set(false)
					pending.set(false)
				}
			}
		}

		// Each request owns both the synchronous child setup and its async
		// descendants. Only the selector's subscriptions renew on a rerun.
		const createView = freeze(function () {
			return new EffectScope()
		})
		watch(_capture(function () {
			if (candidate && candidate !== current) candidate.scope.destroy()
			if (current) current.state.leaving.set(false)

			const scope = createView()
			const state = scope._call(createState)
			const view = candidate = { scope, state }
			const future = new Promise(function (resolve) {
				resolve(scope._trackSetup(then, state))
			})

			loading.set(true)
			pending.set(true)
			load(view, scope._call(prepareSuspense, R, [future]))
		}))

		if (fallback) {
			nextTick(
				capture(function () {
					if (disposed || current) return
					stopFallback = watch(function () {
						const handler = read(fallback)
						initial = null
						if (!handler) return
						const state = createState()
						initial = { state }
						handoff(initial, typeof handler === 'function' ? handler.bind(null, state) : handler)
					})
				})
			)
		}

		return Fn({ name }, currentElement.get.bind(currentElement))
	}
}
markStatic(Transition)

function Render({ from }) {
	return Fn({ name: 'Render' }, function () {
		const instance = read(from)
		if (instance !== null && instance !== undefined) {
			return function (R) {
				return render(instance, R)
			}
		}
	})
}
markStatic(Render)

function ensureRenderElement(fn, R) {
	return R.ensureElement(fn(R))
}

function createRenderScope(fn, R) {
	const scope = new EffectScope()
	let result = null
	try {
		result = scope._call(ensureRenderElement, fn, R)
	} catch (error) {
		try {
			scope.destroy()
		} catch (cleanupError) {
			throw new AggregateError(
				[error, cleanupError],
				'Failed to clean up a component render scope after setup failed'
			)
		}
		throw error
	}
	return [result, scope.destroy]
}

function runComponentScope(ctx, fn, R) {
	const prevCtx = currentCtx
	const prevUserCtx = currentUserCtx
	currentCtx = ctx
	currentUserCtx = ctx.user
	try {
		return ctx._call(createRenderScope, fn, R)
	} finally {
		currentUserCtx = prevUserCtx
		currentCtx = prevCtx
	}
}

function initializeComponent(ctx, tpl, props, children) {
	let renderFn = tpl(props, ...children)
	if (isThenable(renderFn)) {
		const { fallback, catch: catchErr, onLoad, suspensed = true, ..._props } = props
		renderFn = _asyncContainer.call(renderFn, 'Future', fallback, catchErr, onLoad, suspensed, _props, children)
	}
	ctx.render = renderFn
}

function cleanupComponentScope() {
	if (this.self) this.self[KEY_CTX] = null
	this.render = null
	this.self = null
	this.user = rootUserCtx
}

class Component extends EffectScope {
	constructor(tpl, props, ...children) {
		super()
		const ctx = this
		ctx.cleanup = cleanupComponentScope
		ctx.render = null
		ctx.self = this
		ctx.user = currentUserCtx

		Object.defineProperty(this, KEY_CTX, {
			value: ctx,
			writable: true
		})

		const prevCtx = currentCtx
		currentCtx = ctx

		try {
			ctx._call(initializeComponent, ctx, tpl, props, children)
		} catch (error) {
			try {
				ctx.destroy()
			} catch (cleanupError) {
				throw new AggregateError(
					[error, cleanupError],
					'Failed to clean up a component scope after setup failed'
				)
			}
			throw error
		} finally {
			currentCtx = prevCtx
		}
	}
}
markStatic(Component)

const createComponent = (function () {
	function createComponentRaw(tpl, props, ...children) {
		if (isSignal(tpl)) {
			return new Component(
				_dynContainer.bind(tpl, 'Dynamic(signal)', null, null),
				props ?? Object.create(null),
				...children
			)
		}
		const { $ref, ..._props } = props ?? nullRefObject
		const component = new Component(tpl, _props, ...children)
		if ($ref) {
			if (isSignal($ref)) {
				$ref.set(component)
			} else if (typeof $ref === 'function') {
				$ref(component)
			} else if (!isProduction) {
				throw new Error(`Invalid $ref type: ${typeof $ref}`)
			}
		}
		return component
	}

	if (hotEnabled) {
		function makeDyn(tpl, handleErr) {
			return _dynContainer.bind(tpl, null, handleErr, tpl)
		}
		return enableHMR({ makeDyn, Component, createComponentRaw })
	}

	return createComponentRaw
})()

const contextSymbolMap = new WeakMap()
function createContext(defaultVal, name = 'Context') {
	const contextSymbol = Symbol(name)
	currentUserCtx[contextSymbol] = defaultVal
	function Context({ value }, ...children) {
		return function (R) {
			const prevCtx = currentUserCtx
			const shadowCtx = Object.create(prevCtx)

			shadowCtx[contextSymbol] = value
			currentUserCtx = shadowCtx

			try {
				if (isProduction) {
					return R.ensureElement(children)
				} else {
					const wrapper = R.createFragment(name)
					R.appendNode(wrapper, ...children.map(R.ensureElement))
					return wrapper
				}
			} finally {
				currentUserCtx = prevCtx
			}
		}
	}
	contextSymbolMap.set(Context, contextSymbol)
	markStatic(Context)
	return Context
}
function useContext(Context) {
	const contextSymbol = contextSymbolMap.get(Context)
	if (contextSymbol) {
		return currentUserCtx[contextSymbol]
	}
}

export {
	capture,
	snapshot,
	render,
	dispose,
	getCurrentSelf,
	lazy,
	memo,
	useMemo,
	keepAlive,
	useKeepAlive,
	Fn,
	For,
	If,
	Dynamic,
	Async,
	Suspense,
	Transition,
	Render,
	Component,
	createComponent,
	createContext,
	useContext,
	_asyncContainer
}
