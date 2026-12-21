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

import { nop, removeFromArr } from 'refui/utils'
import { isProduction } from 'refui/constants'

let ticking = false
let currentScope = null
let currentResolve = null
let currentTick = null

let signalQueue = []
let effectQueue = []

const SIGNAL_STATE = Symbol(isProduction ? '' : 'signalState')

const SIGNAL_VALUE = 0
const SIGNAL_COMPUTE = 1
const SIGNAL_EFFECTS = 2
const SIGNAL_SCOPE = 3

const SCOPE_ACTIVE = 1
const SCOPE_VALID = 2
const SCOPE_PURE = 4
const SCOPE_CLEANUP_RESULT = 8
const SCOPE_SCHEDULED = 16
const SCOPE_PENDING = 32
const SCOPE_RUNNING = 64
const SCOPE_UNTRACKED = 128
const SCOPE_INLINE_BINDINGS = 256

// Scheduler part

function scheduleEffect(scope) {
	const flags = scope?.flags ?? 0
	if (!(flags & SCOPE_ACTIVE) || !scope.effect) return
	if (flags & SCOPE_RUNNING) {
		scope.flags = flags | SCOPE_PENDING
		return
	}
	if (flags & SCOPE_SCHEDULED) return
	scope.flags = flags | SCOPE_SCHEDULED
	const queue = flags & SCOPE_PURE ? signalQueue : effectQueue
	queue.push(scope)
	return queue.length
}

function flushRunQueue(queue) {
	const queueLength = queue.length
	let errors
	for (let i = 0; i < queueLength; i++) {
		const scope = queue[i]
		try {
			if (scope.flags & SCOPE_SCHEDULED) scope._run()
		} catch (error) {
			error = terminateFailedScope(scope, error)
			if (errors) errors.push(error)
			else errors = [error]
		}
	}
	return errors
}
function appendErrors(target, errors) {
	if (!errors) return target
	if (target) target.push(...errors)
	else target = errors
	return target
}
function throwErrors(errors, message) {
	if (!errors?.length) return
	if (errors.length === 1) throw errors[0]
	throw new AggregateError(errors, message)
}
function preserveQueueRemainder(queue, position) {
	const pending = effectQueue
	effectQueue = queue.slice(position)
	if (pending.length) effectQueue.push(...pending)
}
function flushEffectRunQueue(queue) {
	const queueLength = queue.length
	let errors
	for (let i = 0; i < queueLength; i++) {
		const scope = queue[i]
		try {
			if (scope.flags & SCOPE_SCHEDULED) scope._run()
		} catch (error) {
			error = terminateFailedScope(scope, error)
			if (errors) errors.push(error)
			else errors = [error]
		}
		if (signalQueue.length) {
			if (i + 1 < queueLength) preserveQueueRemainder(queue, i + 1)
			break
		}
	}
	return errors
}
function flushQueues(errors) {
	if (signalQueue.length || effectQueue.length) {
		while (signalQueue.length) {
			const queue = signalQueue
			signalQueue = []
			errors = appendErrors(errors, flushRunQueue(queue))
		}
		while (effectQueue.length) {
			const queue = effectQueue
			effectQueue = []
			errors = appendErrors(errors, flushEffectRunQueue(queue))
			if (signalQueue.length) break
		}

		if (signalQueue.length || effectQueue.length) {
			return Promise.resolve().then(function() {
				return flushQueues(errors)
			})
		}
	}
	throwErrors(errors, 'Multiple reactive effects failed')
}


function tickHandler(resolve) {
	currentResolve = resolve
}
// null starts a fresh tick. false keeps an exposed tick unbatched.
let pendingWrites
function resetTick() {
	pendingWrites = null
	ticking = false
	currentTick = new Promise(tickHandler).then(flushQueues)
	void currentTick.then(resetTick, resetTick)
}
function _tick() {
	currentResolve()
	return currentTick
}
function tick() {
	// Once the promise escapes, callers may register reactions between any
	// two writes, including through a previously saved reference.
	pendingWrites = false
	return requestTick()
}
function requestTick() {
	if (!ticking) {
		ticking = true
		currentResolve()
		currentTick = currentTick.finally(_tick)
	}
	return currentTick
}
// Keep the promise handlers out of the hot path for subsequent writes.
function startWriteBatch(apply, node, value) {
	const nodes = [node]
	if (pendingWrites !== false) pendingWrites = { apply, nodes, value }
	function flush() {
		let errors
		for (let i = 0; i < nodes.length; i++) {
			try {
				apply(nodes[i], value)
			} catch (error) {
				if (errors) errors.push(error)
				else errors = [error]
			}
		}
		throwErrors(errors, 'Multiple renderer writes failed')
	}
	requestTick().then(flush, flush)
}
function nextTick(cb, ...args) {
	if (args.length) {
		cb = cb.bind(null, ...args)
	}
	return tick().finally(cb)
}

// Signal part

function getCurrentOwner() {
	return currentScope
}

function scopeValid(scope = getCurrentOwner()) {
	return !scope
		|| (scope.flags & (SCOPE_ACTIVE | SCOPE_VALID)) === (SCOPE_ACTIVE | SCOPE_VALID)
}

function scopeLive(scope) {
	return !!scope?.effect && scopeValid(scope)
}

function pure(cb) {
	cb._pure = true
	return cb
}

function isPure(cb) {
	return !!cb._pure
}

// Only live, internally allocated stores may compact their trailing slots.
// Keep ownership on the array instead of maintaining a WeakSet per runtime.
// Checking identity also keeps a copied array from inheriting ownership.
const privateStore = Symbol()

function disposeStore(disposers, batch = true, bindings) {
	if (!disposers && !bindings) return
	const count = disposers?.length ?? 0
	// The owner has detached this store. Revoke compaction before callbacks
	// can retire siblings, so the snapshot stays valid even in nested cleanup.
	const owned = disposers && disposers[privateStore] === disposers
	if (owned) disposers[privateStore] = null
	let errors
	if (bindings?.firstBinding) {
		const first = bindings.firstBinding, second = bindings.secondBinding
		bindings.firstBinding = bindings.secondBinding = null
		try {
			first.destroy(batch)
		} catch (error) {
			errors = [error]
		}
		try {
			second?.destroy(batch)
		} catch (error) {
			errors = appendErrors(errors, [error])
		}
	}
	for (let i = 0; i < count; i++) {
		try {
			if (owned && typeof disposers[i] !== 'function') disposers[i].destroy(batch)
			else disposers[i](batch)
		} catch (error) {
			if (errors) errors.push(error)
			else errors = [error]
		}
	}
	throwErrors(errors, 'Multiple disposers failed')
}

function getCurrentDisposers() {
	const owner = currentScope
	if (!owner
		|| (owner.flags & (SCOPE_ACTIVE | SCOPE_VALID)) !== (SCOPE_ACTIVE | SCOPE_VALID)) return
	if (!owner.disposers) {
		owner.disposers = []
		owner.disposers[privateStore] = owner.disposers
	}
	return owner.disposers
}

// Private setup scopes can keep their first two renderer records directly.
// Once a callback or a third record needs the ordered store, all later
// registrations must follow it, even if some callbacks retire early.
function inlineOwner() {
	const owner = currentScope
	if (owner && (owner.flags & SCOPE_INLINE_BINDINGS) && !owner.disposers && !owner.secondBinding) return owner
}

function retainBinding(owner, record) {
	if (owner.firstBinding) owner.secondBinding = record
	else owner.firstBinding = record
}

/** Retire a child without retaining trailing no-op slots in a live owner. */
function retireOwnerDisposer(store, disposer) {
	const pos = store.indexOf(disposer)
	if (pos === -1) return
	store[pos] = nop
	const last = store.length - 1
	if (pos < last - 1 || store[privateStore] !== store) return
	let end = pos
	while (end && store[end - 1] === nop) end--
	if (pos === last - 1) store[end++] = store[last]
	store.length = end
}

function terminateFailedScope(scope, error) {
	try {
		scope.destroy()
	} catch (cleanupError) {
		return new AggregateError(
			[error, cleanupError],
			'Failed to clean up an effect after execution failed'
		)
	}
	return error
}

// Internal owners can hold a scope directly. Only independently callable
// disposers need a bound function pointing back to their scope.
class Scope {
	constructor(effect, cleanupResult, sources, cleanup, disposers = null) {
		let flags = SCOPE_ACTIVE | (scopeValid() ? SCOPE_VALID : 0)
		if (effect) {
			flags |= (isPure(effect) ? SCOPE_PURE : 0)
				| (cleanupResult ? SCOPE_CLEANUP_RESULT : 0)
			this.effect = effect
		} else if (cleanup) this.cleanup = cleanup
		this.flags = flags
		this.disposers = disposers
		if (sources) this.sources = sources
	}

	_cleanupEffect() {
		const owner = currentScope
		const wasUntracked = owner?.flags & SCOPE_UNTRACKED
		if (owner && !wasUntracked) owner.flags |= SCOPE_UNTRACKED
		const disposers = this.disposers
		const dispose = this.dispose
		this.disposers = null
		if (dispose) this.dispose = null
		let errors
		try {
			disposeStore(disposers)
		} catch (error) {
			errors = error instanceof AggregateError ? [...error.errors] : [error]
		}
		try {
			dispose?.()
		} catch (error) {
			if (errors) errors.push(error)
			else errors = [error]
		}
		try {
			throwErrors(errors, 'Multiple effect cleanups failed')
		} finally {
			if (owner && !wasUntracked) owner.flags &= ~SCOPE_UNTRACKED
		}
	}

	_call(fn, ...args) {
		return this._invoke(fn, args)
	}

	// A retained view owns setup and captures, but the enclosing selector
	// must be notified of synchronous reads even after the view is replaced.
	_trackSetup(fn, props) {
		this.tracker = currentScope
		try {
			return this._invoke(fn, null, props)
		} finally {
			this.tracker = null
		}
	}

	_invoke(fn, args, props) {
		const prevScope = currentScope
		currentScope = scopeValid(prevScope) ? this : prevScope
		try {
			if (args) return fn(...args)
			return props === undefined ? fn() : fn(props)
		} finally {
			currentScope = prevScope
		}
	}

	// Setup is either a zero-argument collector or a row with its props.
	// Avoid building and spreading two argument arrays per mounted row.
	_setup(fn, props) {
		try {
			return this._invoke(fn, null, props)
		} catch (error) {
			this.cleanup = null
			try {
				this.destroy()
			} catch (cleanupError) {
				throw new AggregateError(
					[error, cleanupError],
					'Failed to clean up a disposer scope after setup failed'
				)
			}
			throw error
		}
	}

	run() {
		try {
			return this._run()
		} catch (error) {
			throw terminateFailedScope(this, error)
		}
	}

	_run() {
		let flags = this.flags & ~SCOPE_SCHEDULED
		this.flags = flags
		if ((flags & (SCOPE_ACTIVE | SCOPE_VALID)) !== (SCOPE_ACTIVE | SCOPE_VALID) || !this.effect) return
		if (flags & SCOPE_RUNNING) {
			this.flags = flags | SCOPE_PENDING
			return
		}

		const prevScope = currentScope
		this.flags = flags | SCOPE_RUNNING
		currentScope = this
		try {
			if (this.disposers || this.dispose) this._cleanupEffect()
			if (!(this.flags & SCOPE_ACTIVE)) return
			if (isSignal(this.sources)) {
				subscribeSignal(this.sources, this)
			} else if (this.sources) {
				const sourceCount = this.sources.length
				for (let i = 0; i < sourceCount; i++) {
					subscribeSignal(this.sources[i], this)
				}
			}
			const dispose = this.effect()
			if ((this.flags & SCOPE_CLEANUP_RESULT) && typeof dispose === 'function') {
				if (this.flags & SCOPE_ACTIVE) this.dispose = dispose
				else dispose()
			}
		} finally {
			currentScope = prevScope
			flags = this.flags & ~SCOPE_RUNNING
			this.flags = flags
			if ((flags & (SCOPE_PENDING | SCOPE_ACTIVE)) === (SCOPE_PENDING | SCOPE_ACTIVE)) {
				this.flags = flags & ~SCOPE_PENDING
				scheduleEffect(this)
			}
		}
	}

	destroy(batch) {
		const flags = this.flags
		if (!(flags & SCOPE_ACTIVE)) return
		this.flags = 0
		const ownerDisposers = this.ownerDisposers
		const effect = this.effect
		let trackedOwner
		try {
			// _cleanupEffect suppresses tracking for its callbacks. Bindings
			// without children or callbacks only need the release below.
			if (effect) {
				if (this.disposers || this.dispose) this._cleanupEffect()
				return
			}
			if (currentScope && !(currentScope.flags & SCOPE_UNTRACKED)) {
				trackedOwner = currentScope
				trackedOwner.flags |= SCOPE_UNTRACKED
			}
			const cleanup = this.cleanup
			const disposers = this.disposers
			if (cleanup) this.cleanup = null
			this.disposers = null
			let errors
			try {
				cleanup?.call(this, batch)
			} catch (error) {
				errors = [error]
			}
			try {
				disposeStore(disposers, true, flags & SCOPE_INLINE_BINDINGS ? this : null)
			} catch (error) {
				const cleanupErrors = error instanceof AggregateError ? error.errors : [error]
				errors = appendErrors(errors, cleanupErrors)
			}
			if (errors) throwErrors(errors, 'Multiple scope cleanups failed')
		} finally {
			if (effect) {
				this.effect = null
				if (this.sources) this.sources = null
				if (this._target) this._target = null
			} else if (trackedOwner) trackedOwner.flags &= ~SCOPE_UNTRACKED
			if (ownerDisposers && !batch) {
				retireOwnerDisposer(ownerDisposers, this instanceof EffectScope ? this.destroy : this)
			}
			if (ownerDisposers) this.ownerDisposers = null
		}
	}
}

class EffectScope extends Scope {
	constructor(
		effect,
		cleanupResult = true,
		ownerDisposers = getCurrentDisposers(),
		sources = null,
		cleanup,
		disposers = null
	) {
		super(effect, cleanupResult, sources, cleanup, disposers)
		this.destroy = super.destroy.bind(this)
		if ((this.flags & SCOPE_VALID) && ownerDisposers) {
			this.ownerDisposers = ownerDisposers
			ownerDisposers.push(this.destroy)
		}
	}

	// Consecutive writes with the same callback and value can share a
	// reaction. Keep every target in order, including repeated targets.
	static _write(apply, node, value) {
		if (pendingWrites && pendingWrites.apply === apply && pendingWrites.value === value) {
			pendingWrites.nodes.push(node)
			return
		}
		startWriteBatch(apply, node, value)
	}

	static _owned(cleanup) {
		const scope = new Scope(null, false, null, cleanup)
		if (scope.flags & SCOPE_VALID) scope.flags |= SCOPE_INLINE_BINDINGS
		return scope
	}

	// Internal owners can release a record directly. Caller-provided stores
	// still need independently callable, single-use disposers.
	static _retain(record, store) {
		if (store === undefined) {
			const owner = inlineOwner()
			if (owner) return retainBinding(owner, record)
			store = getCurrentDisposers()
		}
		if (!store) return
		if (store[privateStore] === store) store.push(record)
		else _onDispose(record.destroy.bind(record), store)
	}

	// A renderer can reuse the same effect across nodes. It reads the
	// explicit source and target from its scope when scheduled.
	static _bind(source, target, effect) {
		const owner = inlineOwner()
		const store = !owner && getCurrentDisposers()
		let scope
		if (store && store[privateStore] !== store) {
			scope = new EffectScope(effect, false, store, source)
		} else {
			scope = new Scope(effect, false, source)
			if (owner) retainBinding(owner, scope)
			else if (store) {
				scope.ownerDisposers = store
				store.push(scope)
			}
		}
		scope.flags |= SCOPE_UNTRACKED
		scope._target = target
		scope.run()
	}
}

function collectDisposers(fn, cleanup, disposers = [], ownerDisposers = getCurrentDisposers()) {
	const scope = new EffectScope(null, false, ownerDisposers, null, cleanup, disposers)
	scope._setup(fn)
	return scope.destroy
}

function _onDispose(cb, disposers) {
	function cleanup(batch) {
		if (!cb) return
		const current = cb
		cb = null
		current(batch)
	}
	disposers.push(cleanup)
	return cleanup
}

function onDispose(cb) {
	if (!isProduction && typeof cb !== 'function') {
		const owner = getCurrentOwner()
		if (owner && scopeValid(owner)) {
			throw new TypeError(`Callback must be a function but got ${Object.prototype.toString.call(cb)}`)
		}
	}
	const disposers = getCurrentDisposers()
	if (disposers) {
		return _onDispose(cb, disposers)
	}
	return cb
}

function createEffectScope(effect, cleanupResult) {
	const scope = new EffectScope(effect, cleanupResult)
	scope.run()
	return scope
}

function createEffect(effect, cleanupResult) {
	return createEffectScope(effect, cleanupResult).destroy
}

function useEffect(effect, ...args) {
	return createEffect(effect.bind(null, ...args), true)
}

function _frozen(scope, untracked, ...args) {
	const prevScope = currentScope
	currentScope = scope
	const restoreTracking = untracked && scope && !(scope.flags & SCOPE_UNTRACKED)
	if (restoreTracking) scope.flags |= SCOPE_UNTRACKED

	try {
		return this(...args)
	} finally {
		if (restoreTracking) scope.flags &= ~SCOPE_UNTRACKED
		currentScope = prevScope
	}
}
function freeze(fn) {
	return _frozen.bind(fn, currentScope, !!(currentScope?.flags & SCOPE_UNTRACKED))
}

const untrack = freeze(function(fn, ...args) {
	return fn(...args)
})

function subscribeSignal(sig, scope) {
	if (!scopeLive(scope)) return
	const state = sig[SIGNAL_STATE]
	const effects = state[SIGNAL_EFFECTS]
	if (!effects) {
		state[SIGNAL_EFFECTS] = scope
	} else if (effects instanceof Set) {
		if (effects.size >= 64 && (effects.size & (effects.size - 1)) === 0) {
			for (const effect of effects) {
				if (!scopeLive(effect)) effects.delete(effect)
			}
		}
		effects.add(scope)
	} else if (effects !== scope) {
		if (scopeLive(effects)) state[SIGNAL_EFFECTS] = new Set([effects, scope])
		else state[SIGNAL_EFFECTS] = scope
	}
}

function trackSignal(sig) {
	if (currentScope && !(currentScope.flags & SCOPE_UNTRACKED)) {
		if (currentScope.effect) subscribeSignal(sig, currentScope)
		else if (currentScope.tracker) subscribeSignal(sig, currentScope.tracker)
	}
}

function triggerSignal(sig) {
	const state = sig[SIGNAL_STATE]
	const effects = state[SIGNAL_EFFECTS]
	if (effects) {
		state[SIGNAL_EFFECTS] = null
		if (effects instanceof Set) {
			for (const scope of effects) scheduleEffect(scope)
		} else scheduleEffect(effects)
	}
	requestTick()
}

function signalConnected(sig) {
	const state = sig[SIGNAL_STATE]
	const effects = state[SIGNAL_EFFECTS]
	if (!effects) return false
	if (!(effects instanceof Set)) {
		if (scopeLive(effects)) return true
		state[SIGNAL_EFFECTS] = null
		return false
	}
	for (const scope of effects) {
		if (!scopeLive(scope)) effects.delete(scope)
	}
	if (!effects.size) {
		state[SIGNAL_EFFECTS] = null
		return false
	}
	if (effects.size === 1) state[SIGNAL_EFFECTS] = effects.values().next().value
	return true
}

function setSignal(sig, val) {
	const state = sig[SIGNAL_STATE]
	const compute = state[SIGNAL_COMPUTE]
	const newValue = read(val)
	const nextValue = compute ? peek(compute(newValue)) : newValue
	if (state[SIGNAL_VALUE] !== nextValue) {
		state[SIGNAL_VALUE] = nextValue
		triggerSignal(sig)
	}
}

const Signal = class {
	constructor(value, compute) {
		if (!isProduction && new.target !== Signal) {
			throw new Error('Signal must not be extended!')
		}

		Object.defineProperty(this, SIGNAL_STATE, { value: [value, compute, null] })

		if (compute) {
			this[SIGNAL_STATE][SIGNAL_SCOPE] = createEffectScope(
				pure(setSignal.bind(null, this, value)),
				false
			)
		} else if (isSignal(value)) {
			value.connect(pure(setSignal.bind(null, this, value)))
		}
	}

	static ensure(val) {
		if (isSignal(val)) {
			return val
		}
		return signal(val)
	}

	static ensureAll(...vals) {
		return vals.map(this.ensure)
	}

	get value() {
		return this.get()
	}

	set value(val) {
		this.set(val)
	}

	get connected() {
		return signalConnected(this)
	}

	touch() {
		trackSignal(this)
	}

	get() {
		trackSignal(this)
		return this[SIGNAL_STATE][SIGNAL_VALUE]
	}

	set(val) {
		setSignal(this, val)
	}

	peek() {
		return this[SIGNAL_STATE][SIGNAL_VALUE]
	}

	poke(val) {
		this[SIGNAL_STATE][SIGNAL_VALUE] = val
	}

	trigger() {
		triggerSignal(this)
	}

	refresh() {
		this[SIGNAL_STATE][SIGNAL_SCOPE]?.run()
	}

	connect(effect, runImmediate = true) {
		return connect(this, effect, runImmediate)
	}

	hasValue() {
		const val = this.get()
		return val !== undefined && val !== null
	}

	inverse() {
		return signal(this, function(i) {
			return !i
		})
	}

	nullishThen(val) {
		return signal(this, function(i) {
			const _val = read(val)
			return (i === undefined || i === null) ? _val : i
		})
	}

	choose(trueVal, falseVal) {
		return signal(this, function(i) {
			const _trueVal = read(trueVal)
			const _falseVal = read(falseVal)
			return i ? trueVal : falseVal
		})
	}

	select(options) {
		return signal(this, function (i) {
			const _options = read(options)
			return Reflect.get(_options, i)
		})
	}

	and(val) {
		return signal(this, function(i) {
			const _val = read(val)
			return i && _val
		})
	}

	andNot(val) {
		return signal(this, function(i) {
			const _val = read(val)
			return i && !_val
		})
	}

	andOr(andVal, orVal) {
		return signal(this, function(i) {
			const _andVal = read(andVal)
			const _orVal = read(orVal)
			return i && _andVal || orVal
		})
	}

	inverseAnd(val) {
		return signal(this, function(i) {
			const _val = read(val)
			return !i && _val
		})
	}

	inverseAndNot(val) {
		return signal(this, function(i) {
			const _val = read(val)
			return !i && !_val
		})
	}

	inverseAndOr(andVal, orVal) {
		return signal(this, function(i) {
			const _andVal = read(andVal)
			const _orVal = read(orVal)
			return !i && _andVal || orVal
		})
	}

	or(val) {
		return signal(this, function(i) {
			const _val = read(val)
			return i || _val
		})
	}

	orNot(val) {
		return signal(this, function(i) {
			const _val = read(val)
			return i || !_val
		})
	}

	inverseOr(val) {
		return signal(this, function(i) {
			const _val = read(val)
			return !i || _val
		})
	}

	inverseOrNot(val) {
		return signal(this, function(i) {
			const _val = read(val)
			return !i || !_val
		})
	}

	eq(val) {
		return signal(this, function(i) {
			return i === read(val)
		})
	}

	neq(val) {
		return signal(this, function(i) {
			return i !== read(val)
		})
	}

	gt(val) {
		return signal(this, function(i) {
			return i > read(val)
		})
	}

	lt(val) {
		return signal(this, function(i) {
			return i < read(val)
		})
	}

	gte(val) {
		return signal(this, function(i) {
			return i >= read(val)
		})
	}

	lte(val) {
		return signal(this, function(i) {
			return i <= read(val)
		})
	}

	toJSON() {
		return this.get()
	}

	*[Symbol.iterator]() {
		yield* this.get()
	}

	[Symbol.toPrimitive](hint) {
		const val = this.get()
		switch (hint) {
			case 'string':
				return String(val)
			case 'number':
				return Number(val)
			default:
				if (Object(val) !== val) {
					return val
				}
				return !!val
		}
	}
}

function signal(value, compute) {
	return new Signal(value, compute)
}

Object.defineProperties(signal, {
	ensure: {
		value: Signal.ensure.bind(Signal),
		enumerable: true
	},
	ensureAll: {
		value: Signal.ensureAll.bind(Signal),
		enumerable: true
	}
})

function isSignal(val) {
	return !!val && val.constructor === Signal
}

function connect(signals, effect, runImmediate = true) {
	if (!effect) return nop
	const ownerDisposers = getCurrentDisposers()
	const scope = new EffectScope(effect, false, ownerDisposers, signals)
	scope.flags |= SCOPE_UNTRACKED
	if (runImmediate) {
		scope.run()
	} else if (isSignal(signals)) {
		subscribeSignal(signals, scope)
	} else {
		const signalCount = signals.length
		for (let i = 0; i < signalCount; i++) {
			subscribeSignal(signals[i], scope)
		}
	}
	return scope.destroy
}
function watch(effect) {
	return createEffect(effect, false)
}

function peek(val) {
	while (isSignal(val)) {
		val = val.peek()
	}
	return val
}

function poke(val, newVal) {
	if (isSignal(val)) {
		return val.poke(newVal)
	}
	return newVal
}

function touch(...vals) {
	const valCount = vals.length
	for (let i = 0; i < valCount; i++) {
		if (isSignal(vals[i])) {
			vals[i].touch()
		}
	}
}

function read(val) {
	if (isSignal(val)) {
		val = peek(val.get())
	}
	return val
}

function readAll(...vals) {
	return vals.map(read)
}

function _write(val, newVal) {
	if (typeof newVal === 'function') {
		newVal = newVal(peek(val))
	}
	val.value = newVal
	return peek(val)
}

function write(val, newVal) {
	if (isSignal(val)) {
		return _write(val, newVal)
	}
	if (typeof newVal === 'function') {
		return newVal(val)
	}
	return newVal
}

function listen(vals, cb) {
	const valCount = vals.length
	const disposers = []
	try {
		for (let i = 0; i < valCount; i++) {
			if (isSignal(vals[i])) {
				disposers.push(vals[i].connect(cb))
			}
		}
	} catch (error) {
		try {
			disposeStore(disposers, false)
		} catch (cleanupError) {
			throw new AggregateError(
				[error, cleanupError],
				'Failed to roll back listeners after setup failed'
			)
		}
		throw error
	}
	return function(batch) {
		let errors
		const disposerCount = disposers.length
		for (let i = 0; i < disposerCount; i++) {
			try {
				disposers[i](batch)
			} catch (error) {
				if (errors) errors.push(error)
				else errors = [error]
			}
		}
		disposers.length = 0
		throwErrors(errors, 'Multiple listeners failed to dispose')
	}
}

function computed(fn) {
	return signal(null, fn)
}
function _merged(vals) {
	return this(...readAll(...vals))
}
function merge(vals, handler) {
	return computed(_merged.bind(handler, vals))
}
function tpl(raw, ...exprs) {
	if (!Array.isArray(raw)) {
		raw = [raw]
	}
	raw = { raw }
	return signal(null, function() {
		return String.raw(raw, ...exprs)
	})
}

function dummyDeferrer(cb) {
	let cancelled = false
	function run() {
		if (cancelled) return
		cb()
	}
	tick().then(run, run)

	return function() {
		cancelled = true
	}
}
function createDefer(deferrer = dummyDeferrer) {
	return function(fn, onAbort) {
		const deferredSignal = signal()
		const commit = Signal.prototype.set.bind(deferredSignal)
		let cleanup
		let run

		function handleAbort() {
			const cancel = cleanup
			cleanup = null
			cancel?.()
		}

		useEffect(function() {
			// The deferrer runs outside the effect. Restore its scope on every
			// invocation for dependency collection and child ownership.
			run ??= freeze(function() {
				if (!scopeValid()) return
				cleanup = null
				try {
					cleanup = fn(commit)
				} catch (error) {
					throw terminateFailedScope(currentScope, error)
				}
				if (!scopeValid()) handleAbort()
			})
			cleanup = deferrer(run)
			return handleAbort
		})
		onAbort?.(handleAbort)
		return deferredSignal
	}
}
const deferred = createDefer()

function createSchedule(deferrer, onAbort) {
	const defer = createDefer(deferrer)
	const [onFlush, triggerFlush] = useAction()

	let pending = 0
	let cancelFlush = null

	function flush() {
		if (!cancelFlush) return
		cancelFlush = null
		if (!pending) triggerFlush()
	}

	function scheduleFlush() {
		if (!pending && !cancelFlush) {
			cancelFlush = deferrer(function() {
				tick().then(flush, flush)
			})
		}
	}

	function scheduled(fn) {
		let publish = null
		let value

		onFlush(function() {
			if (publish) {
				publish(value)
				publish = null
			}
		})

		function discard() {
			publish = null
		}

		if (isSignal(fn) || typeof fn !== 'function') {
			return defer(function(commit) {
				value = read(fn)
				publish = commit
				scheduleFlush()
				return discard
			}, onAbort)
		}

		return defer(function(commit) {
			// Completion belongs to this invocation, independently of whether
			// its value changed or the handler commits more than once.
			let waiting = true
			let active = true
			let cleanup
			pending++

			function stage(val) {
				if (!active) return
				value = val
				publish = commit
				if (waiting) {
					waiting = false
					pending--
				}
				scheduleFlush()
			}

			function cancel() {
				active = false
				discard()
				if (waiting) {
					pending--
					scheduleFlush()
				}
				cleanup?.()
			}

			try {
				cleanup = fn(stage)
			} catch (error) {
				cancel()
				throw error
			}
			return cancel
		}, onAbort)
	}

	onAbort?.(function() {
		cancelFlush?.()
		cancelFlush = null
	})

	return scheduled
}

function bind(handler, val) {
	if (isSignal(val)) {
		val.connect(function() {
			handler(val.peek())
		})
	}
	else if (typeof val === 'function') {
		watch(function() {
			handler(val())
		})
	} else {
		handler(val)
	}
}

function useAction(val, compute) {
	val = signal(val, compute)
	function onAction(cb) {
		val.connect(function() {
			cb(val.peek())
		}, false)
	}
	function trigger(newVal) {
		val.value = newVal
		val.trigger()
	}
	return [onAction, trigger, val.touch.bind(val)]
}

function derive(sig, key, compute) {
	if (isSignal(sig)) {
		const derivedSig = signal()
		let disposer = null

		const _dispose = function() {
			disposer?.()
		}

		sig.connect(pure(function() {
			_dispose()
			const newVal = peek(sig)
			if (newVal === undefined || newVal === null) {
				derivedSig.value = undefined
				return
			}

			untrack(function() {
				disposer = watch(pure(function() {
					const value = read(newVal[key])
					derivedSig.value = compute ? peek(compute(value)) : value
				}))
			})
		}))

		onDispose(_dispose)

		return derivedSig
	} else {
		return signal(sig[key], compute)
	}
}

function extract(sig, ...extractions) {
	if (!extractions.length) {
		extractions = Object.keys(peek(sig))
	}

	return extractions.reduce(function(mapped, i) {
		mapped[i] = signal(sig, function(val) {
			return val && peek(val[i])
		})
		return mapped
	}, {})
}
function derivedExtract(sig, ...extractions) {
	if (!extractions.length) {
		extractions = Object.keys(peek(sig))
	}

	return extractions.reduce(function(mapped, i) {
		mapped[i] = derive(sig, i)
		return mapped
	}, {})
}

function makeReactive(obj) {
	return Object.defineProperties({}, Object.entries(obj).reduce(function(descriptors, [key, value]) {
		if (isSignal(value)) {
			descriptors[key] = {
				get: value.get.bind(value),
				set: value.set.bind(value),
				enumerable: true,
				configurable: false
			}
		} else {
			descriptors[key] = {
				value,
				enumerable: true
			}
		}

		return descriptors
	}, {}))
}

function onCondition(sig, compute) {
	let currentVal = null
	let groups
	let conditionValMap = new Map()

	// A fixed condition is already indexed by value. Only signal-valued
	// conditions can share that value under a different key.
	function joinGroup(entry) {
		const value = entry.currentCondition
		groups ??= new Map()
		let group = groups.get(value)
		if (!group) {
			const fixed = conditionValMap.get(value)
			group = fixed ? [fixed.matchSig] : []
			groups.set(value, group)
		}
		group.push(entry.matchSig)
	}

	function leaveGroup(entry) {
		const group = groups?.get(entry.currentCondition)
		if (!group) return
		removeFromArr(group, entry.matchSig)
		if (!group.length || (group.length === 1 && group[0] === conditionValMap.get(entry.currentCondition)?.matchSig)) {
			groups.delete(entry.currentCondition)
		}
	}

	function notify(value, selected) {
		const group = groups?.get(value)
		if (group) {
			const size = group.length
			for (let i = 0; i < size; i++) group[i].value = selected
		} else {
			const entry = conditionValMap.get(value)
			if (entry) entry.matchSig.value = selected
		}
	}

	function releaseMatch() {
		this.refs -= 1
		if (this.refs || this.persistent || conditionValMap.get(this.key) !== this) return
		conditionValMap.delete(this.key)
		if (groups) leaveGroup(this)
		this.dispose?.()
	}

	// Keep the captured entry out of the common fixed-key path.
	function initReactive(entry, dynamic) {
		return collectDisposers(function () {
			entry.matchSig = signal(entry.currentCondition === currentVal, compute)
			if (dynamic) {
				entry.key.connect(pure(function () {
					leaveGroup(entry)
					entry.currentCondition = peek(entry.key)
					joinGroup(entry)
					entry.matchSig.value = entry.currentCondition === currentVal
				}), false)
			}
		})
	}

	function createEntry(condition, currentCondition, dynamic) {
		const entry = {
			key: condition,
			currentCondition,
			destroy: releaseMatch,
			dispose: null,
			matchSig: null,
			persistent: false,
			refs: 0
		}

		if (!compute && !dynamic) entry.matchSig = signal(currentCondition === currentVal)
		else entry.dispose = untrack(initReactive, entry, dynamic)

		if (dynamic) joinGroup(entry)
		else groups?.get(currentCondition)?.push(entry.matchSig)
		conditionValMap.set(condition, entry)
		return entry
	}

	sig.connect(
		pure(function() {
			const newVal = peek(sig)
			if (currentVal !== newVal) {
				const previous = currentVal
				currentVal = newVal
				notify(previous, false)
				// Map matches NaN to itself, unlike the initial === comparison.
				if (!Number.isNaN(newVal)) notify(newVal, true)
			}
		})
	)

	const owner = getCurrentOwner()
	if (owner && scopeValid(owner)) {
		onDispose(function() {
			for (const entry of conditionValMap.values()) {
				entry.dispose?.()
			}
			groups = null
			conditionValMap = new Map()
		})
	}

	function match(condition) {
		let entry = conditionValMap.get(condition)
		if (!entry) {
			const dynamic = isSignal(condition)
			entry = createEntry(condition, dynamic ? peek(condition) : condition, dynamic)
		}
		const store = getCurrentDisposers()
		if (store) {
			entry.refs += 1
			EffectScope._retain(entry, store)
		} else entry.persistent = true
		return entry.matchSig
	}

	return match
}

resetTick()

export {
	Signal,
	signal,
	isSignal,
	computed,
	createDefer,
	createSchedule,
	deferred,
	connect,
	bind,
	useAction,
	derive,
	extract,
	derivedExtract,
	makeReactive,
	tpl,
	watch,
	peek,
	poke,
	touch,
	read,
	readAll,
	merge,
	write,
	listen,
	tick,
	nextTick,
	collectDisposers,
	onCondition,
	onDispose,
	useEffect,
	untrack,
	freeze,
	scopeValid,
	EffectScope
}
