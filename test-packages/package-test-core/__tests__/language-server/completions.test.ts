import {
  getSharedTestWorkspaceHelper,
  teardownSharedTestWorkspaceAfterEach,
  prepareDocument,
  extractCursor,
} from 'glint-monorepo-test-utils';
import { describe, afterEach, test, expect } from 'vitest';
import { stripIndent } from 'common-tags';
import { URI } from 'vscode-uri';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { CompletionItemKind, Position } from '@volar/language-server';

describe('Language Server: Completions (ts plugin)', () => {
  afterEach(teardownSharedTestWorkspaceAfterEach);

  test.skip('in unstructured text', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class MyComponent extends Component {
        <template>
          <div>
            hello
          </div>
        </template>
      }
    `;

    expect(
      await requestCompletion('ts-template-imports-app/src/index.gts', 'glimmer-ts', code),
    ).toMatchInlineSnapshot();
  });

  // Fails with "No content available", but maybe that's a perfectly fine response in this case?
  test.skip('in an embedded template with syntax errors', async () => {
    const code = stripIndent`
      <template>Hello, {{this.target.%}}!</template>
    `;

    expect(
      await requestCompletion('ts-template-imports-app/src/empty-fixture.gts', 'glimmer-ts', code),
    ).toMatchInlineSnapshot();
  });

  test('string union arg value suggestions', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class MyComponent extends Component {
        <template>
          <Inner @color="re%" />
        </template>
      }

      class Inner extends Component<{ Args: { color: 'red' | 'blue' | 'green' } }> {}
    `;

    expect(await requestCompletion('ts-template-imports-app/src/index.gts', 'glimmer-ts', code))
      .toMatchInlineSnapshot(`
      [
        {
          "commitCharacters": [],
          "kind": "string",
          "kindModifiers": "",
          "name": "red",
          "replacementSpan": {
            "end": {
              "line": 5,
              "offset": 22,
            },
            "start": {
              "line": 5,
              "offset": 20,
            },
          },
          "sortText": "11",
        },
        {
          "commitCharacters": [],
          "kind": "string",
          "kindModifiers": "",
          "name": "blue",
          "replacementSpan": {
            "end": {
              "line": 5,
              "offset": 22,
            },
            "start": {
              "line": 5,
              "offset": 20,
            },
          },
          "sortText": "11",
        },
        {
          "commitCharacters": [],
          "kind": "string",
          "kindModifiers": "",
          "name": "green",
          "replacementSpan": {
            "end": {
              "line": 5,
              "offset": 22,
            },
            "start": {
              "line": 5,
              "offset": 20,
            },
          },
          "sortText": "11",
        },
      ]
    `);
  });

  test('passing component args', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class MyComponent extends Component {
        <template>
          <Inner @% />
        </template>
      }

      class Inner extends Component<{ Args: { foo?: string; 'bar-baz'?: number | undefined } }> {}
    `;

    expect(await requestCompletion('ts-template-imports-app/src/index.gts', 'glimmer-ts', code))
      .toMatchInlineSnapshot(`
      [
        {
          "kind": "property",
          "kindModifiers": "optional",
          "name": "bar-baz",
          "replacementSpan": {
            "end": {
              "line": 5,
              "offset": 13,
            },
            "start": {
              "line": 5,
              "offset": 13,
            },
          },
          "sortText": "11",
        },
        {
          "kind": "property",
          "kindModifiers": "optional",
          "name": "foo",
          "replacementSpan": {
            "end": {
              "line": 5,
              "offset": 13,
            },
            "start": {
              "line": 5,
              "offset": 13,
            },
          },
          "sortText": "11",
        },
      ]
    `);
  });

  describe('while a component tag is being typed', () => {
    const demo = stripIndent`
      import Component from '@glimmer/component';

      interface DemoSignature {
        Args: {
          name?: 'one' | 'two';
          foo: string;
        };
      }

      export default class Demo extends Component<DemoSignature> {
        <template>{{this.args.name}}</template>
      }
    `;

    const names = (completions: Array<{ name: string }> | undefined): string[] =>
      (completions ?? []).map((completion) => completion.name).sort();

    test('offers arg names after `@` on an unclosed tag', async () => {
      const code = `${demo}
export const Row = <template>
  <Demo @%
</template>;
`;
      const completions = await requestCompletion(
        'ts-template-imports-app/src/index.gts',
        'glimmer-ts',
        code,
      );
      expect(names(completions)).toEqual(expect.arrayContaining(['foo', 'name']));
    });

    test('offers arg values in an unclosed attribute value', async () => {
      const code = `${demo}
export const Row = <template>
  <Demo @name="%
</template>;
`;
      const completions = await requestCompletion(
        'ts-template-imports-app/src/index.gts',
        'glimmer-ts',
        code,
      );
      expect(names(completions)).toEqual(['one', 'two']);
    });

    test('offers arg names after `@` on an unclosed tag in the middle of a template', async () => {
      const code = `${demo}
export const Row = <template>
  <Demo @%
  <p>more</p>
  {{this.after}}
</template>;
`;
      const completions = await requestCompletion(
        'ts-template-imports-app/src/index.gts',
        'glimmer-ts',
        code,
      );
      expect(names(completions)).toEqual(expect.arrayContaining(['foo', 'name']));
    });

    test('offers arg values in an unclosed attribute value in the middle of a template', async () => {
      const code = `${demo}
export const Row = <template>
  <Demo @name="%
  <p>more</p>
  {{this.after}}
</template>;
`;
      const completions = await requestCompletion(
        'ts-template-imports-app/src/index.gts',
        'glimmer-ts',
        code,
      );
      expect(names(completions)).toEqual(['one', 'two']);
    });

    test('works next to a nested template and a commented-out closing tag', async () => {
      const code = `${demo}
export const Row = <template>
  <table><template id="row"><tr></tr></template></table>
  {{!-- </template> --}}
  <p>after</p>

  <Demo @foo="</template" @%
</template>;
`;
      const completions = await requestCompletion(
        'ts-template-imports-app/src/index.gts',
        'glimmer-ts',
        code,
      );
      expect(names(completions)).toEqual(expect.arrayContaining(['foo', 'name']));
    });
  });

  describe('where a name or a value is still to be typed', () => {
    const demo = stripIndent`
      import Component from '@glimmer/component';

      interface DemoSignature {
        Args: {
          name?: 'one' | 'two';
          foo: string;
        };
      }

      export default class Demo extends Component<DemoSignature> {
        first = { inner: 1 };
        second = 'two';

        <template>
          BODY
        </template>
      }
    `;

    const names = (completions: Array<{ name: string }> | undefined): string[] =>
      (completions ?? []).map((completion) => completion.name).sort();

    const complete = async (body: string): Promise<string[]> =>
      names(
        await requestCompletion(
          'ts-template-imports-app/src/index.gts',
          'glimmer-ts',
          demo.replace('BODY', body),
        ),
      );

    test('offers members after `this.` in a mustache that is not closed', async () => {
      expect(await complete('{{this.%')).toEqual(
        expect.arrayContaining(['args', 'first', 'second']),
      );
    });

    test('offers members after `this.` in a mustache that is closed', async () => {
      expect(await complete('<p>{{this.%}}</p>')).toEqual(
        expect.arrayContaining(['args', 'first', 'second']),
      );
    });

    test('offers members after `this.` in the middle of a template', async () => {
      expect(await complete('{{this.%\n<p>more</p>\n{{this.second}}')).toEqual(
        expect.arrayContaining(['args', 'first', 'second']),
      );
    });

    test('offers members after a longer path', async () => {
      expect(await complete('{{this.first.%')).toEqual(['inner']);
    });

    test('offers args after `@`', async () => {
      expect(await complete('{{@%')).toEqual(['foo', 'name']);
    });

    test('offers members after `this.` in an arg value', async () => {
      expect(await complete('<Demo @foo={{this.%')).toEqual(
        expect.arrayContaining(['args', 'first', 'second']),
      );
    });

    test('offers members after `this.` in an arg value of a tag that is closed', async () => {
      expect(await complete('<Demo @foo={{this.% />')).toEqual(
        expect.arrayContaining(['args', 'first', 'second']),
      );
    });

    test('offers members after `this.` in a helper call', async () => {
      expect(await complete('{{if this.%')).toEqual(
        expect.arrayContaining(['args', 'first', 'second']),
      );
    });

    test('offers members after `this.` in a subexpression', async () => {
      expect(await complete('{{if (if this.%')).toEqual(
        expect.arrayContaining(['args', 'first', 'second']),
      );
    });

    test('offers members after `this.` in a block', async () => {
      expect(await complete('{{#if this.%')).toEqual(
        expect.arrayContaining(['args', 'first', 'second']),
      );
    });

    test('offers members after `this.` next to an empty mustache and a `<`', async () => {
      expect(await complete('<p>{{</p>\n<p>a <</p>\n{{this.%')).toEqual(
        expect.arrayContaining(['args', 'first', 'second']),
      );
    });
  });

  test('member completions in script portion while file has a content-tag parse error', async () => {
    // Regression test: asking for member completions right after typing `.`
    // means the file is momentarily invalid — content-tag/swc fails to parse
    // it (unlike TS's error-tolerant parser, which recovers fine in .ts
    // files). We used to blank the entire transformed file to whitespace in
    // that case, which made tsserver answer every completion request with the
    // global scope list (AbortController, AbstractRange, ...) instead of the
    // members of the object left of the cursor.
    const code = stripIndent`
      import Component from '@glimmer/component';

      const params = new URLSearchParams();
      params.%

      export default class MyComponent extends Component {
        <template>
          hello
        </template>
      }
    `;

    const completions = await requestCompletion(
      'ts-template-imports-app/src/index.gts',
      'glimmer-ts',
      code,
    );

    expect(completions.some((c: any) => c.name === 'append')).toBe(true);
    expect(completions.some((c: any) => c.name === 'getAll')).toBe(true);
    // The global-scope list is what we get when the position maps to
    // whitespace; its presence would mean the member context was lost.
    expect(completions.some((c: any) => c.name === 'AbortController')).toBe(false);
  });

  test('referencing class properties', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class MyComponent extends Component {
        private message = 'hello';

        <template>
          {{this.me%}}
        </template>
      }
    `;

    expect(
      await requestCompletionItem(
        'ts-template-imports-app/src/index.gts',
        'glimmer-ts',
        code,
        'message',
      ),
    ).toMatchInlineSnapshot(`
      {
        "kind": "property",
        "kindModifiers": "private",
        "name": "message",
        "sortText": "11",
      }
    `);
  });

  // TODO: reinstate this... seems broken in the IDE as well.
  test.skip('auto imports', async () => {
    await prepareDocument(
      'ts-template-imports-app/src/empty-fixture.gts',
      'glimmer-ts',
      stripIndent`
        import Component from '@glimmer/component';

        export default class MyComponent extends Component {
          <template>
            <div>
              hello
            </div>
          </template>
        }
      `,
    );

    const completions = await requestCompletion(
      'ts-template-imports-app/src/empty-fixture2.gts',
      'glimmer-ts',
      stripIndent`
        let a = My%
      `,
    );

    let importCompletion = completions.find(
      (k: any) => k.kind == CompletionItemKind.Variable && k.name == 'foobar',
    );

    expect(importCompletion).toMatchInlineSnapshot();
  });

  test.skip('auto imports with documentation and tags', async () => {
    await prepareDocument(
      'ts-template-imports-app/src/other.ts',
      'typescript',
      stripIndent`
        /**
         * This is a doc comment
         * @param foo
         */
        export let foobar = 123;
      `,
    );

    expect(
      await requestCompletion(
        'ts-template-imports-app/src/index.ts',
        'typescript',
        stripIndent`
          import { thing } from 'nonexistent';

          let a = foo
        `,
      ),
    ).toMatchInlineSnapshot();
  });

  test.skip('auto import - import statements - ensure all completions are resolvable', async () => {
    await prepareDocument(
      'ts-template-imports-app/src/other.ts',
      'typescript',
      stripIndent`
        export let foobar = 123;
      `,
    );

    expect(
      await requestCompletion(
        'ts-template-imports-app/src/index.ts',
        'typescript',
        stripIndent`
          import foo
        `,
      ),
    ).toMatchInlineSnapshot(`
      TODO
    `);
  });

  test('referencing own args', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      type MyComponentArgs<T> = {
        items: Set<T>;
      };

      export default class MyComponent<T> extends Component<{ Args: MyComponentArgs<T> }> {
        <template>
          {{@i%}}
        </template>
      }
    `;

    expect(await requestCompletion('ts-template-imports-app/src/index.gts', 'glimmer-ts', code))
      .toMatchInlineSnapshot(`
      [
        {
          "kind": "property",
          "kindModifiers": "",
          "name": "items",
          "sortText": "11",
        },
      ]
    `);
  });

  test('referencing block params', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class MyComponent extends Component {
        <template>
          {{#each "abc" as |letter|}}
            {{l%}}
          {{/each}}
        </template>
      }
    `;

    expect(
      await requestCompletionItem(
        'ts-template-imports-app/src/index.gts',
        'glimmer-ts',
        code,
        'letter',
      ),
    ).toMatchInlineSnapshot(`
      {
        "kind": "const",
        "kindModifiers": "",
        "name": "letter",
        "sortText": "11",
      }
    `);
  });

  test('referencing module-scope identifiers', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      const greeting: string = 'hello';

      export default class MyComponent extends Component {
        <template>
          {{g%}}
        </template>
      }
    `;
    const completions = await requestCompletion(
      'ts-template-imports-app/src/index.ts',
      'typescript',
      code,
    );
    const matches = completions.filter((item: any) => item.name === 'greeting');

    expect(matches).toMatchInlineSnapshot(`
      [
        {
          "kind": "const",
          "kindModifiers": "",
          "name": "greeting",
          "sortText": "11",
        },
      ]
    `);
  });

  test.skip('immediately after a change', async () => {
    const code = stripIndent`
      import Component from '@glimmer/component';

      export default class MyComponent<T> extends Component {
        <template>
          {{#each "abc" as |letter|}}
            {{}}
          {{/each}}
        </template>
      }
    `;

    expect(
      await requestCompletion('ts-template-imports-app/src/index.gts', 'typescript', code),
    ).toMatchInlineSnapshot();
  });
});

async function requestCompletionItem(
  fileName: string,
  languageId: string,
  content: string,
  itemLabel: string,
): Promise<any> {
  const completions = await requestCompletion(fileName, languageId, content);
  let completion = completions.find((item: any) => item.name === itemLabel);
  expect(completion).toBeDefined();
  return completion!;
}

async function requestCompletion(
  fileName: string,
  languageId: string,
  contentWithCursor: string,
): Promise<any> {
  const [offset, content] = extractCursor(contentWithCursor);
  const document = await prepareDocument(fileName, languageId, content);
  const res = await performCompletionRequest(document, offset);
  return res;
}

async function performCompletionRequest(document: TextDocument, offset: number): Promise<any> {
  const workspaceHelper = await getSharedTestWorkspaceHelper();
  const res = await workspaceHelper.tsserver.message({
    seq: workspaceHelper.nextSeq(),
    command: 'completions',
    arguments: {
      file: URI.parse(document.uri).fsPath,
      position: offset,
    },
  });

  expect(res.success).toBe(true);
  return res.body;
}
