import { signal, t } from 'refui'

export default function Volume() {
	const volume = signal(60)
	const percent = t`${volume}%`
	const adjust = event => {
		volume.value = event.currentTarget.valueAsNumber
	}

	return (
		<div class="volume">
			<label attr:for="demo-volume">Volume</label>
			<input
				id="demo-volume" type="range" min="0" max="100"
				value={volume} attr:aria-valuetext={percent} on:input={adjust}
			/>
			<output attr:for="demo-volume">{percent}</output>
		</div>
	)
}
