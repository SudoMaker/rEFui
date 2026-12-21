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

import type { RendererFromOps, BaseNodeOps } from '../renderer.js'

export type DOMMacroHandler<Node extends Element = Element, Value = any> = (node: Node, value: Value) => void

export interface DOMMacroDescriptor<Node extends Element = Element, Value = any> {
	name: string
	handler: DOMMacroHandler<Node, Value>
}

export interface DOMDirectiveFactory<Node extends Element = Element> {
	(node: Node, value: unknown): void
}

export interface DOMNodeOps<
	Node = globalThis.Node,
	Fragment = DocumentFragment,
	MacroNode extends Element = Element
> extends BaseNodeOps<Node, Fragment> {
	getParent(node: Node | Fragment): Node | Fragment | null | undefined
	macros: Record<string, DOMMacroHandler<MacroNode>>
	useMacro(descriptor: DOMMacroDescriptor<MacroNode>): void
}

export interface DOMRendererOptions<
	Node = globalThis.Node,
	Fragment = DocumentFragment,
	Doc extends Document = Document,
	MacroNode extends Element = Element
> {
	rendererID?: string | symbol
	doc?: Doc
	/** Document-wide layout policy for native hosts that support scheduling. */
	layoutScheduling?: 'microtask' | 'sync'
	namespaces?: Record<string, string>
	tagNamespaceMap?: Record<string, string>
	tagAliases?: Record<string, string>
	propAliases?: Record<string, string>
	onDirective?: (prefix: string, key: string, prop: string) => DOMDirectiveFactory<MacroNode> | void
	macros?: Record<string, DOMMacroHandler<MacroNode>>
}

export type DOMRenderer<
	Node = globalThis.Node,
	Fragment = DocumentFragment,
	MacroNode extends Element = Element
> = RendererFromOps<DOMNodeOps<Node, Fragment, MacroNode>>

export const defaultRendererID: string

/** Compiler output only. The HTML must be a trusted, static, single-root template. */
export function createTemplate(html: string): (renderer: Pick<DOMRenderer, 'createNode'>) => Element

/** Compiler output only. Registers a bubbling event on an HTML element. */
export function delegateTemplateEvent(renderer: DOMRenderer, node: Element, type: string, handler: unknown): void

/** Compiler output only. Apply one dynamic property on a cloned element. */
export function bindTemplateProp(renderer: DOMRenderer, node: Element, key: string, value: unknown): void

/** Compiler output only. The element must have a single cloned text slot. */
export function bindTemplateChild(renderer: DOMRenderer, node: Element, child: unknown, props?: Record<string, unknown>): void

export function createDOMRenderer<
	Node = globalThis.Node,
	Fragment = DocumentFragment,
	Doc extends Document = Document,
	MacroNode extends Element = Element
>(
	options?: DOMRendererOptions<Node, Fragment, Doc, MacroNode>
): DOMRenderer<Node, Fragment, MacroNode>
