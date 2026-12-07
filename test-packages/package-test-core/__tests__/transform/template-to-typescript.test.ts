import {
  templateToTypescript,
  TemplateToTypescriptOptions,
} from '@glint/ember-tsc/transform/template/template-to-typescript';
import { stripIndent } from 'common-tags';
import { describe, expect, test } from 'vitest';

describe('Transform: rewriteTemplate', () => {
  // Slices out the template boilerplate to return only the code representing
  // the body, to keep snapshots brief and focused.
  function templateBody(
    template: string,
    options: Omit<TemplateToTypescriptOptions, 'typesModule'> = {},
  ): string {
    let { result, errors } = templateToTypescript(template, {
      typesModule: '@glint/template',
      ...options,
    });
    if (errors.length) {
      throw new Error('Unexpected error(s): ' + errors.map((e) => e.message).join(', '));
    }

    return (result?.code ?? '')
      .split('\n')
      .slice(1, -2)
      .join('\n')
      .replace(/(^|\n) {2}/g, '$1');
  }

  describe('template boilerplate', () => {
    test('without any specified type parameters or context type', () => {
      expect(templateToTypescript('', { typesModule: '@glint/template' }).result?.code)
        .toMatchInlineSnapshot(`
          "({} as typeof import("@glint/template")).templateExpression((__glintRef__, __glintDSL__: typeof import("@glint/template")) => {
          __glintRef__; __glintDSL__;
          })"
        `);
    });

    test('given a backing value', () => {
      expect(
        templateToTypescript('', { backingValue: 'someValue', typesModule: '@glint/template' })
          .result?.code,
      ).toMatchInlineSnapshot(`
        "({} as typeof import("@glint/template")).templateForBackingValue(someValue, function(__glintRef__, __glintDSL__: typeof import("@glint/template")) {
        __glintRef__; __glintDSL__;
        })"
      `);
    });

    test('given preamble code', () => {
      let preamble = ['console.log("hello!");', 'throw new Error();'];

      expect(templateToTypescript('', { preamble, typesModule: '@glint/template' }).result?.code)
        .toMatchInlineSnapshot(`
          "({} as typeof import("@glint/template")).templateExpression((__glintRef__, __glintDSL__: typeof import("@glint/template")) => {
          console.log("hello!");
          throw new Error();
          __glintRef__; __glintDSL__;
          })"
        `);
    });
  });

  describe('directives', () => {
    test('unknown directies are reported as errors', () => {
      let template = stripIndent`
        {{! @glint-check }}
        <Foo as |bar|>
          {{hello}}
        </Foo>
      `;

      let { result, errors } = templateToTypescript(template, { typesModule: '@glint/template' });

      expect(result?.directives).toEqual([]);
      expect(errors).toEqual([
        {
          message: 'Unknown directive @glint-check',
          location: {
            start: template.indexOf('{{!'),
            end: template.indexOf('}}') + '}}'.length,
          },
        },
      ]);
    });
  });

  describe('special forms', () => {
    describe('symbol consumption', () => {
      test('implicit globals are ignored in statement position', () => {
        let body = templateBody(`{{#t true}}{{/t}}`, {
          specialForms: { t: 'if' },
        });

        expect(body).toMatchInlineSnapshot(`
          "if (true) {
          }"
        `);
      });

      // Global literal forms still emit a discarded reference to the keyword,
      // preserving hover docs and go-to-definition (as `eq`/`neq` do — #1169)
      // while the literal itself stays fresh for TypeScript. (#1180)
      test('implicit globals emit a discarded reference in expression position', () => {
        let body = templateBody(`{{obj x=123}}`, {
          specialForms: { obj: 'object-literal' },
        });

        expect(body).toMatchInlineSnapshot(`
          "(__glintDSL__.noop(__glintDSL__.Globals.obj), ({
          x: 123,
          }));"
        `);
      });

      test('explicit globals are ignored in statement position', () => {
        let body = templateBody(`{{#t true}}{{/t}}`, {
          specialForms: { t: 'if' },
          globals: ['t'],
        });

        expect(body).toMatchInlineSnapshot(`
          "if (true) {
          }"
        `);
      });

      test('explicit globals emit a discarded reference in expression position', () => {
        let body = templateBody(`{{obj x=123}}`, {
          specialForms: { obj: 'object-literal' },
          globals: ['obj'],
        });

        expect(body).toMatchInlineSnapshot(`
          "(__glintDSL__.noop(__glintDSL__.Globals.obj), ({
          x: 123,
          }));"
        `);
      });

      test('outer-scope values are consumed statement position', () => {
        let body = templateBody(`{{#t true}}{{/t}}`, {
          specialForms: { t: 'if' },
          globals: [],
        });

        expect(body).toMatchInlineSnapshot(`
          "t;
          if (true) {
          }"
        `);
      });

      test('outer-scope values are consumed in expression position', () => {
        let body = templateBody(`{{obj x=123}}`, {
          specialForms: { obj: 'object-literal' },
          globals: [],
        });

        expect(body).toMatchInlineSnapshot(`
          "(__glintDSL__.noop(obj), ({
          x: 123,
          }));"
        `);
      });
    });

    // A `{{#let}}`-bound curried component reference is cast to the
    // inference-inert invokable type when passed as an arg, so its free
    // generic (kept by `bindInvokable`) can't collapse the consuming
    // component's type-parameter inference to its constraint. Every other
    // position — including `{{yield}}` — keeps the fully-typed reference so
    // `WithBoundArgs<typeof C, K>`-shaped targets continue to work. (#1068)
    describe('curried component references (#1068)', () => {
      test('cast in arg position, untouched elsewhere', () => {
        let template = stripIndent`
          {{#let (testComponent Inner x=1) as |Bound|}}
            <Consumer @bound={{Bound}} @direct={{Inner}} />
            {{testYield Bound}}
          {{/let}}
        `;
        let specialForms = { testComponent: 'bind-invokable', testYield: 'yield' } as const;

        expect(templateBody(template, { specialForms, globals: ['testComponent', 'let'] }))
          .toMatchInlineSnapshot(`
            "{
            const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.let)((__glintDSL__.resolve(__glintDSL__.Globals.testComponent)((() => __glintDSL__.resolveForBind(Inner))(), { x: 1 , ...__glintDSL__.NamedArgsMarker }), __glintDSL__.bindInvokable(__glintDSL__.resolveForBind(Inner), { x: __glintDSL__.boundArg, ...__glintDSL__.NamedArgsMarker }))));
            {
            const [Bound] = __glintY__.blockParams["default"];
            {
            const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Consumer)({ 
            bound: (Bound as import("@glint/template").InferenceInertInvokable), 
            direct: Inner, ...__glintDSL__.NamedArgsMarker }));
            }
            (__glintDSL__.noop(testYield), __glintDSL__.yieldToBlock(__glintRef__, "default")(Bound));
            }
            __glintDSL__.Globals.let;
            }"
          `);
      });

      // The collapse this cast prevents requires a generic class component —
      // a TypeScript-only concern — and `as` casts aren't valid syntax in the
      // JS intermediate format, so untyped scripts emit the plain reference.
      test('untyped scripts are not cast', () => {
        let template = stripIndent`
          {{#let (testComponent Inner x=1) as |Bound|}}
            <Consumer @bound={{Bound}} />
          {{/let}}
        `;
        let specialForms = { testComponent: 'bind-invokable' } as const;

        expect(
          templateBody(template, {
            specialForms,
            globals: ['testComponent', 'let'],
            useJsDoc: true,
          }),
        ).toMatchInlineSnapshot(`
          "{
          const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.let)((__glintDSL__.resolve(__glintDSL__.Globals.testComponent)((() => __glintDSL__.resolveForBind(Inner))(), { x: 1 , ...__glintDSL__.NamedArgsMarker }), __glintDSL__.bindInvokable(__glintDSL__.resolveForBind(Inner), { x: __glintDSL__.boundArg, ...__glintDSL__.NamedArgsMarker }))));
          {
          const [Bound] = __glintY__.blockParams["default"];
          {
          const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Consumer)({ 
          bound: Bound, ...__glintDSL__.NamedArgsMarker }));
          }
          }
          __glintDSL__.Globals.let;
          }"
        `);
      });

      test('an inner shadowing binding is not cast', () => {
        let template = stripIndent`
          {{#let (testComponent Inner x=1) as |Bound|}}
            {{#let Other as |Bound|}}
              <Consumer @bound={{Bound}} />
            {{/let}}
          {{/let}}
        `;
        let specialForms = { testComponent: 'bind-invokable' } as const;

        expect(templateBody(template, { specialForms, globals: ['testComponent', 'let'] }))
          .toMatchInlineSnapshot(`
            "{
            const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.let)((__glintDSL__.resolve(__glintDSL__.Globals.testComponent)((() => __glintDSL__.resolveForBind(Inner))(), { x: 1 , ...__glintDSL__.NamedArgsMarker }), __glintDSL__.bindInvokable(__glintDSL__.resolveForBind(Inner), { x: __glintDSL__.boundArg, ...__glintDSL__.NamedArgsMarker }))));
            {
            const [Bound] = __glintY__.blockParams["default"];
            {
            const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.let)(Other));
            {
            const [Bound] = __glintY__.blockParams["default"];
            {
            const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Consumer)({ 
            bound: Bound, ...__glintDSL__.NamedArgsMarker }));
            }
            }
            __glintDSL__.Globals.let;
            }
            }
            __glintDSL__.Globals.let;
            }"
          `);
      });
    });

    // The `fn` keyword emits as a plain call, so it keeps its slot's
    // contextual type (#1247). Inside a `bind-invokable` keyword it appears
    // only in the keyword half of the comma pair: the `bindInvokable` half
    // emits `boundArg` for every named-arg value (#1147).
    describe('{{fn}} (bind-positional)', () => {
      test('in top-level position', () => {
        let template = '{{testFn foo 123}}';
        let specialForms = { testFn: 'bind-positional' } as const;

        expect(templateBody(template, { specialForms, globals: ['testFn'] })).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(__glintDSL__.Globals.testFn)(foo, 123));"`,
        );
      });

      test('in a subexpression inside another invocation', () => {
        let template = '{{someHelper (testFn foo 123)}}';
        let specialForms = { testFn: 'bind-positional' } as const;

        expect(templateBody(template, { specialForms, globals: ['testFn'] })).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(someHelper)(__glintDSL__.resolve(__glintDSL__.Globals.testFn)(foo, 123)));"`,
        );
      });

      test('as an imported (non-global) binding', () => {
        let template = '{{testFn foo}}';
        let specialForms = { testFn: 'bind-positional' } as const;

        expect(templateBody(template, { specialForms, globals: [] })).toMatchInlineSnapshot(
          `"(__glintDSL__.noop(testFn), __glintDSL__.emitContent(__glintDSL__.resolve(testFn)(foo)));"`,
        );
      });

      test('inside a bind-invokable keyword', () => {
        let template = '{{testComponent Foo onChange=(testFn foo 123)}}';
        let specialForms = { testFn: 'bind-positional', testComponent: 'bind-invokable' } as const;

        expect(
          templateBody(template, { specialForms, globals: ['testFn', 'testComponent'] }),
        ).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent((__glintDSL__.resolve(__glintDSL__.Globals.testComponent)((() => __glintDSL__.resolveForBind(Foo))(), { onChange: __glintDSL__.resolve(__glintDSL__.Globals.testFn)(foo, 123) , ...__glintDSL__.NamedArgsMarker }), __glintDSL__.bindInvokable(__glintDSL__.resolveForBind(Foo), { onChange: __glintDSL__.boundArg, ...__glintDSL__.NamedArgsMarker })));"`,
        );
      });
    });

    describe('{{if}}', () => {
      test('without an alternate', () => {
        let template = '{{testIf @foo "ok"}}';
        let specialForms = { testIf: 'if' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(
          `"(__glintRef__.args.foo) ? ("ok") : (undefined);"`,
        );
      });

      test('with an alternate', () => {
        let template = '{{testIf @foo "ok" "nope"}}';
        let specialForms = { testIf: 'if' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(
          `"(__glintRef__.args.foo) ? ("ok") : ("nope");"`,
        );
      });
    });

    describe('{{unless}}', () => {
      test('without an alternate', () => {
        let template = '{{testUnless @foo "ok"}}';
        let specialForms = { testUnless: 'if-not' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(
          `"!(__glintRef__.args.foo) ? ("ok") : (undefined);"`,
        );
      });

      test('with an alternate', () => {
        let template = '{{testUnless @foo "ok" "nope"}}';
        let specialForms = { testUnless: 'if-not' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(
          `"!(__glintRef__.args.foo) ? ("ok") : ("nope");"`,
        );
      });
    });

    describe('{{#if}}', () => {
      test('without an {{else}}', () => {
        let template = stripIndent`
          {{#testIf @foo}}
            {{@ok}}
          {{/testIf}}
        `;

        let specialForms = { testIf: 'if' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(`
          "if (__glintRef__.args.foo) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.ok)());
          }"
        `);
      });

      test('with an {{else}}', () => {
        let template = stripIndent`
          {{#testIf @foo}}
            {{@ok}}
          {{else}}
            {{@noGood}}
          {{/testIf}}
        `;

        let specialForms = { testIf: 'if' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(`
          "if (__glintRef__.args.foo) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.ok)());
          } else {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.noGood)());
          }"
        `);
      });

      test('with {{else if ...}}', () => {
        let template = stripIndent`
          {{#testIf @foo}}
            {{@ok}}
          {{else testIf @bar}}
            {{@noGood}}
          {{else}}
            {{@done}}
          {{/testIf}}
        `;

        let specialForms = { testIf: 'if' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(`
          "if (__glintRef__.args.foo) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.ok)());
          } else {
          if (__glintRef__.args.bar) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.noGood)());
          } else {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.done)());
          }
          }"
        `);
      });

      test('with {{else someOtherIdentifier}}', () => {
        let template = stripIndent`
          {{#testIf @foo}}
            {{@ok}}
          {{else doAThing as |ok|}}
            {{ok}}
          {{else}}
            {{@nevermind}}
          {{/testIf}}
        `;

        let specialForms = { testIf: 'if' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(`
          "if (__glintRef__.args.foo) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.ok)());
          } else {
          {
          const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.doAThing)());
          {
          const [ok] = __glintY__.blockParams["default"];
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(ok)());
          }
          {
          const [] = __glintY__.blockParams["else"];
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.nevermind)());
          }
          __glintDSL__.Globals.doAThing;
          }
          }"
        `);
      });
    });

    describe('{{#unless}}', () => {
      test('without an {{else}}', () => {
        let template = stripIndent`
          {{#testUnless @foo}}
            {{@ok}}
          {{/testUnless}}
        `;

        let specialForms = { testUnless: 'if-not' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(`
          "if (!(__glintRef__.args.foo)) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.ok)());
          }"
        `);
      });

      test('with an {{else}}', () => {
        let template = stripIndent`
          {{#testUnless @foo}}
            {{@ok}}
          {{else}}
            {{@noGood}}
          {{/testUnless}}
        `;

        let specialForms = { testUnless: 'if-not' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(`
          "if (!(__glintRef__.args.foo)) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.ok)());
          } else {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.noGood)());
          }"
        `);
      });
    });

    describe('{{yield}}', () => {
      test('default {{yield}}', () => {
        let template = stripIndent`
          {{testYield 123 this.message}}
        `;

        let specialForms = { testYield: 'yield' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(
          `"__glintDSL__.yieldToBlock(__glintRef__, "default")(123, __glintRef__.this.message);"`,
        );
      });

      test('{{yield}} to a named block', () => {
        let template = stripIndent`
          {{testYield 123 to="body"}}
        `;

        let specialForms = { testYield: 'yield' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(
          `"__glintDSL__.yieldToBlock(__glintRef__, "body")(123);"`,
        );
      });

      test('{{yield}} to else', () => {
        let template = stripIndent`
          {{testYield 123 to="else"}}
        `;

        let specialForms = { testYield: 'yield' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(
          `"__glintDSL__.yieldToBlock(__glintRef__, "else")(123);"`,
        );
      });

      test('{{yield}} to inverse', () => {
        let template = stripIndent`
          {{testYield 123 to="inverse"}}
        `;

        let specialForms = { testYield: 'yield' } as const;

        expect(templateBody(template, { specialForms })).toMatchInlineSnapshot(
          `"__glintDSL__.yieldToBlock(__glintRef__, "else")(123);"`,
        );
      });
    });

    describe('{{array}}', () => {
      test('without values', () => {
        let template = stripIndent`
          {{testArray}}
        `;

        let specialForms = { testArray: 'array-literal' } as const;

        expect(templateBody(template, { globals: [], specialForms })).toMatchInlineSnapshot(
          '"(__glintDSL__.noop(testArray), []);"',
        );
      });

      test('with values', () => {
        let template = stripIndent`
          {{testArray 1 true "free"}}
        `;

        let specialForms = { testArray: 'array-literal' } as const;

        expect(templateBody(template, { globals: [], specialForms })).toMatchInlineSnapshot(
          `"(__glintDSL__.noop(testArray), [1, true, "free"]);"`,
        );
      });

      test('within a subexpression', () => {
        let template = stripIndent`
          {{log (testArray 1 true "free")}}
        `;

        let specialForms = { testArray: 'array-literal' } as const;

        expect(templateBody(template, { globals: [], specialForms })).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(log)((__glintDSL__.noop(testArray), [1, true, "free"])));"`,
        );
      });
    });

    describe('{{hash}}', () => {
      test('without values', () => {
        let template = stripIndent`
          {{testHash}}
        `;

        let specialForms = { testHash: 'object-literal' } as const;

        expect(templateBody(template, { globals: [], specialForms })).toMatchInlineSnapshot(
          '"(__glintDSL__.noop(testHash), {});"',
        );
      });

      test('with values', () => {
        let template = stripIndent`
          {{testHash a=1 b="ok"}}
        `;

        let specialForms = { testHash: 'object-literal' } as const;

        expect(templateBody(template, { globals: [], specialForms })).toMatchInlineSnapshot(`
          "(__glintDSL__.noop(testHash), ({
          a: 1,
          b: "ok",
          }));"
        `);
      });

      test('within a subexpression', () => {
        let template = stripIndent`
          {{log (testHash a=1 b="ok")}}
        `;

        let specialForms = { testHash: 'object-literal' } as const;

        expect(templateBody(template, { globals: [], specialForms })).toMatchInlineSnapshot(`
          "__glintDSL__.emitContent(__glintDSL__.resolve(log)((__glintDSL__.noop(testHash), ({
          a: 1,
          b: "ok",
          }))));"
        `);
      });

      // The 7.1 built-in `hash` keyword is a global object-literal special
      // form. It still emits a discarded reference to the keyword (preserving
      // hover docs and go-to-definition on `Globals`), followed by a fresh
      // object literal. (#1180)
      test('as a global keyword', () => {
        let template = stripIndent`
          {{log (testHash a=1 b="ok")}}
        `;

        let specialForms = { testHash: 'object-literal' } as const;

        expect(templateBody(template, { globals: ['testHash'], specialForms }))
          .toMatchInlineSnapshot(`
          "__glintDSL__.emitContent(__glintDSL__.resolve(log)((__glintDSL__.noop(__glintDSL__.Globals.testHash), ({
          a: 1,
          b: "ok",
          }))));"
        `);
      });
    });

    describe('{{eq}}', () => {
      test('emits ===', () => {
        let template = stripIndent`
          {{log (testEq 1 2)}}
        `;

        expect(
          templateBody(template, { globals: ['testEq'], specialForms: { testEq: '===' } }),
        ).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(log)(((__glintDSL__.noop(__glintDSL__.Globals.testEq), 1) === 2)));"`,
        );
      });
    });

    describe('{{neq}}', () => {
      test('emits !==', () => {
        let template = stripIndent`
          {{log (testNeq 1 2)}}
        `;

        expect(
          templateBody(template, { globals: ['testNeq'], specialForms: { testNeq: '!==' } }),
        ).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(log)(((__glintDSL__.noop(__glintDSL__.Globals.testNeq), 1) !== 2)));"`,
        );
      });
    });

    describe('{{and}}', () => {
      test('with two arguments', () => {
        let template = stripIndent`
        {{log (testAnd 1 2)}}
        `;

        expect(
          templateBody(template, { globals: ['testAnd'], specialForms: { testAnd: '&&' } }),
        ).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(log)(((__glintDSL__.noop(__glintDSL__.Globals.testAnd), 1) && 2)));"`,
        );
      });

      test('with three arguments', () => {
        let template = stripIndent`
        {{log (testAnd 1 2 3)}}
        `;

        expect(
          templateBody(template, { globals: ['testAnd'], specialForms: { testAnd: '&&' } }),
        ).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(log)(((__glintDSL__.noop(__glintDSL__.Globals.testAnd), 1) && 2 && 3)));"`,
        );
      });
    });

    describe('{{or}}', () => {
      test('with two arguments', () => {
        let template = stripIndent`
        {{log (testOr 1 2)}}
        `;

        expect(
          templateBody(template, { globals: ['testOr'], specialForms: { testOr: '||' } }),
        ).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(log)(((__glintDSL__.noop(__glintDSL__.Globals.testOr), 1) || 2)));"`,
        );
      });

      test('with three arguments', () => {
        let template = stripIndent`
        {{log (testOr 1 2 3)}}
        `;

        expect(
          templateBody(template, { globals: ['testOr'], specialForms: { testOr: '||' } }),
        ).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(log)(((__glintDSL__.noop(__glintDSL__.Globals.testOr), 1) || 2 || 3)));"`,
        );
      });
    });

    describe('{{not}}', () => {
      test('with one argument', () => {
        let template = stripIndent`
        {{log (testNot 1)}}
        `;

        expect(
          templateBody(template, { globals: ['testNot'], specialForms: { testNot: '!' } }),
        ).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(log)(!(__glintDSL__.noop(__glintDSL__.Globals.testNot), 1)));"`,
        );
      });
    });

    // The discarded keyword reference (kept for hover/go-to-definition) is
    // attached to the operator's *first operand* rather than wrapping the whole
    // expression, so the operator stays at the top level of the emitted `if (…)`
    // condition and TypeScript's control-flow analysis still narrows the
    // operands inside the block. (#1169)
    describe('operator special forms keep narrowing in a condition', () => {
      test('{{#if (and …)}} emits `((noop(and), a) && b)` as the condition', () => {
        let template = stripIndent`
          {{#testIf (testAnd @a @b)}}{{@ok}}{{/testIf}}
        `;

        expect(
          templateBody(template, {
            globals: ['testIf', 'testAnd'],
            specialForms: { testIf: 'if', testAnd: '&&' },
          }),
        ).toMatchInlineSnapshot(`
          "if (((__glintDSL__.noop(__glintDSL__.Globals.testAnd), __glintRef__.args.a) && __glintRef__.args.b)) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.ok)());
          }"
        `);
      });

      test('{{#if (or …)}} emits `((noop(or), a) || b)` as the condition', () => {
        let template = stripIndent`
          {{#testIf (testOr @a @b)}}{{@ok}}{{/testIf}}
        `;

        expect(
          templateBody(template, {
            globals: ['testIf', 'testOr'],
            specialForms: { testIf: 'if', testOr: '||' },
          }),
        ).toMatchInlineSnapshot(`
          "if (((__glintDSL__.noop(__glintDSL__.Globals.testOr), __glintRef__.args.a) || __glintRef__.args.b)) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.ok)());
          }"
        `);
      });

      test('{{#if (eq …)}} emits `((noop(eq), a) === b)` as the condition', () => {
        let template = stripIndent`
          {{#testIf (testEq @a @b)}}{{@ok}}{{/testIf}}
        `;

        expect(
          templateBody(template, {
            globals: ['testIf', 'testEq'],
            specialForms: { testIf: 'if', testEq: '===' },
          }),
        ).toMatchInlineSnapshot(`
          "if (((__glintDSL__.noop(__glintDSL__.Globals.testEq), __glintRef__.args.a) === __glintRef__.args.b)) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.ok)());
          }"
        `);
      });

      test('{{#if (not …)}} emits `!(noop(not), a)` as the condition', () => {
        let template = stripIndent`
          {{#testIf (testNot @a)}}{{@ok}}{{/testIf}}
        `;

        expect(
          templateBody(template, {
            globals: ['testIf', 'testNot'],
            specialForms: { testIf: 'if', testNot: '!' },
          }),
        ).toMatchInlineSnapshot(`
          "if (!(__glintDSL__.noop(__glintDSL__.Globals.testNot), __glintRef__.args.a)) {
          __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.ok)());
          }"
        `);
      });
    });
  });

  describe('inline curlies', () => {
    describe('paths', () => {
      describe('path types', () => {
        test('out-of-scope identifier', () => {
          let template = '{{message}}';

          expect(templateBody(template)).toMatchInlineSnapshot(
            `"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintDSL__.Globals.message)());"`,
          );
        });

        test('in-scope identifier', () => {
          let template = '{{message}}';

          expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(
            '"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(message)());"',
          );
        });

        test('chained path', () => {
          let template = '{{obj.foo.bar}}';

          expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(
            '"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(obj?.foo?.bar)());"',
          );
        });

        test('chained path with a spinal-case key', () => {
          let template = '{{obj.foo-bar.baz}}';

          expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(
            `"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(obj?.["foo-bar"]?.baz)());"`,
          );
        });

        test('chained path with a $ as the first character of a property', () => {
          let template = '{{obj.$foo.baz}}';

          expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(
            `"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(obj?.$foo?.baz)());"`,
          );
        });

        test('`this` path', () => {
          let template = '{{this}}';

          expect(templateBody(template)).toMatchInlineSnapshot(
            `"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.this)());"`,
          );
        });

        test('chained `this` path', () => {
          let template = '{{this.foo.bar}}';

          expect(templateBody(template)).toMatchInlineSnapshot(
            `"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.this.foo?.bar)());"`,
          );
        });

        test('chained `this` path with a spinal-case key', () => {
          let template = '{{this.foo-bar}}';

          expect(templateBody(template)).toMatchInlineSnapshot(
            `"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.this["foo-bar"])());"`,
          );
        });

        // An expression template inside a class member (e.g. a field
        // initializer) sees the lexical `this` of its position, so `{{this.*}}`
        // references `this` directly rather than the template context (#1182).
        // Everywhere else, `this` must stay on `__glintRef__` so contextual
        // typing (e.g. `typeTest` from `@glint/type-test`) can supply it (#1186).
        test('`this` path with lexicalThis', () => {
          let template = '{{this.foo}}';

          expect(templateBody(template, { lexicalThis: true })).toMatchInlineSnapshot(
            `"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(this.foo)());"`,
          );
        });

        test('`@arg` path', () => {
          let template = '{{@foo}}';

          expect(templateBody(template)).toMatchInlineSnapshot(
            '"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.foo)());"',
          );
        });

        test('`@arg` path with a spinal-case name', () => {
          let template = '{{@foo-bar}}';

          expect(templateBody(template)).toMatchInlineSnapshot(
            `"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args["foo-bar"])());"`,
          );
        });

        test('passed as an attr', () => {
          let template = '<Foo data-bar={{helper param=true}} />';

          expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(`
            "{
            const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Foo)());
            __glintDSL__.applyAttributes(__glintY__.element, {
            "data-bar": __glintDSL__.resolve(helper)({ param: true , ...__glintDSL__.NamedArgsMarker }),
            });
            }"
          `);
        });

        test('passed as an @arg', () => {
          let template = '<Foo @bar={{helper param=true}} />';

          expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(`
            "{
            const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Foo)({ 
            bar: __glintDSL__.resolve(helper)({ param: true , ...__glintDSL__.NamedArgsMarker }), ...__glintDSL__.NamedArgsMarker }));
            }"
          `);
        });
      });

      describe('path locations', () => {
        test('top-level', () => {
          let template = '{{@input}}';

          expect(templateBody(template)).toMatchInlineSnapshot(
            '"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.input)());"',
          );
        });

        test('passed to an attribute', () => {
          let template = '<div data-attr={{@input}}></div>';

          expect(templateBody(template)).toMatchInlineSnapshot(`
            "{
            __glintDSL__.noop(__glintDSL__.elementTypes.div);
            __glintDSL__.noop(__glintDSL__.elementTypes["div"]);
            const __glintY__ = __glintDSL__.emitElement("div");
            __glintDSL__.applyTagAttributes(__glintY__, {
            "data-attr": __glintDSL__.resolveOrReturn(__glintRef__.args.input)(),
            });
            }"
          `);
        });

        test('in a concat statement', () => {
          let template = '<div data-attr="hello, {{@input}}"></div>';

          expect(templateBody(template)).toMatchInlineSnapshot(`
            "{
            __glintDSL__.noop(__glintDSL__.elementTypes.div);
            __glintDSL__.noop(__glintDSL__.elementTypes["div"]);
            const __glintY__ = __glintDSL__.emitElement("div");
            __glintDSL__.applyTagAttributes(__glintY__, {
            "data-attr": \`\${__glintDSL__.resolveOrReturn(__glintRef__.args.input)()}\`,
            });
            }"
          `);
        });

        describe('passed to an @arg', () => {
          test('an @arg', () => {
            let template = '<Greet @message={{@arg}} />';

            expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(`
              "{
              const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Greet)({ 
              message: __glintRef__.args.arg, ...__glintDSL__.NamedArgsMarker }));
              }"
            `);
          });

          test('a global identifier', () => {
            let template = '<Greet @message={{foo}} />';

            expect(templateBody(template, { globals: ['foo'] })).toMatchInlineSnapshot(`
              "{
              const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Greet)({ 
              message: __glintDSL__.resolveOrReturn(__glintDSL__.Globals.foo)(), ...__glintDSL__.NamedArgsMarker }));
              }"
            `);
          });

          test('an in-scope identifier', () => {
            let template = '<Greet @message={{foo}} />';

            expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(`
              "{
              const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Greet)({ 
              message: foo, ...__glintDSL__.NamedArgsMarker }));
              }"
            `);
          });

          test('a shadowed global identifier', () => {
            let template = '{{#let foo as |bar|}}<Greet @message={{bar}} />{{/let}}';

            expect(templateBody(template, { globals: ['let', 'foo'] })).toMatchInlineSnapshot(`
              "{
              const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.let)(__glintDSL__.Globals.foo));
              {
              const [bar] = __glintY__.blockParams["default"];
              {
              const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Greet)({ 
              message: bar, ...__glintDSL__.NamedArgsMarker }));
              }
              }
              __glintDSL__.Globals.let;
              }"
            `);
          });
        });

        test('as a subexpression', () => {
          let template = '{{(@foo)}}';

          expect(templateBody(template)).toMatchInlineSnapshot(
            '"__glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintDSL__.resolve(__glintRef__.args.foo)())());"',
          );
        });
      });
    });

    describe('literals', () => {
      test('{{true}}', () => {
        expect(templateBody('{{true}}')).toMatchInlineSnapshot(`"true;"`);
      });

      test('{{false}}', () => {
        expect(templateBody('{{false}}')).toMatchInlineSnapshot(`"false;"`);
      });

      test('{{null}}', () => {
        expect(templateBody('{{null}}')).toMatchInlineSnapshot(`"null;"`);
      });

      test('{{undefined}}', () => {
        expect(templateBody('{{undefined}}')).toMatchInlineSnapshot(`"undefined;"`);
      });

      test('numbers', () => {
        expect(templateBody('{{123}}')).toMatchInlineSnapshot(`"123;"`);
      });

      test('strings', () => {
        expect(templateBody('{{"hello"}}')).toMatchInlineSnapshot(`""hello";"`);
      });
    });

    describe('helper and inline-curly component invocations', () => {
      test('positional params', () => {
        let template = '{{doSomething "hello" 123}}';

        expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(doSomething)("hello", 123));"`,
        );
      });

      test('named params', () => {
        let template = '{{doSomething a=123 b="ok"}}';

        expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(doSomething)({ a: 123, b: "ok" , ...__glintDSL__.NamedArgsMarker }));"`,
        );
      });

      test('named and positional params', () => {
        let template = '{{doSomething "one" true 3 four=4}}';

        expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(
          `"__glintDSL__.emitContent(__glintDSL__.resolve(doSomething)("one", true, 3, { four: 4 , ...__glintDSL__.NamedArgsMarker }));"`,
        );
      });
    });
  });

  describe('modifiers', () => {
    test('on a plain element', () => {
      let template = `<div {{modifier foo="bar"}}></div>`;

      expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(`
        "{
        __glintDSL__.noop(__glintDSL__.elementTypes.div);
        __glintDSL__.noop(__glintDSL__.elementTypes["div"]);
        const __glintY__ = __glintDSL__.emitElement("div");
        __glintDSL__.applyModifier(__glintDSL__.resolve(modifier)(__glintY__.element, { foo: "bar" , ...__glintDSL__.NamedArgsMarker }));
        }"
      `);
    });

    test('on a component', () => {
      let template = `<MyComponent {{modifier foo="bar"}}/>`;

      expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(MyComponent)());
        __glintDSL__.applyModifier(__glintDSL__.resolve(modifier)(__glintY__.element, { foo: "bar" , ...__glintDSL__.NamedArgsMarker }));
        }"
      `);
    });
  });

  describe('subexpressions', () => {
    test('resolution', () => {
      let template = `<div data-attr={{concat (foo 1) (foo true)}}></div>`;

      expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(`
        "{
        __glintDSL__.noop(__glintDSL__.elementTypes.div);
        __glintDSL__.noop(__glintDSL__.elementTypes["div"]);
        const __glintY__ = __glintDSL__.emitElement("div");
        __glintDSL__.applyTagAttributes(__glintY__, {
        "data-attr": __glintDSL__.resolve(concat)(__glintDSL__.resolve(foo)(1), __glintDSL__.resolve(foo)(true)),
        });
        }"
      `);
    });
  });

  describe('block curlies', () => {
    test('invocation with a default block', () => {
      let template = stripIndent`
        {{#foo as |bar baz|}}
          {{bar}}: {{baz}}
        {{/foo}}
      `;

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.foo)());
        {
        const [bar, baz] = __glintY__.blockParams["default"];
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(bar)());
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(baz)());
        }
        __glintDSL__.Globals.foo;
        }"
      `);
    });

    test('invocation with an else block', () => {
      let template = stripIndent`
        {{#foo as |bar baz|}}
          {{bar}}: {{baz}}
        {{else}}
          {{@oh}}
        {{/foo}}
      `;

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.foo)());
        {
        const [bar, baz] = __glintY__.blockParams["default"];
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(bar)());
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(baz)());
        }
        {
        const [] = __glintY__.blockParams["else"];
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.oh)());
        }
        __glintDSL__.Globals.foo;
        }"
      `);
    });

    test('chained else', () => {
      let template = stripIndent`
        {{#foo as |bar baz|}}
          {{bar}}: {{baz}}
        {{else}}
          {{@oh}}
        {{/foo}}
      `;

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.foo)());
        {
        const [bar, baz] = __glintY__.blockParams["default"];
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(bar)());
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(baz)());
        }
        {
        const [] = __glintY__.blockParams["else"];
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.oh)());
        }
        __glintDSL__.Globals.foo;
        }"
      `);
    });
  });

  describe('plain elements', () => {
    test('with programmatic contents', () => {
      let template = '<div>{{@foo}}</div>';

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        __glintDSL__.noop(__glintDSL__.elementTypes.div);
        __glintDSL__.noop(__glintDSL__.elementTypes["div"]);
        const __glintY__ = __glintDSL__.emitElement("div");
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.foo)());
        }"
      `);
    });

    test('with mustache attrs', () => {
      let template = '<div data-foo={{@foo}}></div>';

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        __glintDSL__.noop(__glintDSL__.elementTypes.div);
        __glintDSL__.noop(__glintDSL__.elementTypes["div"]);
        const __glintY__ = __glintDSL__.emitElement("div");
        __glintDSL__.applyTagAttributes(__glintY__, {
        "data-foo": __glintDSL__.resolveOrReturn(__glintRef__.args.foo)(),
        });
        }"
      `);
    });

    test('with interpolated attrs', () => {
      let template = '<div data-foo="value-{{@foo}}-{{@bar}}"></div>';

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        __glintDSL__.noop(__glintDSL__.elementTypes.div);
        __glintDSL__.noop(__glintDSL__.elementTypes["div"]);
        const __glintY__ = __glintDSL__.emitElement("div");
        __glintDSL__.applyTagAttributes(__glintY__, {
        "data-foo": \`\${__glintDSL__.resolveOrReturn(__glintRef__.args.foo)()}\${__glintDSL__.resolveOrReturn(__glintRef__.args.bar)()}\`,
        });
        }"
      `);
    });

    function formControls(template: string): string | undefined {
      return templateBody(template, {
        specialForms: { if: 'if', unless: 'if-not' },
      })
        .split('\n')
        .find((line) => line.includes('emitFormElement'));
    }

    test('form with named controls', () => {
      let template = stripIndent`
        <form>
          <input name="from">
          {{#if @withTo}}<input name="to">{{/if}}
          {{#let @value as |value|}}<input name="value" value={{value}}>{{/let}}
          {{#each @list as |item|}}<input name="item" value={{item}}>{{else}}<input name="empty">{{/each}}
          {{#in-element @target}}<input name="outside">{{/in-element}}
          <Field><select name="connector"></select></Field>
          <input name="size" type="radio"><input name="size" type="radio">
          <input name={{@dynamic}}>
          <input name="elsewhere" form="other">
          <iframe name="frame"></iframe>
        </form>
      `;

      expect(formControls(template)).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "from": globalThis.HTMLElementTagNameMap["input"]; "to"?: globalThis.HTMLElementTagNameMap["input"]; "value": globalThis.HTMLElementTagNameMap["input"]; "empty"?: globalThis.HTMLElementTagNameMap["input"]; "connector"?: globalThis.HTMLElementTagNameMap["select"] | globalThis.RadioNodeList; "size": globalThis.RadioNodeList; }>("form");"`,
      );
    });

    test('form with controls in exclusive branches', () => {
      let template = stripIndent`
        <form>
          {{#if @a}}<input name="all">{{else if @b}}<select name="all"></select>{{else}}<input name="all">{{/if}}
          {{#if @a}}<input name="some">{{else if @b}}<input name="some">{{/if}}
          {{#if @a}}<input name="pair"><input name="pair">{{else}}<input name="pair">{{/if}}
        </form>
      `;

      expect(formControls(template)).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "all": globalThis.HTMLElementTagNameMap["input"] | globalThis.HTMLElementTagNameMap["select"]; "some"?: globalThis.HTMLElementTagNameMap["input"]; "pair": globalThis.HTMLElementTagNameMap["input"] | globalThis.RadioNodeList; }>("form");"`,
      );
    });

    test('form controls found by id', () => {
      let template = stripIndent`
        <form>
          <input id="title" name="title">
          <select name="role"></select><input id="role" name="other">
        </form>
      `;

      expect(formControls(template)).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "title": globalThis.HTMLElementTagNameMap["input"]; "role": globalThis.RadioNodeList; "other": globalThis.HTMLElementTagNameMap["input"]; }>("form");"`,
      );
    });

    test('form controls rendered by components', () => {
      let template = stripIndent`
        <form>
          <Toggle name="toggle" />
          <UI.Input name="input" />
          <this.Field name="field" />
          {{#let @component as |Yielded|}}<Yielded name="yielded" />{{/let}}
          <my-input name="custom"></my-input>
        </form>
      `;

      expect(formControls(template)).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "toggle"?: unknown; "input"?: unknown; "field"?: unknown; "yielded"?: unknown; "custom"?: unknown; }>("form");"`,
      );
    });

    test('form controls the collection does not name', () => {
      let template = stripIndent`
        <form id="own">
          <input name="0"><input name="constructor"><input type="IMAGE" name="go">
          <input name="when" type={{@type}}>
          <input name="here" form="own"><input name="maybe" form={{@form}}>
          <input name="radio" type="Radio" value="a">
        </form>
      `;

      expect(formControls(template)).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "when"?: globalThis.HTMLElementTagNameMap["input"]; "here"?: globalThis.HTMLElementTagNameMap["input"]; "maybe"?: globalThis.HTMLElementTagNameMap["input"]; "radio": globalThis.HTMLElementTagNameMap["input"]; }>("form");"`,
      );
    });

    test('form with an element named elements', () => {
      expect(formControls('<form><input name="elements"><input name="from"></form>')).toBe(
        undefined,
      );
      expect(formControls('<form><img id="elements"><input name="from"></form>')).toBe(undefined);
      expect(formControls('<form><Field name="elements" /><input name="from"></form>')).toBe(
        undefined,
      );
      expect(
        formControls('<form><textArea name="elements"></textArea><input name="from"></form>'),
      ).toBe(undefined);
      expect(formControls('<form><iMg id="elements" /><input name="from"></form>')).toBe(undefined);
      expect(
        formControls('<form id="a"><img name="elements" form="b"><input name="from"></form>'),
      ).toBe(undefined);
      expect(
        formControls(
          '<form><Fields as |field|><field name="elements" /></Fields><input name="from"></form>',
        ),
      ).toBe(undefined);
      expect(
        formControls(
          '<form><input name="elements" type="image" ...attributes><input name="from"></form>',
        ),
      ).toBe(undefined);
      expect(
        formControls(
          '<form><div id="elements"></div><a name="elements"></a><input type="image" name="elements"><input name="from"></form>',
        ),
      ).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "from": globalThis.HTMLElementTagNameMap["input"]; }>("form");"`,
      );
    });

    test('form with conditional and repeated groups', () => {
      let template = stripIndent`
        <form>
          {{#if @a}}<input name="size" type="radio" value="s"><input name="size" type="radio" value="l">{{/if}}
          {{#if @a}}<select name="mixed"></select>{{/if}}<input name="mixed">
          {{#each @list}}<input name="row">{{else}}<input name="row">{{/each}}
          {{#each @list}}<input name="many">{{/each}}
        </form>
      `;

      expect(formControls(template)).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "size"?: globalThis.RadioNodeList & { value: "s" | "l" | "" }; "mixed": globalThis.HTMLElementTagNameMap["input"] | globalThis.RadioNodeList; "row": globalThis.HTMLElementTagNameMap["input"] | globalThis.RadioNodeList; "many"?: globalThis.HTMLElementTagNameMap["input"] | globalThis.RadioNodeList; }>("form");"`,
      );
    });

    test('form with an imported each', () => {
      let code = templateBody(
        '<form>{{#each @list}}<input name="row">{{else}}<input name="row">{{/each}}</form>',
        {
          globals: ['if'],
        },
      );
      expect(
        code.split('\n').find((line) => line.includes('emitFormElement')),
      ).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "row"?: globalThis.HTMLElementTagNameMap["input"] | globalThis.RadioNodeList; }>("form");"`,
      );
    });

    test('form controls in a block param named form', () => {
      let template = stripIndent`
        <form>
          <Fields as |form|><form name="field" /></Fields>
          <form><input name="nested"></form>
        </form>
      `;

      expect(formControls(template)).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "field"?: unknown; }>("form");"`,
      );
    });

    test('form controls with duplicate attributes', () => {
      expect(
        formControls('<form><input name="a" name="b" type="image" type="text"></form>'),
      ).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "b": globalThis.HTMLElementTagNameMap["input"]; }>("form");"`,
      );
    });

    test('form controls joining a form by its id', () => {
      expect(
        formControls(
          '<form ...attributes><input name="a" form="x"><input name="b" form=""></form>',
        ),
      ).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "a"?: globalThis.HTMLElementTagNameMap["input"]; }>("form");"`,
      );
      expect(
        formControls('<form id={{@id}}><input name="a" form="x"></form>'),
      ).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "a"?: globalThis.HTMLElementTagNameMap["input"]; }>("form");"`,
      );
    });

    test('two forms with different controls', () => {
      let code = templateBody(
        '<form><input name="a"></form><form><select name="b"></select></form>',
      );
      expect(code.split('\n').filter((line) => line.includes('emitFormElement')))
        .toMatchInlineSnapshot(`
        [
          "const __glintY__ = __glintDSL__.emitFormElement<{ "a": globalThis.HTMLElementTagNameMap["input"]; }>("form");",
          "const __glintY__ = __glintDSL__.emitFormElement<{ "b": globalThis.HTMLElementTagNameMap["select"]; }>("form");",
        ]
      `);
    });

    test('form controls in a special form from an import', () => {
      let code = templateBody(
        '<form>{{#maybe @a}}<input name="x">{{else}}<input name="x">{{/maybe}}</form>',
        { globals: [], specialForms: { maybe: 'if' } },
      );
      expect(
        code.split('\n').find((line) => line.includes('emitFormElement')),
      ).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "x": globalThis.HTMLElementTagNameMap["input"]; }>("form");"`,
      );
    });

    test('form controls a component may render', () => {
      let template = stripIndent`
        <form>
          <Input @type="image" name="go" />
          <Toggle form="other" name="other" />
          <Fieldset><input type="radio" name="size" value="s"><input type="radio" name="size" value="l"></Fieldset>
        </form>
      `;

      expect(formControls(template)).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "go"?: unknown; "other"?: unknown; "size"?: globalThis.RadioNodeList & { value: "s" | "l" | "" }; }>("form");"`,
      );
    });

    test('form controls in mixed case', () => {
      expect(formControls('<form><textArea name="notes"></textArea></form>')).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "notes": globalThis.HTMLElementTagNameMap["textarea"]; }>("form");"`,
      );
    });

    test('form controls with upper-case attributes', () => {
      expect(
        formControls('<form><input TYPE="image" NAME="go"><input Name="from"></form>'),
      ).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "from": globalThis.HTMLElementTagNameMap["input"]; }>("form");"`,
      );
    });

    test('form in an untyped script', () => {
      let template = '<form><input name="from"></form>';
      expect(templateBody(template, { useJsDoc: true })).toContain('emitElement("form")');
    });

    test('form controls with a dynamic type', () => {
      let template = stripIndent`
        <form>
          <input name="text" type={{if @a "text" "password"}}>
          <input name="maybe" type={{if @a "date"}}>
          <input name="image" type={{if @a "image" "text"}}>
          <input name="unknown" type={{@type}}>
          <input name="never" type={{unless @a "image" "image"}}>
        </form>
      `;

      expect(formControls(template)).toMatchInlineSnapshot(
        `"const __glintY__ = __glintDSL__.emitFormElement<{ "text": globalThis.HTMLElementTagNameMap["input"]; "maybe": globalThis.HTMLElementTagNameMap["input"]; "image"?: globalThis.HTMLElementTagNameMap["input"]; "unknown"?: globalThis.HTMLElementTagNameMap["input"]; }>("form");"`,
      );
    });

    test('form without named controls', () => {
      let template = '<form><input></form>';

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        __glintDSL__.noop(__glintDSL__.elementTypes.form);
        __glintDSL__.noop(__glintDSL__.elementTypes["form"]);
        const __glintY__ = __glintDSL__.emitElement("form");
        {
        __glintDSL__.noop(__glintDSL__.elementTypes.input);
        __glintDSL__.noop(__glintDSL__.elementTypes["input"]);
        const __glintY__ = __glintDSL__.emitElement("input");
        }
        }"
      `);
    });

    test('with splattributes', () => {
      let template = '<div ...attributes></div>';

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        __glintDSL__.noop(__glintDSL__.elementTypes.div);
        __glintDSL__.noop(__glintDSL__.elementTypes["div"]);
        const __glintY__ = __glintDSL__.emitElement("div");
        __glintDSL__.applySplattributes(__glintRef__.element, __glintY__.element);
        }"
      `);
    });

    test('splattributes: diagnostic on __glintRef__.element maps back to ...attributes', () => {
      let template = '<div ...attributes></div>';
      let { result } = templateToTypescript(template, { typesModule: '@glint/template' });
      let code = result!.code;

      // Find the TS offset of `__glintRef__.element` within applySplattributes(...)
      let refElementStart = code.indexOf('__glintRef__.element');
      let refElementEnd = refElementStart + '__glintRef__.element'.length;

      // When TS reports a diagnostic on __glintRef__.element (e.g. "unknown is not
      // assignable to Element"), the mapping tree should resolve it back to ...attributes
      let mapping = result!.mapping.narrowestMappingForTransformedRange({
        start: refElementStart,
        end: refElementEnd,
      });

      expect(template.slice(mapping!.originalRange.start, mapping!.originalRange.end)).toBe(
        '...attributes',
      );
    });
    test('nested svg and foreignObject restore the outer context', () => {
      let template = stripIndent`
        <svg>
          <foreignObject><div></div></foreignObject>
          <svg></svg>
          <circle></circle>
        </svg>
        <div></div>
      `;

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitSVGElement("svg");
        {
        const __glintY__ = __glintDSL__.emitSVGElement("foreignObject");
        {
        __glintDSL__.noop(__glintDSL__.elementTypes.div);
        __glintDSL__.noop(__glintDSL__.elementTypes["div"]);
        const __glintY__ = __glintDSL__.emitElement("div");
        }
        }
        {
        const __glintY__ = __glintDSL__.emitSVGElement("svg");
        }
        {
        const __glintY__ = __glintDSL__.emitSVGElement("circle");
        }
        }
        {
        __glintDSL__.noop(__glintDSL__.elementTypes.div);
        __glintDSL__.noop(__glintDSL__.elementTypes["div"]);
        const __glintY__ = __glintDSL__.emitElement("div");
        }"
      `);
    });
  });

  describe('custom elements', () => {
    test('with programmatic contents', () => {
      let template = '<my-element>{{@foo}}</my-element>';

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        __glintDSL__.noop(__glintDSL__.elementTypes.my_element);
        __glintDSL__.noop(__glintDSL__.elementTypes["my-element"]);
        const __glintY__ = __glintDSL__.emitElement("my-element");
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__glintRef__.args.foo)());
        }"
      `);
    });

    test('with attributes', () => {
      let template = '<my-element prop-num={{123}} prop-str="hello"></my-element>';

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        __glintDSL__.noop(__glintDSL__.elementTypes.my_element);
        __glintDSL__.noop(__glintDSL__.elementTypes["my-element"]);
        const __glintY__ = __glintDSL__.emitElement("my-element");
        __glintDSL__.applyTagAttributes(__glintY__, {
        "prop-num": 123,
        });
        __glintDSL__.applyTagAttributes(__glintY__, {
        "prop-str": "hello",
        });
        }"
      `);
    });
  });

  describe('angle bracket components', () => {
    test('self-closing', () => {
      let template = `<Foo @bar="hello" />`;

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.Foo)({ 
        bar: "hello", ...__glintDSL__.NamedArgsMarker }));
        }"
      `);
    });

    test('with a default block', () => {
      let template = stripIndent`
        <Foo as |bar|>
          {{bar}}
        </Foo>
      `;

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.Foo)());
        {
        const [bar] = __glintY__.blockParams["default"];
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(bar)());
        }
        }"
      `);
    });

    test('with splattributes', () => {
      let template = '<Foo ...attributes />';

      expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Foo)());
        __glintDSL__.applySplattributes(__glintRef__.element, __glintY__.element);
        }"
      `);
    });

    test('with an in-scope variable for a name', () => {
      let template = '{{#let "div" as |div|}}<div></div>{{/let}}';

      expect(templateBody(template, { globals: ['let'] })).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.let)("div"));
        {
        const [div] = __glintY__.blockParams["default"];
        {
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(div)());
        {
        const [] = __glintY__.blockParams["default"];
        }
        }
        }
        __glintDSL__.Globals.let;
        }"
      `);
    });

    test('with a path for a name', () => {
      let template = '<foo.bar @arg="hello" />';

      expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(foo?.bar)({ 
        arg: "hello", ...__glintDSL__.NamedArgsMarker }));
        }"
      `);
    });

    test('with an @arg for a name', () => {
      let template = '<@foo @arg="hello" />';

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintRef__.args.foo)({ 
        arg: "hello", ...__glintDSL__.NamedArgsMarker }));
        }"
      `);
    });

    test('with a `this` path for a name', () => {
      let template = '<this.foo @arg="hello" />';

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintRef__.this.foo)({ 
        arg: "hello", ...__glintDSL__.NamedArgsMarker }));
        }"
      `);
    });

    test('with named blocks', () => {
      let template = stripIndent`
        <Foo>
          <:head as |h|>
            {{h}}
          </:head>

          <:body as |b|>
            <b.contents>Hello!</b.contents>
          </:body>
        </Foo>
      `;

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.Foo)());
        {
        const [h] = __glintY__.blockParams["head"];
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(h)());
        }
        {
        const [b] = __glintY__.blockParams["body"];
        {
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(b?.contents)());
        {
        const [] = __glintY__.blockParams["default"];
        }
        }
        }
        }"
      `);
    });

    test('with concat args', () => {
      let template = `<Foo @arg="bar-{{baz}}" />`;

      expect(templateBody(template, { globals: [] })).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(Foo)({ 
        arg: \`\${__glintDSL__.resolveOrReturn(baz)()}\`, ...__glintDSL__.NamedArgsMarker }));
        }"
      `);
    });

    test('with yielded component', () => {
      let template = stripIndent`
        <Foo as |NS|>
          <NS.Nested.Custom class="foo" />
        </Foo>
      `;

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.Foo)());
        {
        const [NS] = __glintY__.blockParams["default"];
        {
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(NS?.Nested?.Custom)());
        __glintDSL__.applyAttributes(__glintY__.element, {
        class: "foo",
        });
        }
        }
        }"
      `);
    });

    test('with a reserved block param identifier', () => {
      let template = stripIndent`
        <Foo as |switch|>
          {{switch}}
        </Foo>
      `;

      expect(templateBody(template)).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.Foo)());
        {
        const [__switch] = __glintY__.blockParams["default"];
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(__switch)());
        }
        }"
      `);
    });
  });

  describe('block param mappings', () => {
    // Returns the template offset that the emitted declaration of `param` maps back to.
    function declarationOffset(template: string, param: string): number | undefined {
      let { result } = templateToTypescript(template, { typesModule: '@glint/template' });
      let match = new RegExp(`const \\[[^\\]]*?\\b${param}\\b`).exec(result!.code)!;
      let start = match.index + match[0].length - param.length;
      return result!.mapping.narrowestMappingForTransformedRange({
        start,
        end: start + param.length,
      })?.originalRange.start;
    }

    test('default block with a `|` in an earlier argument', () => {
      let template = '<Foo @label="a|item" as |item|>{{item}}</Foo>';

      expect(declarationOffset(template, 'item')).toBe(template.indexOf('|item|') + 1);
    });

    test('named block with a param that prefixes an earlier one', () => {
      let template = '<Foo><:body as |items item|>{{item}}</:body></Foo>';

      expect(declarationOffset(template, 'item')).toBe(template.indexOf(' item|') + 1);
    });

    test('block curly with a param that prefixes an earlier one', () => {
      let template = '{{#let 1 2 as |items item|}}{{item}}{{/let}}';

      expect(declarationOffset(template, 'item')).toBe(template.indexOf(' item|') + 1);
    });
  });

  describe('directive on the line before the last line', () => {
    let embeddingSyntax = { prefix: '<template>', suffix: '</template>' };

    test('covers the last line of the template', () => {
      let template = '{{! @glint-expect-error }}\n{{bad}}';
      let { result } = templateToTypescript(template, {
        typesModule: '@glint/template',
        embeddingSyntax,
      });

      let lastLine = embeddingSyntax.prefix.length + template.indexOf('{{bad}}');
      expect(result?.directives.map((directive) => directive.areaOfEffect)).toEqual([
        { start: lastLine, end: embeddingSyntax.prefix.length + template.length },
      ]);
    });

    test('covers the last line of a template that was repaired', () => {
      let template = '{{! @glint-expect-error }}\n<Demo @na';
      let { result } = templateToTypescript(template, {
        typesModule: '@glint/template',
        embeddingSyntax,
      });

      // The range is in the text the user wrote, without the `/>` that was
      // added to close the tag.
      let lastLine = embeddingSyntax.prefix.length + template.indexOf('<Demo');
      expect(result?.directives.map((directive) => directive.areaOfEffect)).toEqual([
        { start: lastLine, end: embeddingSyntax.prefix.length + template.length },
      ]);
    });
  });

  describe('error conditions', () => {
    test('Handlebars syntax error', () => {
      // A `)` with no `(` before it cannot be repaired.
      let { errors } = templateToTypescript('<Foo @attr={{foo bar)}} />', {
        typesModule: '@glint/template',
      });

      expect(errors).toHaveLength(1);
      expect(errors[0].location).toEqual({ start: 17, end: 20 });
      expect(errors[0].message).toMatch(/^Parse error on line 1:/);
    });

    describe('a name or a value that is still to be typed', () => {
      function rewrite(
        template: string,
        options: Omit<TemplateToTypescriptOptions, 'typesModule'> = {},
      ): { code: string; errors: Array<unknown> } {
        let { result, errors } = templateToTypescript(template, {
          typesModule: '@glint/template',
          ...options,
        });
        return { code: result?.code ?? '', errors };
      }

      // The placeholder is on a line of its own, after a line that turns
      // off TypeScript's error for it.
      const placeholder = '\n// @ts-ignore\nɵ\n';

      test('a path that ends in a dot is emitted with a placeholder name', () => {
        let { code, errors } = rewrite('{{this.}}');

        expect(code).toContain(`__glintRef__.this.${placeholder}`);
        expect(errors).toEqual([
          { location: { start: 2, end: 7 }, message: 'A name is missing after `.`' },
        ]);
      });

      test('a path that ends in a dot in a mustache that is not closed', () => {
        let { code, errors } = rewrite('<p>{{this.foo.</p>');

        expect(code).toContain(`__glintRef__.this.foo?.${placeholder}`);
        expect(errors).toEqual([
          { location: { start: 5, end: 14 }, message: 'A name is missing after `.`' },
          { location: { start: 3, end: 14 }, message: 'This mustache is not closed' },
        ]);
      });

      test('an `@` with no name', () => {
        let { code, errors } = rewrite('{{@}}');

        expect(code).toContain(`__glintRef__.args.${placeholder}`);
        expect(errors).toEqual([
          { location: { start: 2, end: 3 }, message: 'A name is missing after `@`' },
        ]);
      });

      test('a hash pair with no value', () => {
        let { code, errors } = rewrite('<Foo @attr={{foo bar=}} />');

        expect(code).toContain(`bar: ${placeholder}`);
        expect(errors).toEqual([
          { location: { start: 17, end: 21 }, message: 'A value is missing after `=`' },
        ]);
      });

      test('block params with no name', () => {
        let { code, errors } = rewrite('{{#each this.items as |');

        expect(code).toContain('__glintRef__.this.items');
        expect(errors.map((error) => (error as { message: string }).message)).toEqual([
          'A name is missing in these block params',
          'These block params are not closed',
          'This mustache is not closed',
          'The `each` block is not closed',
        ]);
      });

      test('the placeholder maps to where the name would be typed', () => {
        let template = '{{this.}}';
        let { result } = templateToTypescript(template, { typesModule: '@glint/template' });
        let code = result?.code ?? '';

        let placeholders: Array<{ original: unknown; transformed: string }> = [];
        let visit = (mapping: NonNullable<typeof result>['mapping']): void => {
          if (mapping.placeholder) {
            let { start, end } = mapping.transformedRange;
            placeholders.push({
              original: mapping.originalRange,
              transformed: code.slice(start, end),
            });
          }
          mapping.children.forEach(visit);
        };
        if (result) visit(result.mapping);

        expect(placeholders).toEqual([{ original: { start: 7, end: 7 }, transformed: 'ɵ' }]);
      });

      test('a mustache with nothing in it is left out', () => {
        let { code, errors } = rewrite('<p>{{</p>{{this.foo}}');

        expect(code).toContain('__glintRef__.this.foo');
        expect(errors).toEqual([
          { location: { start: 3, end: 5 }, message: 'This mustache is empty' },
        ]);
      });

      test('a `<` with no tag name is left out', () => {
        let { code, errors } = rewrite('<p>a <</p>{{this.foo}}');

        expect(code).toContain('__glintRef__.this.foo');
        expect(errors).toEqual([
          { location: { start: 5, end: 6 }, message: 'This `<` has no tag name' },
        ]);
      });

      test('a keyword with too few params still emits the params it has', () => {
        let { code, errors } = rewrite('{{if this.}}', { specialForms: { if: 'if' } });

        expect(code).toContain(`(__glintDSL__.noop([__glintRef__.this.${placeholder}, ]) as any)`);
        expect(errors).toEqual([
          { location: { start: 5, end: 10 }, message: 'A name is missing after `.`' },
          { location: { start: 0, end: 12 }, message: '{{if}} requires at least two parameters' },
        ]);
      });
    });

    test('a string left open in a mustache', () => {
      let { errors } = templateToTypescript('<Foo @attr={{"123}} />', {
        typesModule: '@glint/template',
      });

      // The string runs to the end of the line, so the mustache and the tag
      // are left open too.
      expect(errors).toEqual([
        { location: { start: 13, end: 22 }, message: 'This string is not closed' },
        { location: { start: 11, end: 22 }, message: 'This mustache is not closed' },
        { location: { start: 0, end: 22 }, message: 'The `Foo` tag is not closed' },
      ]);
    });

    test('an end tag with no element to close', () => {
      let template = [
        '{{#if 1}}',
        '',
        '</Demo>',
        '',
        '<Demo @name={{@name />',
        '',
        '<p>',
        '',
        '<p>after</p>',
      ].join('\n');
      let { errors, result } = templateToTypescript(template, {
        typesModule: '@glint/template',
      });

      // The rest of the template is still read, so every part that is not
      // closed has its own error, and code is emitted for it.
      expect(
        errors.map((error) => [
          error.message,
          template.slice(error.location?.start, error.location?.end),
        ]),
      ).toEqual([
        ['The `Demo` end tag has no element to close', '</Demo>'],
        ['This mustache is not closed', '{{@name'],
        ['The `p` element is not closed', '<p>'],
        ['The `if` block is not closed', '{{#if 1}}'],
      ]);
      expect(result?.code).toContain('Demo');
    });

    test('HTML syntax error', () => {
      let { errors } = templateToTypescript('<Foo "a" />', {
        typesModule: '@glint/template',
      });

      expect(errors).toEqual([
        {
          location: { start: 5, end: 5 },
          message:
            "\" is not a valid character within attribute names: (error occurred in 'an unknown module' @ line 1 : column 5)",
        },
      ]);
    });

    test('a start tag that is missing its `>` before its own end tag', () => {
      let template = '<Foo </Foo>';
      let { errors } = templateToTypescript(template, {
        typesModule: '@glint/template',
      });

      // Only the `>` is missing, so the end tag still closes the element.
      expect(errors).toEqual([
        { location: { start: 0, end: 4 }, message: 'The `Foo` tag is not closed' },
      ]);
    });

    test('{{yield}} in expression position', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testYield}} />', {
        typesModule: '@glint/template',
        specialForms: { testYield: 'yield' },
      });

      expect(errors).toEqual([
        {
          message: '{{testYield}} may only appear as a top-level statement',
          location: { start: 11, end: 24 },
        },
      ]);
    });

    test('{{yield}} to a dynamic named block', () => {
      let { errors } = templateToTypescript('{{testYield to=@blockName}}', {
        typesModule: '@glint/template',
        specialForms: { testYield: 'yield' },
      });

      expect(errors).toEqual([
        {
          message: 'Named block {{testYield}}s must have a literal block name',
          location: { start: 0, end: 27 },
        },
      ]);
    });

    test('{{hash}} with positional parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testHash 123 foo="bar"}} />', {
        typesModule: '@glint/template',
        specialForms: { testHash: 'object-literal' },
      });

      expect(errors).toEqual([
        {
          message: '{{testHash}} only accepts named parameters',
          location: { start: 11, end: 37 },
        },
      ]);
    });

    test('{{array}} with named parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testArray 123 foo="bar"}} />', {
        typesModule: '@glint/template',
        specialForms: { testArray: 'array-literal' },
      });

      expect(errors).toEqual([
        {
          message: '{{testArray}} only accepts positional parameters',
          location: { start: 11, end: 38 },
        },
      ]);
    });

    test('{{eq}} with named parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testEq 123 foo="bar"}} />', {
        typesModule: '@glint/template',
        specialForms: { testEq: '===' },
      });

      expect(errors).toEqual([
        {
          message: '{{testEq}} only accepts positional parameters',
          location: { start: 11, end: 35 },
        },
      ]);
    });

    test('{{eq}} with wrong number of parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testEq 123 456 789}} />', {
        typesModule: '@glint/template',
        specialForms: { testEq: '===' },
      });

      expect(errors).toEqual([
        {
          message: '{{testEq}} requires exactly two parameters',
          location: { start: 11, end: 33 },
        },
      ]);
    });

    test('{{neq}} with named parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testNeq 123 foo="bar"}} />', {
        typesModule: '@glint/template',
        specialForms: { testNeq: '!==' },
      });

      expect(errors).toEqual([
        {
          message: '{{testNeq}} only accepts positional parameters',
          location: { start: 11, end: 36 },
        },
      ]);
    });

    test('{{neq}} with wrong number of parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testNeq 123 456 789}} />', {
        typesModule: '@glint/template',
        specialForms: { testNeq: '!==' },
      });

      expect(errors).toEqual([
        {
          message: '{{testNeq}} requires exactly two parameters',
          location: { start: 11, end: 34 },
        },
      ]);
    });

    test('{{and}} with named parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testAnd 123 456 foo="bar"}} />', {
        typesModule: '@glint/template',
        specialForms: { testAnd: '&&' },
      });

      expect(errors).toEqual([
        {
          message: '{{testAnd}} only accepts positional parameters',
          location: { start: 11, end: 40 },
        },
      ]);
    });

    test('{{and}} with wrong number of parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testAnd 123}} />', {
        typesModule: '@glint/template',
        specialForms: { testAnd: '&&' },
      });

      expect(errors).toEqual([
        {
          message: '{{testAnd}} requires at least two parameters',
          location: { start: 11, end: 26 },
        },
      ]);
    });

    test('{{or}} with named parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testOr 123 456 foo="bar"}} />', {
        typesModule: '@glint/template',
        specialForms: { testOr: '||' },
      });

      expect(errors).toEqual([
        {
          message: '{{testOr}} only accepts positional parameters',
          location: { start: 11, end: 39 },
        },
      ]);
    });

    test('{{or}} with wrong number of parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testOr 123}} />', {
        typesModule: '@glint/template',
        specialForms: { testOr: '||' },
      });

      expect(errors).toEqual([
        {
          message: '{{testOr}} requires at least two parameters',
          location: { start: 11, end: 25 },
        },
      ]);
    });

    test('{{not}} with named parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testNot 123 foo="bar"}} />', {
        typesModule: '@glint/template',
        specialForms: { testNot: '!' },
      });

      expect(errors).toEqual([
        {
          message: '{{testNot}} only accepts positional parameters',
          location: { start: 11, end: 36 },
        },
      ]);
    });

    test('{{not}} with wrong number of parameters', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testNot 123 456}} />', {
        typesModule: '@glint/template',
        specialForms: { testNot: '!' },
      });

      expect(errors).toEqual([
        {
          message: '{{testNot}} requires exactly one parameter',
          location: { start: 11, end: 30 },
        },
      ]);
    });

    test('inline {{if}} with no consequent', () => {
      let { errors } = templateToTypescript('<Foo @attr={{testIf true}} />', {
        typesModule: '@glint/template',
        specialForms: { testIf: 'if' },
      });

      expect(errors).toEqual([
        {
          message: '{{testIf}} requires at least two parameters',
          location: { start: 11, end: 26 },
        },
      ]);
    });

    test('block {{#if}} with no condition', () => {
      let { errors } = templateToTypescript(
        stripIndent`
          {{#testIf}}
            hello!
          {{/testIf}}
        `,
        { typesModule: '@glint/template', specialForms: { testIf: 'if' } },
      );

      expect(errors).toEqual([
        {
          message: '{{#testIf}} requires exactly one condition',
          location: { start: 3, end: 9 },
        },
      ]);
    });

    test('block {{#if}} with no condition still emits its contents', () => {
      let { errors, result } = templateToTypescript(
        stripIndent`
          {{#testIf}}
            {{@inside}}
          {{else}}
            {{@otherwise}}
          {{/testIf}}
        `,
        { typesModule: '@glint/template', specialForms: { testIf: 'if' } },
      );

      expect(errors.map((error) => error.message)).toEqual([
        '{{#testIf}} requires exactly one condition',
      ]);
      expect(result?.code).toContain('__glintRef__.args.inside');
      expect(result?.code).toContain('__glintRef__.args.otherwise');
    });

    test('block {{#unless}} with no condition', () => {
      let { errors, result } = templateToTypescript(
        stripIndent`
          {{#testUnless}}
            {{@inside}}
          {{/testUnless}}
        `,
        { typesModule: '@glint/template', specialForms: { testUnless: 'if-not' } },
      );

      expect(errors).toEqual([
        {
          message: '{{#testUnless}} requires exactly one condition',
          location: { start: 3, end: 13 },
        },
      ]);
      expect(result?.code).toContain('__glintRef__.args.inside');
    });

    test('named blocks mixed with other content', () => {
      let { errors } = templateToTypescript(
        stripIndent`
          Header content
          <Component>
            hello
            <:block></:block>

            goodbye

            <:other></:other>
          </Component>
          Footer content
        `,
        { typesModule: '@glint/template' },
      );

      expect(errors).toEqual([
        {
          message: 'Named blocks may not be mixed with other content',
          location: { start: 29, end: 34 },
        },
        {
          message: 'Named blocks may not be mixed with other content',
          location: { start: 58, end: 65 },
        },
      ]);
    });

    test('invalid block param name', () => {
      // This is valid HBS, but complex for us to support. Since it's only a
      // local identifier, the author has full discretion over how to name it.
      let { errors } = templateToTypescript(
        stripIndent`
          <Component as |foo-bar|>
            {{foo-bar}}
          </Component>
        `,
        { typesModule: '@glint/template' },
      );

      expect(errors).toEqual([
        {
          message: 'Block params must be valid TypeScript identifiers',
          location: { start: 0, end: 51 },
        },
      ]);
    });
  });

  describe('global variables', () => {
    test('uses vaariable in scope over global variable', () => {
      let template = `
        {{action "action"}}
        {{#each actions as |action|}}
          {{action}}
        {{/each}}`;

      expect(templateBody(template, { globals: ['action'] })).toMatchInlineSnapshot(`
        "__glintDSL__.emitContent(__glintDSL__.resolve(__glintDSL__.Globals.action)("action"));
        {
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(each)(actions));
        {
        const [action] = __glintY__.blockParams["default"];
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(action)());
        }
        each;
        }"
      `);
    });

    test('emits dotted property access for identifier-safe global names', () => {
      // Dotted access on the `Globals` interface preserves JSDoc, go-to-definition,
      // and completions in the TypeScript language service for the underlying
      // keyword (e.g. `eq` → `KeywordsForEmber71.eq`).
      let template = `{{eq 1 1}}`;

      expect(templateBody(template, { globals: ['eq'] })).toMatchInlineSnapshot(
        `"__glintDSL__.emitContent(__glintDSL__.resolve(__glintDSL__.Globals.eq)(1, 1));"`,
      );
    });

    test('emits dotted access via snake_case alias for known hyphenated global names', () => {
      // Known hyphenated keywords (e.g. `each-in`, `in-element`) are translated
      // to identifier-safe aliases declared on the `Globals` interface so JSDoc,
      // go-to-definition, and completions still surface on hover. The alias has
      // the same character length as the source keyword so the per-character
      // source-to-TS mapping stays balanced.
      let template = `
        {{#each-in items as |k v|}}
          {{k}}: {{v}}
        {{/each-in}}`;

      expect(templateBody(template, { globals: ['each-in'] })).toMatchInlineSnapshot(`
        "{
        const __glintY__ = __glintDSL__.emitComponent(__glintDSL__.resolve(__glintDSL__.Globals.each_in)(items));
        {
        const [k, v] = __glintY__.blockParams["default"];
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(k)());
        __glintDSL__.emitContent(__glintDSL__.resolveOrReturn(v)());
        }
        __glintDSL__.Globals.each_in;
        }"
      `);
    });

    test('falls back to bracket-string access for unknown hyphenated global names', () => {
      // Hyphenated names that are not part of the known alias map (e.g. user
      // helpers) cannot be expressed as a JS PropertyAccessExpression, so they
      // are emitted via bracket-string access. JSDoc on hover is not surfaced
      // for this form by TS, by design.
      let template = `{{some-helper 1 2}}`;

      expect(templateBody(template, { globals: ['some-helper'] })).toMatchInlineSnapshot(
        `"__glintDSL__.emitContent(__glintDSL__.resolve(__glintDSL__.Globals["some-helper"])(1, 2));"`,
      );
    });
  });
});
