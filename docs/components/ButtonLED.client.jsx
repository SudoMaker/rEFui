import { onDispose, signal } from 'refui'

export default function ButtonLED() {
	const pressed = signal(false)
	const release = () => {
		pressed.value = false
	}
	const press = event => {
		if (!event.isPrimary || event.button !== 0) return
		event.currentTarget.setPointerCapture(event.pointerId)
		pressed.value = true
	}
	const key = event => {
		if (event.key !== ' ' && event.key !== 'Enter') return
		event.preventDefault()
		pressed.value = event.type === 'keydown'
	}

	if (typeof window !== 'undefined') {
		window.addEventListener('blur', release)
		onDispose(() => window.removeEventListener('blur', release))
	}

	return (
		<div class="circuit" class:powered={pressed}>
			<button
				attr:aria-controls="demo-led"
				on:pointerdown={press}
				on:lostpointercapture={release}
				on:keydown={key}
				on:keyup={key}
				on:blur={release}
			>Hold to light</button>
			<span class="wire" attr:aria-hidden="true" />
			<output id="demo-led"><span class="led" attr:aria-hidden="true" />LED {pressed.choose('On', 'Off')}</output>
		</div>
	)
}
