import Helper, { helper } from '@ember/component/helper';
import { expectTypeOf, to } from '@glint/type-test';
import type { TOC } from '@ember/component/template-only';
import type { WithBoundArgs } from '@glint/template';

// Companion to helper-invocation-args.test.gts (#1168): exercises OPTIONAL
// args. Omitting an optional arg must be allowed, while wrong types and missing
// *required* args are still reported now that the "Expected N arguments"
// diagnostic maps back to the template.

// Optional named arg (`str?`), alongside a required positional.
class OptionalNamedHelper extends Helper<{
  Args: {
    Positional: [count: number];
    Named: { str?: string };
  };
  Return: number;
}> {}

// Optional trailing positional arg (`second?`), no named args.
class OptionalPositionalHelper extends Helper<{
  Args: {
    Positional: [first: string, second?: number];
  };
  Return: number;
}> {}

// Optional positional arg (`label?`) sitting *before* a required named-args
// hash (`flag`).
class OptionalPositionalThenNamedHelper extends Helper<{
  Args: {
    Positional: [count: number, label?: string];
    Named: { flag: boolean };
  };
  Return: number;
}> {}

// Only optional args, positional and named.
class AllOptionalHelper extends Helper<{
  Args: {
    Positional: [first?: string, second?: number];
    Named: { active?: boolean };
  };
  Return: number;
}> {}

// The class and function-based helpers from #1173: a lone optional positional
// arg with a required named arg.
class LoneOptionalPositionalHelper extends Helper<{
  Args: {
    Positional: [number?];
    Named: { readonly str: string };
  };
  Return: number;
}> {}

const loneOptionalPositional = helper(
  (_positional: [number?], _named: { readonly str: string }): number => 1,
);

// A generic helper with an optional positional arg and a required named arg.
class GenericOptionalHelper<T> extends Helper<{
  Args: {
    Positional: [value: T, fallback?: T];
    Named: { strict: boolean };
  };
  Return: T;
}> {}

// Takes the helper above with its named arg pre-bound.
const TakesBoundHelper: TOC<{
  Args: { helper: WithBoundArgs<typeof OptionalPositionalThenNamedHelper, 'flag'> };
}> = <template>
  {{expectTypeOf (@helper 1) to.beNumber}}
  {{expectTypeOf (@helper 1 "label") to.beNumber}}
  {{expectTypeOf (@helper 1 flag=false) to.beNumber}}
  {{! @glint-expect-error: optional positional arg has the wrong type }}
  {{@helper 1 2}}
  {{! @glint-expect-error: missing required positional arg }}
  {{@helper flag=false}}
</template>;

<template>
  {{! An optional named arg may be omitted or provided. }}
  {{OptionalNamedHelper 1}}
  {{OptionalNamedHelper 1 str="ok"}}

  {{! ...but it is still type-checked when provided. }}
  {{! @glint-expect-error: optional named arg has the wrong type }}
  {{OptionalNamedHelper 1 str=123}}

  {{! The required positional is still required. }}
  {{! @glint-expect-error: missing required positional arg }}
  {{OptionalNamedHelper str="ok"}}

  {{! An optional trailing positional arg may be omitted or provided. }}
  {{OptionalPositionalHelper "a"}}
  {{OptionalPositionalHelper "a" 2}}

  {{! ...but it is still type-checked when provided. }}
  {{! @glint-expect-error: optional positional arg has the wrong type }}
  {{OptionalPositionalHelper "a" "two"}}

  {{! The required positional is still required. }}
  {{! @glint-expect-error: missing required positional arg }}
  {{OptionalPositionalHelper}}

  {{! Providing every arg works. }}
  {{OptionalPositionalThenNamedHelper 1 "label" flag=true}}

  {{! An optional positional arg before the named args may be omitted (#1173). }}
  {{OptionalPositionalThenNamedHelper 1 flag=true}}

  {{! ...but it is still type-checked when provided. }}
  {{! @glint-expect-error: optional positional arg has the wrong type }}
  {{OptionalPositionalThenNamedHelper 1 2 flag=true}}

  {{! The required named arg is still required. }}
  {{! @glint-expect-error: missing required named arg }}
  {{OptionalPositionalThenNamedHelper 1 "label"}}

  {{! The required positional is still required. }}
  {{! @glint-expect-error: missing required positional arg }}
  {{OptionalPositionalThenNamedHelper flag=true}}

  {{! Every positional arg may be optional, with optional named args. }}
  {{AllOptionalHelper}}
  {{AllOptionalHelper "a"}}
  {{AllOptionalHelper "a" 2}}
  {{AllOptionalHelper active=true}}
  {{AllOptionalHelper "a" active=true}}
  {{AllOptionalHelper "a" 2 active=true}}
  {{! @glint-expect-error: optional named arg has the wrong type }}
  {{AllOptionalHelper active="yes"}}

  {{LoneOptionalPositionalHelper str="123"}}
  {{LoneOptionalPositionalHelper 1 str="123"}}
  {{loneOptionalPositional str="123"}}
  {{loneOptionalPositional 1 str="123"}}
  {{! @glint-expect-error: missing required named arg }}
  {{loneOptionalPositional 1}}

  {{! Type parameters are still inferred from the positional args. }}
  {{expectTypeOf (GenericOptionalHelper 1 strict=true) to.beNumber}}
  {{expectTypeOf (GenericOptionalHelper "a" "b" strict=true) to.beString}}
  {{! @glint-expect-error: fallback has a different type than value }}
  {{GenericOptionalHelper 1 "b" strict=true}}

  {{! Pre-binding the named args leaves the optional positional arg optional. }}
  {{#let (helper OptionalPositionalThenNamedHelper flag=true) as |bound|}}
    {{expectTypeOf (bound 1) to.beNumber}}
    {{expectTypeOf (bound 1 "label") to.beNumber}}
    {{expectTypeOf (bound 1 flag=false) to.beNumber}}
    {{! @glint-expect-error: optional positional arg has the wrong type }}
    {{bound 1 2}}
  {{/let}}

  <TakesBoundHelper @helper={{helper OptionalPositionalThenNamedHelper flag=true}} />

  {{! Pre-binding the required positional arg leaves the rest. }}
  {{#let (helper OptionalPositionalThenNamedHelper 1) as |bound|}}
    {{expectTypeOf (bound flag=true) to.beNumber}}
    {{expectTypeOf (bound "label" flag=true) to.beNumber}}
    {{! @glint-expect-error: missing required named arg }}
    {{bound "label"}}
  {{/let}}
</template>;
