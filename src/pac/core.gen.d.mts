// Types for core.gen.mjs, which scripts/gen-core.mjs generates from core.js.

import type { Condition } from "../model/types.ts";

/** Opaque result of compileRules. */
export type Compiled = readonly unknown[] & { readonly __compiled: unique symbol };

/** Throws if any condition is invalid. */
export function compileRules(conditions: readonly Condition[]): Compiled;

/** Index of the first matching condition, or -1. */
export function matchRule(compiled: Compiled, url: string, host: string): number;
