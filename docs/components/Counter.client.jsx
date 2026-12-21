import { signal } from 'refui'

export default function Counter() {
	const count = signal(0)
	const dec = () => count.value--
	const inc = () => count.value++

	return (
		<div class="counter">
			<button on:click={dec} attr:aria-label="Decrease count">−</button>
			<output attr:aria-label="Count">{count}</output>
			<button on:click={inc} attr:aria-label="Increase count">+</button>
		</div>
	)
}
