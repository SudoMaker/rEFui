/* Copyright Yukino Song, SudoMaker Ltd. Licensed under the Apache License, Version 2.0. */

// The derived constructor installs its field on the returned object without
// changing the object's prototype or adding keys visible to reflection.
export class PrivateTarget {
	constructor(object) {
		return object
	}
}
