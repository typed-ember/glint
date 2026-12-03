// This module contains utilities for converting signature types defined
// in userspace into our internal representation of an invokable's
// function type signature.

import { NamedArgs, UnwrapNamedArgs } from './integration';

/**
 * Given an "args hash" (e.g. `{ Named: {...}; Positional: [...] }`),
 * returns a tuple type representing the parameters
 */
export type InvokableArgs<Args> = WithNamedArgs<
  Constrain<Get<Args, 'Positional'>, Array<unknown>, []>,
  MaybeNamed<NamedArgs<Get<Args, 'Named'>>>
>;

// Named args are passed after the positional ones, so in a single tuple they'd
// land in the slot of an omitted optional positional arg (#1173). When there
// are named args, each number of positional args a caller may pass gets its own
// tuple instead, and TypeScript resolves a call against the union like a set of
// overloads. Named-only args still get a single tuple, which `MaybeNamed`'s
// pre-binding patterns rely on.
type WithNamedArgs<Positional extends unknown[], Named extends unknown[]> = Named extends []
  ? [...positional: Positional, ...named: Named]
  : [...positional: PositionalArities<Positional>, ...named: Named];

// `[a: A, b?: B]` becomes `[a: A, b?: B] | [a: A]`. Tuples without optional
// elements, or with a rest element, stay as they are.
type PositionalArities<T extends unknown[]> = number extends T['length']
  ? T
  : T extends Required<T>
    ? T
    : T | PositionalArities<T extends [...infer Init, unknown?] ? Init : []>;

/** Given a signature `S`, get back the normalized `Args` type. */
export type ComponentSignatureArgs<S> = S extends {
  Args: infer Args;
}
  ? string extends keyof Args
    ? // An args map with a string index signature (e.g. `Record<string, never>`
      // or `Record<string, unknown>`) is shorthand named args. Without this
      // guard, the index signature satisfies the expanded-form test below (it
      // "provides" both `Named` and `Positional`), normalizing the signature
      // to `{ Named: never; Positional: never }` and making the component
      // uninvokable.
      {
        Named: S['Args'];
        Positional: [];
      }
    : Args extends {
          Named?: object;
          Positional?: unknown[];
        }
      ? {
          Named: Get<S['Args'], 'Named', {}>;
          Positional: Get<S['Args'], 'Positional', []>;
        }
      : {
          Named: S['Args'];
          Positional: [];
        }
  : {
      Named: keyof S extends 'Args' | 'Blocks' | 'Element' ? {} : S;
      Positional: [];
    };

/** Given a signature `S`, get back the normalized `Blocks` type. */
export type ComponentSignatureBlocks<S> = S extends { Blocks: infer Blocks }
  ? {
      [Block in keyof Blocks]: Blocks[Block] extends unknown[]
        ? { Params: { Positional: Blocks[Block] } }
        : Blocks[Block];
    }
  : {};

/** Given a component signature `S`, get back the `Element` type. */
// The original `NonNullable<Element> extends never` check deferred for generic
// conditional types like ElementFromTagName<T>, collapsing them to unknown
// (#610). Using `Element extends null` instead only fires for literal null
// (preserving null → unknown for ComponentLike equivalence) without breaking
// conditional types — TypeScript can verify the deferred result still extends
// Element because neither branch of ElementFromTagName<T> is null.
export type ComponentSignatureElement<S> = S extends { Element: infer Element }
  ? Element extends null
    ? unknown
    : Element
  : unknown;

// This distributes over union `T` so that each constituent only has the bound
// keys it actually declares omitted/made-optional. A non-distributive
// `Omit<A | B, ...>` would collapse the union to its common keys, losing the
// per-constituent shape (#1144).
export type PrebindArgs<T, Args extends UnionKeysOf<T>> = NamedArgs<
  T extends any
    ? Omit<UnwrapNamedArgs<T>, Args & keyof UnwrapNamedArgs<T>> &
        Partial<Pick<UnwrapNamedArgs<T>, Args & keyof UnwrapNamedArgs<T>>>
    : never
>;

// Keys across all constituents of a (possibly union) named-args type. Plain
// `keyof UnwrapNamedArgs<T>` would only see keys common to every constituent.
export type UnionKeysOf<T> = T extends any ? keyof UnwrapNamedArgs<T> : never;

// Note: this must produce a single parameter tuple rather than distributing a
// union `T` into a union of tuples. A union of tuples breaks contravariant
// assignability against the `(named: NamedArgs<Named>)` patterns used by
// `{{component}}`/`{{helper}}`/`{{modifier}}` to pre-bind named args (#1144).
// The checks below are still union-aware: `{} extends A | B` holds when any
// constituent accepts an empty hash, and `UnionKeysOf` collects keys from all
// constituents.
export type MaybeNamed<T> =
  {} extends UnwrapNamedArgs<T>
    ? [UnionKeysOf<T>] extends [never]
      ? []
      : [named?: T]
    : [named: T];

export type Get<T, K, Otherwise = unknown> = K extends keyof T ? T[K] : Otherwise;
export type Constrain<T, Constraint, Otherwise = Constraint> = T extends Constraint ? T : Otherwise;

export type TupleOfSize<Len extends number, Acc extends unknown[] = []> = Acc['length'] extends Len
  ? Acc
  : TupleOfSize<Len, [any, ...Acc]>;

export type SliceTo<T extends unknown[], Index extends number> = T['length'] extends Index
  ? T
  : T extends [...infer Rest, any?]
    ? SliceTo<Rest, Index>
    : [];

export type SliceFrom<T extends unknown[], Index extends number> = T extends [
  ...TupleOfSize<Index>,
  ...infer Rest,
]
  ? Rest
  : [];
