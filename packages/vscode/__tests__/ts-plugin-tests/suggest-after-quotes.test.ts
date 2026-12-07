import { commands, languages, Position, Range, Selection, Uri, ViewColumn, window } from 'vscode';
import * as path from 'path';
import { afterEach, describe, test } from 'mocha';
import { expect } from 'expect';
import { hasCompletions, isQuotesAfterEquals } from '../../src/suggest-after-quotes';
import { waitUntil } from '../helpers/async';

describe('isQuotesAfterEquals', () => {
  test('matches the quotes added after an attribute name and `=`', () => {
    expect(isQuotesAfterEquals('  <Demo @name=', '""', 0)).toBe(true);
    expect(isQuotesAfterEquals('  <Demo @name=', "''", 0)).toBe(true);
  });

  test('does not match other changes', () => {
    expect(isQuotesAfterEquals('  <Demo @name', '""', 0)).toBe(false);
    expect(isQuotesAfterEquals('  <Demo @name=', '"', 0)).toBe(false);
    expect(isQuotesAfterEquals('  <Demo @name=', '""', 2)).toBe(false);
    expect(isQuotesAfterEquals('  <Demo @name=', '"one"', 0)).toBe(false);
  });
});

describe('suggestions after auto-inserted quotes', () => {
  const rootDir = path.resolve(__dirname, '../../../__fixtures__/ember-app');

  afterEach(async () => {
    while (window.activeTextEditor) {
      await commands.executeCommand('workbench.action.files.revert');
      await commands.executeCommand('workbench.action.closeActiveEditor');
    }
  });

  test('opens the values of an argument between the quotes added after `=`', async () => {
    let uri = Uri.file(`${rootDir}/src/index.gts`);
    let editor = await window.showTextDocument(uri, { viewColumn: ViewColumn.One });
    let document = editor.document;
    let contents = [
      "import Component from '@glimmer/component';",
      "class Demo extends Component<{ Args: { name?: 'one' | 'two'; foo?: number } }> {",
      '  <template>{{@name}}</template>',
      '}',
      // A type error, so that a diagnostic shows when the TS plugin is ready.
      'let s: string = 123;',
      '<template>',
      '  ',
      '</template>',
      '',
    ].join('\n');
    await editor.edit((edit) => edit.replace(new Range(0, 0, document.lineCount, 0), contents));
    await waitUntil(() => languages.getDiagnostics(uri).length, 'the TS plugin to start');

    editor.selection = new Selection(new Position(6, 2), new Position(6, 2));
    // The editor can lose focus while the TS plugin starts, and then the
    // typed text goes nowhere.
    await window.showTextDocument(document, { viewColumn: ViewColumn.One });
    await commands.executeCommand('type', { text: '<Demo @name=' });
    await waitUntil(
      () => document.lineAt(6).text === '  <Demo @name=""',
      () => `quotes to be added, line is ${JSON.stringify(document.lineAt(6).text)}`,
    );

    // The suggestion list opens once the completions arrive, which can take
    // a while. Accepting does nothing until it is open.
    await waitUntil(
      async () => {
        await commands.executeCommand('acceptSelectedSuggestion');
        return document.lineAt(6).text === '  <Demo @name="one"';
      },
      () => `a value to be accepted, line is ${JSON.stringify(document.lineAt(6).text)}`,
    );
  });

  test('opens them after a nested template element and a closing tag in a comment', async () => {
    let uri = Uri.file(`${rootDir}/src/index.gts`);
    let editor = await window.showTextDocument(uri, { viewColumn: ViewColumn.One });
    let document = editor.document;
    let contents = [
      "import Component from '@glimmer/component';",
      "class Demo extends Component<{ Args: { name?: 'one' | 'two'; foo?: number } }> {",
      '  <template>{{@name}}</template>',
      '}',
      'let s: string = 123;',
      '<template>',
      '  <table><template id="row"><tr></tr></template></table>',
      '  {{!-- </template> --}}',
      '  ',
      '</template>',
      '',
    ].join('\n');
    await editor.edit((edit) => edit.replace(new Range(0, 0, document.lineCount, 0), contents));
    await waitUntil(() => languages.getDiagnostics(uri).length, 'the TS plugin to start');

    editor.selection = new Selection(new Position(8, 2), new Position(8, 2));
    // The editor can lose focus while the TS plugin starts, and then the
    // typed text goes nowhere.
    await window.showTextDocument(document, { viewColumn: ViewColumn.One });
    await commands.executeCommand('type', { text: '<Demo @name=' });
    await waitUntil(
      () => document.lineAt(8).text === '  <Demo @name=""',
      () => `quotes to be added, line is ${JSON.stringify(document.lineAt(8).text)}`,
    );

    // The suggestion list opens once the completions arrive, which can take
    // a while. Accepting does nothing until it is open.
    await waitUntil(
      async () => {
        await commands.executeCommand('acceptSelectedSuggestion');
        return document.lineAt(8).text === '  <Demo @name="one"';
      },
      () => `a value to be accepted, line is ${JSON.stringify(document.lineAt(8).text)}`,
    );
  });

  test('only finds completions where there are values to offer', async () => {
    let uri = Uri.file(`${rootDir}/src/index.gts`);
    let editor = await window.showTextDocument(uri, { viewColumn: ViewColumn.One });
    let document = editor.document;
    let contents = [
      "import Component from '@glimmer/component';",
      "class Demo extends Component<{ Args: { name?: 'one' | 'two'; foo?: number } }> {",
      '  <template>{{@name}}</template>',
      '}',
      'let s: string = 123;',
      '<template>',
      '  <Demo @name="" @foo="" />',
      '</template>',
      '',
    ].join('\n');
    await editor.edit((edit) => edit.replace(new Range(0, 0, document.lineCount, 0), contents));
    await waitUntil(() => languages.getDiagnostics(uri).length, 'the TS plugin to start');

    let line = document.lineAt(6).text;
    let name = new Position(6, line.indexOf('@name=""') + '@name="'.length);
    let foo = new Position(6, line.indexOf('@foo=""') + '@foo="'.length);
    expect(await hasCompletions(document, name)).toBe(true);
    expect(await hasCompletions(document, foo)).toBe(false);
  });
});
