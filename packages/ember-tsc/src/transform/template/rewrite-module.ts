import { GlintEmitMetadata } from '@glint/ember-tsc/config-types';
import * as path from 'node:path';
import type ts from 'typescript';
import type { ContentTagError } from '../../environment-ember-template-imports/-private/environment/common.js';
import { GlintEnvironment } from '../../config/index.js';
import { assert, TSLib } from '../util.js';

import { CorrelatedSpansResult, PartialCorrelatedSpan } from './inlining/index.js';
import { calculateTaggedTemplateSpans } from './inlining/tagged-strings.js';
import TransformedModule, {
  CorrelatedSpan,
  Directive,
  SourceFile,
  TransformError,
} from './transformed-module.js';

/**
 * Input to the process of rewriting a template, containing:
 *   script: the backing JS/TS module for a component, which may contain
 *           embedded templates depending on the environment
 */
export type RewriteInput = { script: SourceFile };

/**
 * Given the script and/or template that together comprise a component module,
 * returns a `TransformedModule` representing the combined result, with the
 * template(s), either alongside or inline, rewritten into equivalent TypeScript
 * in terms of the active glint environment's exported types.
 *
 * May return `null` if an unrecoverable parse error occurs or if there is
 * no transformation to be done.
 */
export function rewriteModule(
  ts: TSLib,
  { script }: RewriteInput,
  environment: GlintEnvironment,
  clientId?: string,
): TransformedModule | null {
  let { errors, directives, partialSpans } = calculateCorrelatedSpans(
    ts,
    script,
    environment,
    clientId,
  );

  return buildTransformedModule(script, { errors, directives, partialSpans });
}

/**
 * Assembles the final `TransformedModule` from the spans and errors collected
 * for a script. Shared by `rewriteModule` and `rewriteModuleStandalone`.
 */
export function buildTransformedModule(
  script: SourceFile,
  { errors, directives, partialSpans }: CorrelatedSpansResult,
): TransformedModule | null {
  if (!partialSpans.length && !errors.length) {
    return null;
  }

  let sparseSpans = completeCorrelatedSpans(partialSpans);
  let { contents, correlatedSpans } = calculateTransformedSource(script, sparseSpans, directives);

  // When the .gts/.gjs source has a syntax error (which happens constantly
  // while the user is mid-keystroke, e.g. right after typing `foo.`),
  // content-tag usually still finds the templates, so they are transformed as
  // usual and TypeScript reports the syntax error itself. When a template has
  // no closing tag, its raw `<template>` is still in the output above. We
  // keep that so TypeScript's error-tolerant parser can continue to power
  // completions/hover/navigation in the script portions of the file. The
  // flood of misleading syntax/type errors TS would report against the raw
  // `<template>` tag is suppressed via the mappings instead:
  // `toVolarMappings` disables `verification` for every mapping when a
  // content-tag error is present, so Volar drops all TS diagnostics for the
  // file. The content-tag error itself is preserved on `errors` and surfaced
  // by the TS plugin (and by the CLI's decorateProgram patch).
  return new TransformedModule(contents, errors, directives, correlatedSpans, script.filename);
}

/**
 * Locates any embedded templates in the given AST and returns a corresponding
 * `PartialCorrelatedSpan` for each, as well as any errors encountered. These
 * spans are then used in `rewriteModule` above to calculate the full set of
 * source-to-source location information as well as the final transformed source
 * string.
 */
function calculateCorrelatedSpans(
  ts: TSLib,
  script: SourceFile,
  environment: GlintEnvironment,
  clientId?: string,
): CorrelatedSpansResult {
  let directives: Array<Directive> = [];
  let errors: Array<TransformError> = [];

  let partialSpans: Array<PartialCorrelatedSpan> = [];

  if (clientId === 'tsserver-plugin') {
    partialSpans.push(generateAutoImportAnchor(script));
  }

  let { ast, emitMetadata, error, recoveredErrors } = parseScript(ts, script, environment);

  // When a template has no closing tag, its raw `<template>` is still in the
  // output, so TypeScript's diagnostics are turned off and content-tag's
  // error is reported. The templates that were found may then have been cut
  // at the wrong closing tag, so their own errors are left out. They are
  // still transformed, so completions in them keep working.
  //
  // Only the missing closing tags are reported. The markup of a template that
  // was not found is read as code, which gives errors that mean nothing.
  //
  // Any other error in a file whose templates were found is left to
  // TypeScript, which reports the syntax error itself along with its usual
  // diagnostics for the rest of the file.
  let missingClosingTags = recoveredErrors.filter((error) => error.kind === 'missing-closing-tag');
  let templatesMissed = missingClosingTags.length > 0;
  for (let missingClosingTag of missingClosingTags) {
    errors.push(recoveredTransformError(missingClosingTag, script));
  }

  if (error) {
    errors.push(toTransformError(error, script));

    // We've hit a parsing error, so we need to immediately return as the parsed
    // document must be correct before we can continue.
    return { errors, directives, partialSpans };
  }

  ts.transform(ast, [
    (context) =>
      function visit<T extends ts.Node>(node: T): T {
        // The gts/gjs preprocessor rewrites every `<template>` into a tagged
        // template expression using a compiler-synthesized tag (see
        // `environment-ember-template-imports/-private/environment/{preprocess,transform}.ts`).
        // We look for those tagged templates here and hand them to
        // `calculateTaggedTemplateSpans`, which only processes the synthesized
        // tag — user-authored `hbs`...`` tagged strings are not supported.
        if (ts.isTaggedTemplateExpression(node)) {
          let meta = emitMetadata.get(node);
          let result = calculateTaggedTemplateSpans(ts, node, meta, script, environment);

          directives.push(...result.directives);
          if (!templatesMissed) errors.push(...result.errors);
          partialSpans.push(...result.partialSpans);
        } else if (ts.isModuleDeclaration(node)) {
          // don't traverse into declare module
          return node;
        }

        return ts.visitEachChild(node, visit, context);
      },
  ]);

  return { errors, directives, partialSpans };
}

export type ParseError =
  | string
  | {
      isContentTagError: true;
      message: string;
      line: number;
      column: number;
      file: string;
      help: string;
      raw: string;
    };

type ParseResult = {
  ast: ts.SourceFile;
  emitMetadata: WeakMap<ts.Node, GlintEmitMetadata>;
  error?: ParseError;
  /**
   * The errors in a file with a syntax error whose templates were still
   * looked for. Unlike `error`, the templates that were found were
   * transformed, so the file is processed as usual.
   */
  recoveredErrors: Array<ContentTagError>;
};

/**
 * Translates the error thrown by an environment's `preprocess` step (for the
 * built-in environment: content-tag) into a `TransformError` positioned in the
 * original source.
 */
export function toTransformError(error: ParseError, script: SourceFile): TransformError {
  if (typeof error === 'string') {
    return {
      message: error,
      location: { start: 0, end: script.contents.length - 1 },
      source: script,
    };
  }

  // Translate content-tag's 1-based (line, column) into an absolute
  // offset in the original source. We use the line/column verbatim
  // (rather than shifting back a line) so the diagnostic lands exactly
  // where content-tag's own snippet points — including for cases like
  // `Unexpected eof` where the report sits at the end of a broken
  // closing tag. The previous implementation summed the first
  // `error.line` lines' lengths *without* their newlines, which by
  // coincidence landed on the line above for some inputs and pointed
  // at a blank line (or past EOF) for others (e.g. a `.gts` ending in
  // `</templat\n`, which would render an empty source snippet).
  let lines = script.contents.split('\n');
  let lineIdx = Math.max(0, Math.min(error.line - 1, lines.length - 1));
  let lineStart = 0;
  for (let i = 0; i < lineIdx; i++) {
    lineStart += lines[i].length + 1; // +1 for the consumed `\n`
  }
  let lineLength = lines[lineIdx]?.length ?? 0;
  // Clamp the column to the last *character* of the line, not the
  // newline that follows it. Otherwise a 1-char-wide diagnostic at
  // (line N, col past EOL) would span across the `\n` into line N+1
  // and TS would render two source-snippet lines (the second one
  // empty) instead of just the offending one.
  let col = lineLength === 0 ? 0 : Math.max(0, Math.min(error.column - 1, lineLength - 1));
  let start = lineStart + col;
  let end = Math.min(start + 1, script.contents.length);

  return {
    isContentTagError: true,
    // Use only `error.message` here. `error.help` is content-tag's pretty-
    // printed source snippet with its own (1-based, post-error-line) line
    // numbers, which conflict with the line/column the surrounding
    // diagnostic surface (tsc, tsserver, LSP) reports for `location`.
    // Including both produced output like
    //   src/Foo.gts(6,11): error TS0: Unexpected token ...
    //
    //    7 │ }
    // where the two line numbers disagree and confuse readers.
    message: error.message,
    source: script,
    location: {
      start,
      end,
    },
  };
}

function parseScript(ts: TSLib, script: SourceFile, environment: GlintEnvironment): ParseResult {
  let { filename, contents } = script;
  let extension = path.extname(filename);
  let emitMetadata = new WeakMap<ts.Node, GlintEmitMetadata>();
  let setEmitMetadata = (node: ts.Node, data: GlintEmitMetadata): void =>
    void emitMetadata.set(node, Object.assign(emitMetadata.get(node) ?? {}, data));

  let { preprocess, transform } = environment.getConfigForExtension(extension) ?? {};

  let original: {
    contents: string;
    data?: {
      // SAFETY: type exists elsewhere (the environments)
      templateLocations: any[];
      contentTagErrors?: Array<ContentTagError>;
    };
  } = { contents, data: { templateLocations: [] } };

  let preprocessed = original;
  let error: ParseError | undefined;

  try {
    preprocessed = preprocess?.(contents, filename) ?? original;
  } catch (e) {
    error = parseError(e, filename);
  }

  let ast = ts.createSourceFile(
    filename,
    // contents will be transformed and placeholder'd content
    // or, in the event of a parse error, the original content
    // in which case, TS will report a ton of errors about some goofy syntax.
    // We'll want to ignore all of that and only display our parsing error from content-tag.
    preprocessed.contents,
    ts.ScriptTarget.Latest,
    true, // setParentNodes
  );

  // Only transform if we don't have a parse error
  if (!error && transform) {
    let { transformed } = ts.transform(ast, [
      (context) => transform!(preprocessed.data, { ts, context, setEmitMetadata }),
    ]);

    assert(transformed.length === 1 && ts.isSourceFile(transformed[0]));
    ast = transformed[0];
  }

  return {
    ast,
    emitMetadata,
    error,
    recoveredErrors: preprocessed.data?.contentTagErrors ?? [],
  };
}

/**
 * Turns an error from a file whose templates were found without parsing it
 * into a `TransformError`.
 */
export function recoveredTransformError(
  error: ContentTagError,
  script: SourceFile,
): TransformError {
  let { contents } = script;
  // A missing closing tag is reported on the whole opening tag.
  if (error.kind === 'missing-closing-tag') {
    return {
      isContentTagError: true,
      message: error.message,
      source: script,
      location: { start: error.start, end: error.end },
    };
  }

  // Any other error is one character wide. An error at the end of the file is
  // shown on the last character that is not whitespace, and an error at the
  // end of a line on the last character of that line, so the snippet shows
  // code rather than an empty line.
  let contentEnd = contents.trimEnd().length;
  let start = error.start >= contentEnd ? Math.max(0, contentEnd - 1) : error.start;
  if (contents[start] === '\n' && start > 0 && contents[start - 1] !== '\n') {
    start -= 1;
  }
  return {
    isContentTagError: true,
    message: error.message,
    source: script,
    location: { start, end: Math.min(start + 1, contents.length) },
  };
}

export function parseError(e: unknown, filename: string): ParseError {
  if (typeof e === 'object' && e !== null) {
    // Parse Errors from the rust parser
    if ('source_code' in e) {
      // We remove the blank links in the error because swc
      // pads errors with a leading and trailing blank line.
      // the error is typically meant for the terminal, so making it
      // stand out a bit more is a good, but that's more a presentation
      // concern than just pure error information (which is what we need).
      // @ts-expect-error object / property narrowing isn't available until TS 5.1
      let lines = e.source_code.split('\n').filter(Boolean);
      // Example:
      // '  × Unexpected eof'
      // '   ╭─[/home/nullvoxpopuli/Development/OpenSource/glint/test-packages/ts-template-imports-app/src/index.gts:6:1]'
      // ' 6 │ '
      // ' 7 │ export const X = <tem'
      // '   ╰────'
      let raw = lines.join('\n');
      let message = lines[0].replace('×', '').trim();
      let info = lines[1];
      // a filename may have numbers in it, so we want to remove the filename
      // before regex searching for numbers at the end of this line
      let strippedInfo = info.replace(filename, '');
      let matches = [...strippedInfo.matchAll(/\d+/g)];
      let line = parseInt(matches[0][0], 10);
      let column = parseInt(matches[1][0], 10);
      // The help omits the original file name, because TS will provide that.
      let help = lines.slice(2).join('\n');

      return {
        isContentTagError: true,
        raw,
        message,
        line,
        column,
        file: filename,
        help,
      };
    }
  }

  return `${e}`;
}

/**
 * Given a sparse `CorrelatedSpan` array and the original source for a module,
 * returns the resulting full transformed source string for that module, as
 * well as a filled-in array of correlated spans that includes chunks of the
 * original source that were not transformed.
 */
function calculateTransformedSource(
  originalFile: SourceFile,
  sparseSpans: Array<CorrelatedSpan>,
  directives: Array<Directive>,
): { contents: string; correlatedSpans: Array<CorrelatedSpan> } {
  let correlatedSpans: Array<CorrelatedSpan> = [];
  let originalOffset = 0;
  let transformedOffset = 0;

  for (let span of sparseSpans) {
    let interstitial = originalFile.contents.slice(originalOffset, span.insertionPoint);

    if (interstitial.length) {
      correlatedSpans.push({
        originalFile,
        originalStart: originalOffset,
        originalLength: interstitial.length,
        insertionPoint: originalOffset,
        transformedStart: transformedOffset,
        transformedLength: interstitial.length,
        transformedSource: interstitial,
      });
    }

    correlatedSpans.push(span);

    transformedOffset += interstitial.length + span.transformedLength;
    originalOffset +=
      interstitial.length + (span.originalFile === originalFile ? span.originalLength : 0);
  }

  let trailingContent = originalFile.contents.slice(originalOffset);

  const trailingSpan: CorrelatedSpan = {
    originalFile,
    originalStart: originalOffset,
    originalLength: trailingContent.length + 1,
    insertionPoint: originalOffset,
    transformedStart: transformedOffset,
    transformedLength: trailingContent.length + 1,
    transformedSource: trailingContent,
  };

  correlatedSpans.push(trailingSpan);

  const placeholderContent = '\n\n// @ts-expect-error placeholder for glint-expect-error\n;\n';

  for (let directive of directives) {
    if (directive.kind === 'expect-error') {
      correlatedSpans.push({
        originalFile,
        originalStart: directive.location.start,
        originalLength: directive.location.end - directive.location.start,
        insertionPoint: originalOffset + trailingContent.length,
        transformedSource: placeholderContent,
        transformedStart: transformedOffset + trailingContent.length,
        transformedLength: placeholderContent.length,
      });
    }
  }

  return {
    contents: correlatedSpans.map((span) => span.transformedSource).join(''),
    correlatedSpans,
  };
}

/**
 * Given an array of `PartialCorrelatedSpan`s for a file, calculates
 * their `transformedLength` and `transformedStart` values, resulting
 * in full `CorrelatedSpan`s.
 */
function completeCorrelatedSpans(
  partialSpans: Array<PartialCorrelatedSpan>,
): Array<CorrelatedSpan> {
  let correlatedSpans: Array<CorrelatedSpan> = [];

  for (let i = 0; i < partialSpans.length; i++) {
    let current = partialSpans[i];
    let transformedLength = current.transformedSource.length;
    let transformedStart = current.insertionPoint;
    if (i > 0) {
      let previous = correlatedSpans[i - 1];
      transformedStart =
        previous.transformedStart +
        previous.transformedSource.length +
        (current.insertionPoint - previous.insertionPoint - previous.originalLength);
    }

    correlatedSpans.push({ ...current, transformedStart, transformedLength });
  }

  return correlatedSpans;
}

/**
 * Insert a triple-slash reference directive to the top of the transformed file which provides
 * an anchor/insertion point for auto-imports. This fixes an issue where auto-imports
 * don't work for the first import in a file.
 *
 * Because we don't provide any mapping information to Volar, the internal error that
 * this generates is quietly swallowed when Volar reverse source-maps the error back to
 * .gts/.gjs. This is hacky but I don't know of any other (non-upstream) fix for this.
 *
 * Potential upstream Volar fix for this:
 * https://github.com/volarjs/volar.js/pull/281
 */
function generateAutoImportAnchor(script: SourceFile): PartialCorrelatedSpan {
  return {
    originalFile: script,
    originalStart: 0,
    originalLength: 0,
    insertionPoint: 0,
    transformedSource: '/// <reference types="__GLINT_AUTO_IMPORT_ANCHOR__" />\n',
  };
}
