import { createComponent, render, signal, type Signal } from 'refui'
import { defaults } from 'refui/browser'
import { createDOMRenderer } from 'refui/dom'

function Label({ text }: { text: Signal<string> }) {
	return <section id="counter">
		<b>{text}</b>
		<button on:click={() => text.set('updated')}>Change</button>
	</section>
}

const view = createComponent(Label, { text: signal('initial') })
document.body.appendChild(render(view, createDOMRenderer(defaults)))
