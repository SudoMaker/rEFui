import assert from 'node:assert/strict'
import { DummyDocument } from 'dom'
import { createComponent, dispose, nextTick, render, signal, type Signal } from 'refui'
import { createDOMRenderer } from 'refui/dom'

function Label({ text }: { text: Signal<string> }) {
	return <div><b>{text}</b></div>
}

const text = signal('first')
const view = createComponent(Label, { text })
const root = render(view, createDOMRenderer({ doc: new DummyDocument() }))
assert.equal(root.firstChild.textContent, 'first')
text.set('second')
await nextTick()
assert.equal(root.firstChild.textContent, 'second')
dispose(view)
assert.equal(text.connected, false)
console.log('rEFui TSX mount, update and disposal passed')
