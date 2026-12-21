import { compile, type CompilerOptions } from 'refui-compiler'
import { refui } from 'refui-compiler/rdev'

const templateOptions: CompilerOptions = { mode: 'template', delegateEvents: true, classSelectors: true }
const compiled: string = compile('export const value = 1', templateOptions).code
const phase: 'post' = refui({ mode: 'ops', inlineComponents: true }).enforce
