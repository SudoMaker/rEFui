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

		onDispose(function (batch) {
			const disposeCurrent = currentDispose
			currentRender = currentDispose = null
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

						if (!errored && prevDispose) {
							prevDispose()
						}

						if (newResult !== undefined && newResult !== null) {
							R.appendNode(fragment, newResult)
							onDispose(_fnCleanup.bind(R.removeNode.bind(null, newResult)))
						} else {
							if (errored && prevDispose) {
								onDispose(prevDispose)
							}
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

function finishIndexedChunks(oldKeys, target, cursor, R, fragment, getItemNode, previousRecords) {
	const size = oldKeys.length
	const positions = previousRecords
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

function For({ name = 'For', entries, track, indexed, reactive, expose }, itemTemplate) {
	const keyed = track !== undefined && track !== null
	if (reactive && !keyed) throw new TypeError('Reactive For items require a track key')
	let currentData = []

	let kv = keyed && new Map()
	let ks = indexed && new Map()
	let nodeCache = new Map()
	let disposers = new Map()
	let renderedFragment = null
	let renderedRenderer = null
	let cleared = false

	function _clear(batch) {
		try {
			if (disposers.size && renderedFragment) {
				cleared = renderedRenderer.clearFragment(renderedFragment)
			}
			for (const _dispose of disposers.values()) _dispose(batch)
			nodeCache = new Map()
			disposers = new Map()
			if (ks) ks = new Map()
		} finally {
			cleared = false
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
		_clear(true)
		if (kv) kv = new Map()
		currentData = []
	}

	function _disposeMount(fragment) {
		if (renderedFragment !== fragment) return
		clearRows()
		renderedFragment = null
		renderedRenderer = null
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
			clearRows()
			if (entries.peek()?.length) entries.set([])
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

		function getItemNode(itemKey) {
			let node = nodeCache.get(itemKey)
			if (!node) {
				const item = kv ? kv.get(itemKey) : itemKey
				let idxSig = ks ? ks.get(itemKey) : 0
				if (ks && !idxSig) {
					idxSig = signal(0)
					ks.set(itemKey, idxSig)
				}
				const dispose = collectDisposers(
					function () {
						node = R.ensureElement(itemTemplate({ item, index: idxSig })) || R.createAnchor()
						nodeCache.set(itemKey, node)
					},
					function (batch) {
						if (cleared) {
							return
						}

						if (!batch) {
							nodeCache.delete(itemKey)
							disposers.delete(itemKey)
							if (ks) ks.delete(itemKey)
							if (kv) kv.delete(itemKey)
						}
						R.removeNode(node)
					},
					[],
					null
				)
				disposers.set(itemKey, dispose)
			}
			return node
		}

		// eslint-disable-next-line complexity
		watch(
			_capture(function () {
				/* eslint-disable max-depth */
				const data = read(entries)
				if (!data || !data.length) return clearRows()

				let oldData = currentData
				let previousRecords = null
				let hasNewRows = false
				if (reactive) {
					const key = read(track)
					let keys = oldData.length === data.length ? oldData : new Array(data.length)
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
					const next = new Map()
					for (let i = 0; i < keys.length; i++) {
						const id = keys[i]
						if (next.has(id)) throw new TypeError('Reactive For items require unique keys')
						const retained = kv.get(id)
						if (!retained) hasNewRows = true
						next.set(id, retained || signal(data[i]))
					}
					const previous = previousRecords = kv
					kv = next
					currentData = keys
					if (previous.size) {
						for (let i = 0; i < keys.length; i++) previous.get(keys[i])?.set(data[i])
					}
				} else if (keyed) {
					kv = new Map()
					const key = read(track)
					currentData = data.map(function (i) {
						const itemKey = i[key]
						kv.set(itemKey, i)
						return itemKey
					})
				} else currentData = [...data]

				let newData = null
				let appendStart = 0

				if (oldData.length) {
					const currentDataLength = currentData.length
					let obsoleteDataKeys
					if (previousRecords) {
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
						_clear(true)
						newData = currentData
					} else {
						const obsoleteDataKeysLength = obsoleteDataKeys.length
						if (obsoleteDataKeysLength) {
							for (let i = 0; i < obsoleteDataKeysLength; i++) {
								disposers.get(obsoleteDataKeys[i])()
								removeFromArr(oldData, obsoleteDataKeys[i])
							}
						}

						if (previousRecords) {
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
									const fresh = hasNewRows && cursor < currentDataLength && !previousRecords.has(key)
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
										oldData[skipEnd++] = oldKey
										oldCursor++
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
								if (!hasNewRows && ++passes === 3 && oldData.length >= 64) {
									finishIndexedChunks(oldData, currentData, cursor, R, fragment, getItemNode, previousRecords)
									cursor = currentDataLength
								}
							}
							if (cursor < currentDataLength) {
								newData = currentData
								appendStart = cursor
							}
						} else {
							const newDataKeys = new Set(
								[...new Set([...oldData, ...currentData])].slice(oldData.length)
							)
							const hasNewKeys = !!newDataKeys.size
							let newDataCursor = 0

							while (newDataCursor < currentDataLength) {
								if (!oldData.length) {
									if (newDataCursor) newData = currentData.slice(newDataCursor)
									break
								}

								const frontSet = []
								const backSet = []

								let frontChunk = []
								let backChunk = []

								let prevChunk = frontChunk

								let oldDataCursor = 0
								let oldItemKey = oldData[0]

								let newItemKey = currentData[newDataCursor]

								const oldDataLength = oldData.length
								while (oldDataCursor < oldDataLength) {
									const isNewKey = hasNewKeys && newDataKeys.has(newItemKey)
									if (isNewKey || oldItemKey === newItemKey || Object.is(oldItemKey, newItemKey)) {
										if (prevChunk !== frontChunk) {
											backSet.push(backChunk)
											backChunk = []
											prevChunk = frontChunk
										}

										frontChunk.push(newItemKey)

										if (isNewKey) {
											R.insertBefore(getItemNode(newItemKey), getItemNode(oldItemKey))
										} else {
											oldDataCursor += 1
											oldItemKey = oldData[oldDataCursor]
										}
										newDataCursor += 1
										newItemKey = currentData[newDataCursor]
									} else {
										if (prevChunk !== backChunk) {
											frontSet.push(frontChunk)
											frontChunk = []
											prevChunk = backChunk
										}
										backChunk.push(oldItemKey)
										oldDataCursor += 1
										oldItemKey = oldData[oldDataCursor]
									}
								}

								if (prevChunk === frontChunk) {
									frontSet.push(frontChunk)
								}

								backSet.push(backChunk)
								frontSet.shift()

								const frontSetLength = frontSet.length
								for (let i = 0; i < frontSetLength; i++) {
									const fChunk = frontSet[i]
									const bChunk = backSet[i]

									if (fChunk.length <= bChunk.length) {
										const beforeAnchor = getItemNode(bChunk[0])
										backSet[i + 1] = bChunk.concat(backSet[i + 1])
										bChunk.length = 0

										const fChunkLength = fChunk.length
										for (let j = 0; j < fChunkLength; j++) {
											R.insertBefore(getItemNode(fChunk[j]), beforeAnchor)
										}
									} else if (backSet[i + 1].length) {
										const beforeAnchor = getItemNode(backSet[i + 1][0])

										const bChunkLength = bChunk.length
										for (let j = 0; j < bChunkLength; j++) {
											R.insertBefore(getItemNode(bChunk[j]), beforeAnchor)
										}

										backSet[i + 1] = bChunk.concat(backSet[i + 1])
										bChunk.length = 0
									} else {
										R.appendNode(fragment, ...bChunk.map(getItemNode))
									}
								}

								oldData = [].concat(...backSet)
							}
						}
					}
				} else {
					newData = currentData
				}

				if (newData) {
					const newDataLength = newData.length - appendStart
					const newNodes = new Array(newDataLength)
					for (let i = 0; i < newDataLength; i++) {
						newNodes[i] = getItemNode(newData[i + appendStart])
					}
					R.appendNode(fragment, ...newNodes)
				}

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

function Suspense({ name = 'Suspense', fallback, catch: catchErr, onLoad, ...props }, ...children) {
	if (!children.length) {
		return
	}

	return function (R) {
		const prevFutureList = currentFutureList
		currentFutureList = []

		const future = new Promise(function (resolve) {
			resolve(children.map(R.ensureElement))
		})

		const _future = currentFutureList.length
			? Promise.all(currentFutureList).then(function () {
					return future
				})
			: future

		const result = _asyncContainer.call(_future, name, fallback, catchErr, onLoad, false, props, children)(R)

		currentFutureList = prevFutureList
		return result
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

		let currentState = null

		let disposed = false
		let currentDispose = null
		let pendingDispose = null
		let pendingElement = null

		onDispose(function () {
			disposed = true
			if (pendingDispose) {
				pendingDispose()
				pendingDispose = null
				pendingElement = null
				pending.set(false)
			}
			if (currentDispose) {
				currentDispose()
				currentDispose = null
			}
			currentState = null
		})

		function createState() {
			const leaving = signal(false)
			const entered = signal(false)
			const entering = entered.inverse()

			return {
				__proto__: null,
				loading,
				pending,
				leaving,
				entered,
				entering,
				data
			}
		}

		async function _onLoad(_pendingElement, state) {
			if (disposed) {
				return
			}

			if (userOnLoad) {
				if (currentState && currentElement.peek()) {
					currentState.leaving.set(true)
				}
				let swapped = false
				function swap() {
					if (swapped) {
						return
					}
					currentElement.set(_pendingElement)
					swapped = true
					return nextTick()
				}
				await userOnLoad(state, !!currentState, swap)
				currentState = state
				if (swapped) {
					return
				}
			}

			currentElement.set(_pendingElement)
		}

		watch(function () {
			const state = createState()

			const future = new Promise(function (resolve) {
				resolve(then(state))
			})

			let _dispose = null
			let _element = null

			if (pendingDispose) {
				pendingDispose()
				pendingDispose = null
			}

			async function onLoad() {
				if (_element !== pendingElement) {
					_dispose()
					return
				}

				loading.set(false)
				await _onLoad(pendingElement, state)

				if (_dispose !== pendingDispose) {
					_dispose()
					return
				}

				pending.set(false)

				currentDispose?.()
				currentDispose = pendingDispose
				pendingDispose = null
				pendingElement = null
			}

			pendingDispose = _dispose = collectDisposers(function () {
				pendingElement = _element = Suspense(
					{ name: 'TransitionContainer', onLoad, catch: catchErr ?? handleErr, state },
					function () {
						return future
					}
				)(R)
			})

			loading.set(true)
			pending.set(true)
		})

		if (fallback) {
			nextTick(
				capture(function () {
					if (disposed || currentElement.peek()) {
						return
					}
					currentDispose = watch(function () {
						const handler = read(fallback)
						if (handler) {
							const state = createState()
							if (typeof handler === 'function') {
								_onLoad(handler.bind(null, state), state)
							} else {
								_onLoad(handler, state)
							}
						}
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
