import { refui } from 'refui-compiler/rdev'

export default function build(r) {
	r.transform(refui())
	r.mount('app', {
		from: '../../..', at: '/app', packageRoot: true,
		include: ['package.json', 'src/**', 'compiler/test/rdev/main.tsx']
	})
	r.launch('test', { entry: '/app/compiler/test/rdev/main.tsx', default: true })
}
