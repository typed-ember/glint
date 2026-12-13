import { stripIndent } from 'common-tags';
import {
  requestLanguageServerDiagnostics,
  requestTsserverDiagnostics,
  teardownSharedTestWorkspaceAfterEach,
  ensureNoOpenDocuments,
} from 'glint-monorepo-test-utils';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import * as ts from 'typescript';

const TS_MAJOR = Number.parseInt(ts.versionMajorMinor.split('.')[0], 10);

describe('Language Server: Diagnostics (ts plugin)', () => {
  beforeEach(ensureNoOpenDocuments);
  afterEach(teardownSharedTestWorkspaceAfterEach);

  test('reports diagnostics for an inline template type error', async () => {
    const code = stripIndent`
      // Here's a leading comment to make sure we handle trivia right
      import Component from '@glimmer/component';

      type ApplicationArgs = {
        version: string;
      };

      export default class Application extends Component<{ Args: ApplicationArgs }> {
        private startupTime = new Date().toISOString();

        <template>
          Welcome to app <code>v{{@version}}</code>.
          The current time is {{this.startupTimee}}.
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 2551,
          "end": {
            "line": 13,
            "offset": 44,
          },
          "relatedInformation": [
            {
              "category": "message",
              "code": 2728,
              "message": "'startupTime' is declared here.",
              "span": {
                "end": {
                  "line": 9,
                  "offset": 22,
                },
                "file": "\${repoRootPath}/test-packages/ts-template-imports-app/src/empty-fixture.gts",
                "start": {
                  "line": 9,
                  "offset": 11,
                },
              },
            },
          ],
          "start": {
            "line": 13,
            "offset": 32,
          },
          "text": "Property 'startupTimee' does not exist on type 'Application'. Did you mean 'startupTime'?",
        },
      ]
    `);
  });

  test('reports missing-argument errors on block-form invocations', async () => {
    // TS anchors "Expected N arguments, but got M" on the generated
    // `__glintDSL__.resolve(...)` callee emitted by emitBlockStatement,
    // which had no covering mapping, so an {{#each}} (or {{#let}},
    // {{#in-element}}, or block-form component) invoked without its
    // required arguments was silently accepted.
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class Repro extends Component {
        <template>
          {{#each as |item|}}{{item}}{{/each}}
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].code).toBe(2554);
    expect(diagnostics[0].text).toContain('Expected 1-2 arguments, but got 0');
    expect(diagnostics[0].start.line).toBe(5);
  });

  test('honors @glint-expect-error / ignore shared test throws error', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentA extends Component {
        <template>
          Welcome to app _code_v{{@version}}_/code_.
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 2339,
          "end": {
            "line": 5,
            "offset": 37,
          },
          "start": {
            "line": 5,
            "offset": 30,
          },
          "text": "Property 'version' does not exist on type '{}'.",
        },
      ]
    `);
  });

  test('honors @glint-expect-error', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentA extends Component {
        <template>
          {{! @glint-expect-error foo bar }}
          Welcome to app _code_v{{@version}}_/code_.
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('honors @glint-ignore', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentA extends Component {
        <template>
          {{! @glint-ignore foo bar }}
          Welcome to app _code_v{{@version}}_/code_.
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('@glint-ignore and @glint-expect-error skip over simple element declarations', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentA extends Component {
        <template>
          {{! @glint-expect-error }}
          Welcome to app <code>v{{@version}}</code>.
        </template>
      }
    `;

    const componentB = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentB extends Component {
        public startupTime = new Date().toISOString();

        <template>
          {{! @glint-ignore: this looks like a typo but for some reason it isn't }}
          The current time is {{this.startupTimee}}.
        </template>
      }
    `;

    const diagnosticsA = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );
    expect(diagnosticsA).toMatchInlineSnapshot(`[]`);

    const diagnosticsB = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentB,
    );
    expect(diagnosticsB).toMatchInlineSnapshot(`[]`);
  });

  test('@glint-expect-error - unknown component reference - error on component does not mask unknownReference', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentA extends Component {
        <template>
          {{! @glint-expect-error }}
          <Wat>
            {{this.unknownReference}}
          </Wat>
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 2339,
          "end": {
            "line": 7,
            "offset": 30,
          },
          "start": {
            "line": 7,
            "offset": 14,
          },
          "text": "Property 'unknownReference' does not exist on type 'ComponentA'.",
        },
      ]
    `);
  });

  test('it should be possible to reference the attr name in the glint-expect-error without deactivating the directive', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentA extends Component {
        <template>
          <div
            {{! @glint-expect-error there is a problem with unknownAttr }}
            unknownAttr="wat">
          </div>
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('passing args to vanilla Component should be an error', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentA extends Component {
        <template>
          <Component
            @foo={{123}} />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 2554,
          "end": {
            "line": 6,
            "offset": 22,
          },
          "start": {
            "line": 5,
            "offset": 5,
          },
          "text": "Expected 0 arguments, but got 1.",
        },
      ]
    `);
  });

  test('passing args to vanilla Component should be an error -- suppressed with @glint-expect-error', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentA extends Component {
        <template>
        {{! @glint-expect-error }}
          <Component
            @foo={{123}} />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('passing no args to a Component with args should be an error', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      interface GreetingSignature {
        Args: { target: string };
      }
        
      class Greeting extends Component<GreetingSignature> {
        <template>
          {{@target}}
        </template>
      }

      export default class extends Component {
        <template>
          <Greeting />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 2554,
          "end": {
            "line": 15,
            "offset": 14,
          },
          "relatedInformation": [
            {
              "category": "error",
              "code": 6236,
              "message": "Arguments for the rest parameter 'args' were not provided.",
              "span": {
                "end": {
                  "line": 29,
                  "offset": 49,
                },
                "file": "\${repoRootPath}/node_modules/.pnpm/__PNPM_VIRTUAL_STORE__/node_modules/@glint/ember-tsc/types/-private/dsl/index.d.ts",
                "start": {
                  "line": 29,
                  "offset": 5,
                },
              },
            },
          ],
          "start": {
            "line": 15,
            "offset": 6,
          },
          "text": "Expected 1 arguments, but got 0.",
        },
      ]
    `);
  });

  test('passing no args to a Component with args should be an error -- suppressed with @glint-expect-error', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      interface GreetingSignature {
        Args: { target: string };
      }
        
      class Greeting extends Component<GreetingSignature> {
        <template>
          {{@target}}
        </template>
      }

      export default class extends Component {
        <template>
          {{! @glint-expect-error }}
          <Greeting />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('passing wrong arg name to a Component should be an error', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      interface GreetingSignature {
        Args: { target: string };
      }
        
      class Greeting extends Component<GreetingSignature> {
        <template>
          {{@target}}
        </template>
      }

      export default class extends Component {
        <template>
          <Greeting @target2="world" />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 2561,
          "end": {
            "line": 15,
            "offset": 23,
          },
          "start": {
            "line": 15,
            "offset": 16,
          },
          "text": "Object literal may only specify known properties, but 'target2' does not exist in type 'NamedArgs<{ target: string; }>'. Did you mean to write 'target'?",
        },
      ]
    `);
  });

  test('passing wrong arg name to a Component should be an error -- suppressed with top-level @glint-expect-error', async () => {
    /**
     * The specified/desired behavior here is difficult to implement due to the complexities and assymmetries between
     * the expected behavior of `{{! @glint-expect-error}}` within a template and the transformed/generated
     * `// @ts-expect-error` that is produced. The region of code covered by `glint-expect-error` might be a complex
     * component invocation that includes attributes, modifiers, and/or comments, which can themselves be individually
     * guarded by inline `{{! @glint-expect-error}}` directives within the element open tag.
     *
     * The end result of this is that there are cases where the top-level `{{! @glint-expect-error}}` preceding a
     * component invocation might also cover and area of effect overlapping those of inline directives, and keeping
     * these areas of effect totally separate is not possible.
     */

    const componentA = stripIndent`
      import Component from '@glimmer/component';

      interface GreetingSignature {
        Args: { target: string };
      }
        
      class Greeting extends Component<GreetingSignature> {
        <template>
          {{@target}}
        </template>
      }

      export default class extends Component {
        <template>
          {{! @glint-expect-error }}
          <Greeting @target2="world" />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('passing wrong arg name to a Component should be an error -- suppressed with inline @glint-expect-error with element open tag', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      interface GreetingSignature {
        Args: { target: string };
      }
        
      class Greeting extends Component<GreetingSignature> {
        <template>
          {{@target}}
        </template>
      }

      export default class extends Component {
        <template>
          <Greeting
            {{! @glint-expect-error }}
            @target2="world" />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('passing wrong arg name to a Component should be an error followed by passing the correct arg name -- suppressed with inline @glint-expect-error with element open tag', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      interface GreetingSignature {
        Args: { target: string };
      }
        
      class Greeting extends Component<GreetingSignature> {
        <template>
          {{@target}}
        </template>
      }

      export default class extends Component {
        <template>
          <Greeting
            {{! @glint-expect-error }}
            @target2="world"
            @target="hello" />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('@glint-expect-error - open element tag inline directive', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentA extends Component {
        <template>
          <Component
            {{! @glint-expect-error }}
            @foo={{unknownReference}} />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 2554,
          "end": {
            "line": 7,
            "offset": 35,
          },
          "start": {
            "line": 5,
            "offset": 5,
          },
          "text": "Expected 0 arguments, but got 1.",
        },
      ]
    `);
  });

  test('unused @glint-expect-error triggers a diagnostic', async () => {
    const componentA = stripIndent`
      import Component from '@glimmer/component';

      export default class ComponentA extends Component {
        <template>
          {{! @glint-expect-error }}
          <Component />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 2578,
          "end": {
            "line": 5,
            "offset": 31,
          },
          "start": {
            "line": 5,
            "offset": 5,
          },
          "text": "Unused '@ts-expect-error' directive.",
        },
      ]
    `);
  });

  test('svg does not produce false positives', async () => {
    const code = stripIndent`
    import Component from '@glimmer/component';

    export default class MyComponent {
      <template>
        <svg version="1.1"
            width="300" height="200">

          <rect width="100%" height="100%" fill="red" class="foo" />
        </svg>
      </template>
    }
  `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(JSON.stringify(diagnostics)).toBe('[]');
    expect(diagnostics.length).toBe(0);
  });

  test('mathml does not produce false positives', async () => {
    let componentA = stripIndent`
      export const MathMLExample = <template>
        <span>x</span>

        <math display="block">
          <mfrac>
            <mrow>
              <mi>a</mi>
              <mo>+</mo>
              <mn>2</mn>
            </mrow>
            <mrow>
              <mn>3</mn>
              <mo>−</mo>
              <mi>b</mi>
            </mrow>
          </mfrac>
        </math>

        <span>x</span>
      </template>
      `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/ephemeral-index.gts',
      'glimmer-ts',
      componentA,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('errors with modifiers are properly reported', async () => {
    const code = stripIndent`
    import Component from '@glimmer/component';
    import Modifier from 'ember-modifier';

    class NoopModifier extends Modifier<{
      Element: HTMLCanvasElement;
      Args: {
        Positional: [number];
        Named: { foo: string };
      };
    }> {}

    export default class MyComponent extends Component {
      <template>
        <div {{NoopModifier}}>foo</div>
      </template>
    }
  `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 2554,
          "end": {
            "line": 14,
            "offset": 26,
          },
          "start": {
            "line": 14,
            "offset": 10,
          },
          "text": "Expected 3 arguments, but got 1.",
        },
      ]
    `);
  });

  test('errors with modifiers can be suppressed with @glint-expect-error', async () => {
    const code = stripIndent`
    import Component from '@glimmer/component';
    import Modifier from 'ember-modifier';

    class NoopModifier extends Modifier<{
      Element: HTMLCanvasElement;
      Args: {
        Positional: [number];
        Named: { foo: string };
      };
    }> {}

    export default class MyComponent extends Component {
      <template>
        {{! @glint-expect-error }}
        <div {{NoopModifier}}>foo</div>
      </template>
    }
  `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('syntax error diagnostics within template tag show up in right spot', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class MyComponent extends Component {
        <template>
          <div>SYNTAX {{ERROR</div>
        </template>
      }
    `;

    // Glint's own errors come from the TS plugin only. The language server
    // used to report them too, which showed each one twice in VS Code. It now
    // offers no diagnostics at all, so it rejects the request.
    await expect(
      requestLanguageServerDiagnostics(
        'ts-template-imports-app/src/empty-fixture.gts',
        'glimmer-ts',
        code,
      ),
    ).rejects.toThrow('Unhandled method textDocument/diagnostic');

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 0,
          "end": {
            "line": 5,
            "offset": 19,
          },
          "source": "glint",
          "start": {
            "line": 5,
            "offset": 17,
          },
          "text": "Parse error on line 2:
          <div>SYNTAX {{ERROR</div>  
      ------------------^
      Expecting 'OPEN_SEXPR', 'ID', 'OPEN_ARRAY', 'STRING', 'NUMBER', 'BOOLEAN', 'UNDEFINED', 'NULL', 'DATA', got 'INVALID'",
        },
      ]
    `);
  });

  test('syntax error diagnostics due to broken or unmatched template tag show up in right spot', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class MyComponent extends Component {
        <template>
          <div></div>
        </template
      }
    `;

    // Glint's own errors come from the TS plugin only. The language server
    // used to report them too, which showed each one twice in VS Code. It now
    // offers no diagnostics at all, so it rejects the request.
    await expect(
      requestLanguageServerDiagnostics(
        'ts-template-imports-app/src/empty-fixture.gts',
        'glimmer-ts',
        code,
      ),
    ).rejects.toThrow('Unhandled method textDocument/diagnostic');

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 0,
          "end": {
            "line": 7,
            "offset": 2,
          },
          "source": "glint",
          "start": {
            "line": 7,
            "offset": 1,
          },
          "text": "Unexpected token \`<lexing error>\`. Expected content tag",
        },
      ]
    `);
  });

  test('content-tag parse errors are surfaced through tsserver as the sole diagnostic', async () => {
    // When content-tag fails to parse the .gts (here: the closing `</template`
    // is missing its `>`), we surface the actual parse error as a single
    // diagnostic from the tsserver path — without the flood of misleading TS
    // syntax errors that would otherwise come from feeding the unparsed
    // `<template>` tags to TypeScript. (The Volar language server's
    // `g-compiler-errors` plugin also reports it; see the test above.)
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class MyComponent extends Component {
        <template>
          <div></div>
        </template
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 0,
          "end": {
            "line": 7,
            "offset": 2,
          },
          "source": "glint",
          "start": {
            "line": 7,
            "offset": 1,
          },
          "text": "Unexpected token \`<lexing error>\`. Expected content tag",
        },
      ]
    `);
  });

  test('handlebars parse errors are surfaced through tsserver alongside TS diagnostics', async () => {
    // A `{{! }}` comment ends at the first `}}` (the one closing `{{array}}`),
    // so the `{{#let}}` after it is parsed as content and the template fails
    // to parse. The template
    // contributes no transformed output in that case, so without surfacing
    // the transform error here the tsserver path reports nothing at all for
    // it (typed-ember/glint#1221). The script portion is still checked.
    const code = stripIndent`
      import Component from '@glimmer/component';

      const notANumber: number = 'nope';

      export default class MyComponent extends Component {
        <template>
          {{! ---- {{array}} bound via {{#let}} ---- }}
          <div></div>
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 0,
          "end": {
            "line": 9,
            "offset": 3,
          },
          "source": "glint",
          "start": {
            "line": 7,
            "offset": 42,
          },
          "text": "Parse error on line 4:
      ...}    <div></div>  
      ---------------------^
      Expecting 'OPEN_INVERSE_CHAIN', 'INVERSE', 'OPEN_ENDBLOCK', got 'EOF'",
        },
        {
          "category": "error",
          "code": 2322,
          "end": {
            "line": 3,
            "offset": 17,
          },
          "start": {
            "line": 3,
            "offset": 7,
          },
          "text": "Type 'string' is not assignable to type 'number'.",
        },
      ]
    `);
  });

  test('HTML attribute type-checking', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      interface ElementlessComponentSignature {
      }

      class ElementlessComponent extends Component<ElementlessComponentSignature> {
        <template>
          <div>ElementlessComponent</div>
        </template>
      }

      interface ElementedComponentSignature {
        Element: HTMLDivElement;
      }

      class ElementedComponent extends Component<ElementedComponentSignature> {
        <template>
          <div>ElementedComponent</div>
        </template>
      }

      export default class AttributesTest extends Component {
        private message = 'Hello';

        <template>
          <ElementlessComponent class="bar" />
          <ElementedComponent foo="bar" />
          <ElementedComponent class="bar" />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 2345,
          "end": {
            "line": 26,
            "offset": 38,
          },
          "start": {
            "line": 26,
            "offset": 27,
          },
          "text": "An Element must be specified in the component signature in order to pass in HTML attributes.
      Argument of type 'unknown' is not assignable to parameter of type 'Element'.",
        },
        {
          "category": "error",
          "code": 2353,
          "end": {
            "line": 27,
            "offset": 28,
          },
          "start": {
            "line": 27,
            "offset": 25,
          },
          "text": "Object literal may only specify known properties, and 'foo' does not exist in type 'Partial<WithDataAttributes<HTMLDivElementAttributes>> | Partial<WithDataAttributes<HTMLHeadingElementAttributes>> | Partial<...> | Partial<...>'.",
        },
      ]
    `);
  });

  test('plugin deactivates for project without glint config (.gts)', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class Application extends Component {
        private startupTime = new Date().toISOString();

        <template>
          The current time is {{this.startupTimee}}.
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app-no-config/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    // ember-template-imports is always active, so the `{{this.startupTimee}}` typo
    // produces TS2551 ("Property 'startupTimee' does not exist on type 'Application'.
    // Did you mean 'startupTime'?").
    //
    // The behavior currently differs by TypeScript major version for a project with
    // no tsconfig/jsconfig: TS 6+ honors the package `exports` map when resolving
    // `@glint/ember-tsc/-private/dsl` in the inferred project, so the template is
    // fully type-checked and the 2551 surfaces. TS 5.x does not, so the DSL types
    // fail to resolve and no template type diagnostic is produced. Split the
    // expectation by TS major until config-less resolution is consistent.
    const templateTypeDiagnostics = diagnostics.filter(
      (d: any) => d.code === 2551 || d.code === 2339,
    );
    if (TS_MAJOR >= 6) {
      expect(templateTypeDiagnostics).toMatchObject([{ code: 2551 }]);
    } else {
      expect(templateTypeDiagnostics).toEqual([]);
    }
  });

  test('plugin deactivates for project without glint config (.gjs)', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class Application extends Component {
        message = 'Hello';

        <template>
          {{this.messag}}
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app-no-config/src/empty-fixture.gjs',
      'glimmer-js',
      code,
    );

    // Without Glint config, no template-specific type-checking diagnostics.
    const templateTypeDiagnostics = diagnostics.filter(
      (d: any) => d.code === 2551 || d.code === 2339,
    );
    expect(templateTypeDiagnostics).toEqual([]);
  });

  test('generic component with conditional Element type (#610)', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';
      import type { ComponentLike } from '@glint/template';

      type ElementFromTagName<T extends string> = T extends keyof HTMLElementTagNameMap
        ? HTMLElementTagNameMap[T]
        : Element;

      class DivTag extends Component<{
        Element: HTMLDivElement;
        Blocks: { default: [] };
      }> {
        <template><div ...attributes>{{yield}}</div></template>
      }

      class ElementReceiver<T extends string> extends Component<{
        Element: ElementFromTagName<T>;
        Args: { tag: ComponentLike<{ Element: ElementFromTagName<T> }> };
      }> {
        <template>
          <@tag ...attributes />
        </template>
      }

      // Consumer uses ElementReceiver and passes HTML attributes.
      // If Element resolved to unknown (the bug), class="test" would produce
      // error 2345: "An Element must be specified in the component signature".
      class Consumer extends Component {
        <template>
          <ElementReceiver @tag={{DivTag}} class="test" />
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });

  test('using a named block not declared in the signature should be an error (#1132)', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      interface ProviderSignature {
        Blocks: {
          pending: [];
          success: [value: string];
        };
      }

      class Provider extends Component<ProviderSignature> {
        <template>{{yield to="pending"}}</template>
      }

      export default class Consumer extends Component {
        <template>
          <Provider>
            <:loading>...</:loading>
            <:success as |value|>{{value}}</:success>
          </Provider>
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`
      [
        {
          "category": "error",
          "code": 7053,
          "end": {
            "line": 17,
            "offset": 16,
          },
          "start": {
            "line": 17,
            "offset": 9,
          },
          "text": "Element implicitly has an 'any' type because expression of type '"loading"' can't be used to index type 'Required<FlattenBlockParams<{ pending: { Params: { Positional: []; }; }; success: { Params: { Positional: [value: string]; }; }; }>>'.
        Property 'loading' does not exist on type 'Required<FlattenBlockParams<{ pending: { Params: { Positional: []; }; }; success: { Params: { Positional: [value: string]; }; }; }>>'.",
        },
      ]
    `);
  });

  test('using a named block not declared in the signature -- suppressed with @glint-expect-error', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      interface ProviderSignature {
        Blocks: {
          pending: [];
          success: [value: string];
        };
      }

      class Provider extends Component<ProviderSignature> {
        <template>{{yield to="pending"}}</template>
      }

      export default class Consumer extends Component {
        <template>
          <Provider>
            {{! @glint-expect-error: no such block }}
            <:loading>...</:loading>
            <:success as |value|>{{value}}</:success>
          </Provider>
        </template>
      }
    `;

    const diagnostics = await requestTsserverDiagnostics(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      code,
    );

    expect(diagnostics).toMatchInlineSnapshot(`[]`);
  });
});
