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

import type { DOMRendererOptions, DOMDirectiveFactory } from '../renderers/dom.js'
import type { MaybeSignal, Signal } from '../signal.js'

declare class ClassMatch {
	private readonly key: unknown
}

/**
 * Bind a selected key to class: directives. Moving keys use onCondition.
 * Template builds enable indexing for consecutive numeric keys.
 */
export function createClassSelector<T>(source: Signal<T>, indexed?: boolean): (key: MaybeSignal<T>) => ClassMatch | Signal<boolean>

export const namespaces: Record<string, string>
export const tagAliases: Record<string, string>
export const tagNamespaceMap: Record<string, string>
export const propAliases: Record<string, string>

export const directives: {
	style(key: string): DOMDirectiveFactory
	class(key: string): DOMDirectiveFactory
}

export function onDirective(prefix: string, key: string): DOMDirectiveFactory | undefined

export const defaults: DOMRendererOptions
