import { afterEach, describe, expect, test } from 'vitest';
import { execa } from 'execa';
import stripAnsi from 'strip-ansi';
import { unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PROJECT_ROOT = resolve(__dirname, '..');
const SRC_DIR = resolve(PROJECT_ROOT, 'src');
// Invoke the binary directly with `node` rather than going through `pnpm
// ember-tsc`. The `pnpm` wrapper can prepend deprecation warnings or other
// noise to stdout, which previously forced us to keep only lines mentioning
// the target file — that positive-include filter risked hiding real
// diagnostic output (additional errors, the trailing `Found N error...`
// summary, etc.). Running the bin directly gives us the unfiltered output
// `ember-tsc` itself produces, so the snapshot is exhaustive.
const EMBER_TSC_BIN = resolve(
  PROJECT_ROOT,
  '..',
  '..',
  'packages',
  'ember-tsc',
  'bin',
  'ember-tsc.js',
);

// Regression test for https://github.com/typed-ember/glint/issues/1148.
// `ember-tsc` (volar's `runTsc`) used to silently drop content-tag parse
// errors — a broken `<template>` tag would not be reported at all.
describe('ember-tsc surfaces content-tag parse errors', () => {
  const targets: string[] = [];

  afterEach(() => {
    while (targets.length) {
      try {
        unlinkSync(targets.pop()!);
      } catch {
        // ignore
      }
    }
  });

  test('reports an unclosed <template> tag and exits non-zero', async () => {
    const target = resolve(SRC_DIR, '_broken_template.gts');
    targets.push(target);
    writeFileSync(
      target,
      [
        `import Component from '@glimmer/component';`,
        ``,
        `export default class Broken extends Component {`,
        `  <template>`,
        `    <div></div>`,
        `  </template`,
        `}`,
        ``,
      ].join('\n'),
    );

    const result = await execa('node', [EMBER_TSC_BIN, '--noEmit'], {
      cwd: PROJECT_ROOT,
      reject: false,
      all: true,
    });

    const diagnostic = stripAnsi(result.all ?? '').trimEnd();

    expect(result.exitCode, `output:\n${result.all}`).not.toBe(0);
    // Snapshot the formatted diagnostic line. This guards against the
    // previous bug where content-tag's `help` text (with its own line
    // numbers) was concatenated into the message, producing output with
    // two conflicting line numbers — e.g.:
    //   src/_broken_template.gts(6,11): error TS0: Unexpected token ...
    //
    //    7 │ }
    //      ╰────
    // The diagnostic should report a single line/column, matching the
    // location TypeScript itself emits in the header. The closing tag is
    // missing, so the error is on the `<template>` that is not closed.
    expect(diagnostic).toMatchInlineSnapshot(
      `"src/_broken_template.gts(4,3): error TS0: The closing \`</template>\` tag is missing"`,
    );
  });

  test('--pretty output renders the offending source line under the header', async () => {
    const target = resolve(SRC_DIR, '_broken_template_pretty.gts');
    targets.push(target);
    writeFileSync(
      target,
      [
        `import Component from '@glimmer/component';`,
        ``,
        `export default class Broken extends Component {`,
        `  <template>`,
        `    <div></div>`,
        `  </template`,
        `}`,
        ``,
      ].join('\n'),
    );

    const result = await execa('node', [EMBER_TSC_BIN, '--noEmit', '--pretty'], {
      cwd: PROJECT_ROOT,
      reject: false,
      all: true,
    });

    expect(result.exitCode, `output:\n${result.all}`).not.toBe(0);

    // Snapshot the full (ansi-stripped) output. Because we invoke the bin
    // directly there is no wrapper noise to filter around.
    const block = stripAnsi(result.all ?? '').trimEnd();

    // Regression guard: previously this block printed an empty source line
    // (because the diagnostic was attached to the SourceFile holding
    // volar's whitespace-blanked transformed text), e.g.:
    //   src/Broken.gts:6:11 - error TS0: Unexpected token ...
    //
    //   6
    //
    //   Found 1 error in src/Broken.gts:6
    // The fix attaches the diagnostic to a synthetic SourceFile built from
    // the *original* .gts text, so TS prints the actual offending line and
    // a caret pointing at the bad column.
    expect(block).toMatchInlineSnapshot(`
      "src/_broken_template_pretty.gts:4:3 - error TS0: The closing \`</template>\` tag is missing

      4   <template>
          ~~~~~~~~~~


      Found 1 error in src/_broken_template_pretty.gts:4"
    `);
  });

  // Regression test for the comment thread on PR #1149 where an unclosed
  // `</template` tag *followed by a blank line* (so the broken tag is not
  // the last line of the file) was being reported on a totally empty
  // source line. Two bugs combined to produce that:
  //   1. The offset translation summed the first `error.line` lines'
  //      lengths without their newlines, which shifted the rendered
  //      position back by roughly one line per blank line in the file.
  //   2. content-tag for `Unexpected eof` reports a column past the end
  //      of the line of the broken tag, so a 1-char-wide diagnostic
  //      starting there would land on the trailing `\n` and TS would
  //      render the empty line below the broken tag.
  // The diagnostic now sits on the `<template>` whose closing tag is
  // missing, and must still land on that line, not on a blank one.
  test('reports the line of the unclosed template even with a blank line before it', async () => {
    const target = resolve(SRC_DIR, '_broken_template_blank.gts');
    targets.push(target);
    writeFileSync(
      target,
      [
        ``,
        `<template>`,
        `  text here, but not on the next line (which is empty)`,
        ``,
        `</templat`,
        ``,
      ].join('\n'),
    );

    const result = await execa('node', [EMBER_TSC_BIN, '--noEmit', '--pretty'], {
      cwd: PROJECT_ROOT,
      reject: false,
      all: true,
    });

    expect(result.exitCode, `output:\n${result.all}`).not.toBe(0);

    const block = stripAnsi(result.all ?? '').trimEnd();

    expect(block).toMatchInlineSnapshot(`
      "src/_broken_template_blank.gts:2:1 - error TS0: The closing \`</template>\` tag is missing

      2 <template>
        ~~~~~~~~~~


      Found 1 error in src/_broken_template_blank.gts:2"
    `);
  });
});

// Regression test for https://github.com/typed-ember/glint/issues/1221.
// `ember-tsc` surfaced content-tag parse errors (above) but dropped handlebars
// parse errors from individual `<template>` tags: the broken template
// contributed no transformed output, so TypeScript had nothing to report and
// the whole template went silently unchecked.
describe('ember-tsc surfaces handlebars parse errors', () => {
  const targets: string[] = [];

  afterEach(() => {
    while (targets.length) {
      try {
        unlinkSync(targets.pop()!);
      } catch {
        // ignore
      }
    }
  });

  test('reports an unclosed block inside a template and exits non-zero', async () => {
    const target = resolve(SRC_DIR, '_broken_handlebars.gts');
    targets.push(target);
    writeFileSync(
      target,
      [
        `import Component from '@glimmer/component';`,
        ``,
        `export default class Broken extends Component {`,
        `  <template>`,
        // A `{{! }}` comment ends at the first `}}` (the one closing
        // `{{array}}`), so the `{{#let}}` after it is parsed as content and
        // never closed.
        `    {{! ---- {{array}} bound via {{#let}} ---- }}`,
        `    <div></div>`,
        `  </template>`,
        `}`,
        ``,
      ].join('\n'),
    );

    const result = await execa('node', [EMBER_TSC_BIN, '--noEmit'], {
      cwd: PROJECT_ROOT,
      reject: false,
      all: true,
    });

    const diagnostic = stripAnsi(result.all ?? '').trimEnd();

    expect(result.exitCode, `output:\n${result.all}`).not.toBe(0);
    expect(diagnostic).toMatchInlineSnapshot(`
      "src/_broken_handlebars.gts(5,42): error TS0: Parse error on line 4:
      ...}    <div></div>  
      ---------------------^
      Expecting 'OPEN_INVERSE_CHAIN', 'INVERSE', 'OPEN_ENDBLOCK', got 'EOF'"
    `);
  });
});
