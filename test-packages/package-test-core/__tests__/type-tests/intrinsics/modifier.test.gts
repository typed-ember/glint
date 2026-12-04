import Modifier, { modifier } from 'ember-modifier';
import type { ModifierLike, WithBoundArgs } from '@glint/template';
import { array } from '@ember/helper';
import { hash } from '@ember/helper';
import { on } from '@ember/modifier';

class Render3DModelModifier extends Modifier<{
  Element: HTMLCanvasElement;
  Args: {
    Positional: [model: Array<[number, number, number]>];
    Named: { origin: { x: number; y: number } };
  };
}> {}

// Simple no-op binding
const NoopBindingTest = <template>
  {{#let (modifier Render3DModelModifier) as |noopRender|}}
    <canvas {{noopRender (array) origin=(hash x=0 y=0)}}></canvas>

    {{! @glint-expect-error: wrong element type }}
    <div {{noopRender (array) origin=(hash x=0 y=0)}}></div>

    {{! @glint-expect-error: missing positional }}
    <canvas {{noopRender origin=(hash x=0 y=0)}}></canvas>

    {{! @glint-expect-error: extra named arg }}
    <canvas {{noopRender (array) origin=(hash x=0 y=0) extra="bad"}}></canvas>

    {{! @glint-expect-error: extra positional arg }}
    <canvas {{noopRender (array) "hello" origin=(hash x=0 y=0)}}></canvas>
  {{/let}}
</template>;

// Pre-bound positional arg
const PreBoundPositionalTest = <template>
  {{#let (modifier Render3DModelModifier (array)) as |boundRender|}}
    <canvas {{boundRender origin=(hash x=0 y=0)}}></canvas>

    {{! @glint-expect-error: wrong element type }}
    <div {{boundRender origin=(hash x=0 y=0)}}></div>

    {{! @glint-expect-error: extra named arg }}
    <canvas {{boundRender origin=(hash x=0 y=0) extra="bad"}}></canvas>

    {{! @glint-expect-error: extra positional arg }}
    <canvas {{boundRender "hello" origin=(hash x=0 y=0)}}></canvas>
  {{/let}}
</template>;

// Pre-bound named arg
const PreBoundNamedTest = <template>
  {{#let (modifier Render3DModelModifier origin=(hash x=0 y=0)) as |boundRender|}}
    <canvas {{boundRender (array)}}></canvas>
    <canvas {{boundRender (array) origin=(hash x=1 y=-1)}}></canvas>

    {{! @glint-expect-error: wrong element type }}
    <div {{boundRender (array)}}></div>

    {{! @glint-expect-error: extra named arg }}
    <canvas {{boundRender (array) extra="bad"}}></canvas>

    {{! @glint-expect-error: extra positional arg }}
    <canvas {{boundRender (array) "hello"}}></canvas>
  {{/let}}
</template>;

// Issue #886: Modifier with only optional args should work when bound
// with modifier keyword. Verified fixed.
declare const optMod: ModifierLike<{
  Args: { Named: { value?: string } };
}>;

const OptionalArgsTest = <template>
  {{#let (modifier optMod value="anything") as |aModifier|}}
    <div {{aModifier}}></div>
  {{/let}}
  {{#let (modifier optMod) as |noopMod|}}
    <div {{noopMod}}></div>
    <div {{noopMod value="test"}}></div>
  {{/let}}
</template>;

// Issue #719: exact repro — modifier<Signature>(() => {}) with optional
// named args inside (if ... (modifier ...)).
{
  interface Sig719 {
    Element: HTMLElement;
    Args: {
      Named: {
        block?: ScrollLogicalPosition;
      };
    };
  }

  const mod719 = modifier<Sig719>(() => {});

  const ConditionalModifierTest = <template>
    <div {{(if true (modifier mod719 block="nearest"))}}></div>
  </template>;
}

// Issue #812: Conditional modifier with positional args.
{
  const custom812 = modifier(
    (_el: HTMLElement, _positional: [string, (event: Event) => void]) => {},
  );
  const onSelect = undefined as ((event: Event) => void) | undefined;

  const ConditionalPositionalTest = <template>
    <button {{(if onSelect (modifier custom812 "click" onSelect))}}>
      test
    </button>
  </template>;
}

// Prebinding args at different locations
class MyriadPositionals extends Modifier<{
  Args: { Positional: [string, boolean, number] };
}> {}

const PrebindingTest = <template>
  <div {{MyriadPositionals "one" true 3}}></div>

  <div {{(modifier MyriadPositionals "one" true 3)}}></div>
  <div {{(modifier MyriadPositionals "one" true) 3}}></div>
  <div {{(modifier MyriadPositionals "one") true 3}}></div>
  <div {{(modifier MyriadPositionals) "one" true 3}}></div>

  {{! @glint-expect-error: missing arg }}
  <div {{(modifier MyriadPositionals "one" true)}}></div>

  {{! @glint-expect-error: extra arg }}
  <div {{(modifier MyriadPositionals "one" true 3) "four"}}></div>
</template>;

// Issue #812: pre-binding positional args of a generic modifier
{
  const onClick = (_event: MouseEvent): void => {};
  const onKey = (_event: KeyboardEvent): void => {};
  const maybeClick = undefined as ((event: MouseEvent) => void) | undefined;
  const generic = modifier(<T,>(_el: HTMLElement, _positional: [T]) => {});
  const numeric = modifier(<T extends number>(_el: HTMLElement, _positional: [T]) => {});

  const GenericPositionalTest = <template>
    <div {{(modifier on "click" onClick)}}></div>
    <div {{(modifier on "keydown" onKey)}}></div>
    <div {{(modifier on "click") onClick}}></div>
    <div {{(if maybeClick (modifier on "click" maybeClick))}}></div>
    <div {{(modifier generic 1)}}></div>
    <div {{(modifier numeric 1)}}></div>

    {{#let (modifier on "click" onClick) as |bound|}}
      <div {{bound}}></div>
    {{/let}}

    {{! @glint-expect-error: wrong handler for the event }}
    <div {{(modifier on "click" onKey)}}></div>

    {{! @glint-expect-error: wrong handler for the bound event }}
    <div {{(modifier on "click") onKey}}></div>

    {{! @glint-expect-error: event name is not a string }}
    <div {{(modifier on 1 onClick)}}></div>

    {{! @glint-expect-error: missing handler }}
    <div {{(modifier on "click")}}></div>

    {{! @glint-expect-error: not a number }}
    <div {{(modifier numeric "one")}}></div>
  </template>;
}

// Issue #624: an optional positional arg before optional named args.
{
  class DebounceModifier extends Modifier<{
    Element: HTMLElement;
    Args: {
      Positional: [enabled: boolean, label?: string];
      Named: { debounce?: number };
    };
  }> {}

  const boundDebounce = {} as WithBoundArgs<typeof DebounceModifier, 'debounce'>;

  const debounce = modifier(
    (_el: HTMLElement, _positional: [boolean, string?], _named: { debounce?: number }) => {},
  );

  const OptionalPositionalTest = <template>
    <div {{DebounceModifier true}}></div>
    <div {{DebounceModifier true debounce=100}}></div>
    <div {{DebounceModifier true "label" debounce=100}}></div>
    <div {{debounce true debounce=100}}></div>
    <div {{debounce true "label" debounce=100}}></div>

    {{#let (modifier DebounceModifier debounce=100) as |bound|}}
      <div {{bound true}}></div>
      <div {{bound true "label"}}></div>
    {{/let}}

    {{#let (modifier DebounceModifier true) as |bound|}}
      <div {{bound}}></div>
      <div {{bound "label" debounce=100}}></div>
    {{/let}}

    <div {{boundDebounce true}}></div>
    <div {{boundDebounce true "label" debounce=200}}></div>

    {{! @glint-expect-error: optional positional arg has the wrong type }}
    <div {{DebounceModifier true 1 debounce=100}}></div>

    {{! @glint-expect-error: missing required positional arg }}
    <div {{DebounceModifier debounce=100}}></div>
  </template>;
}
