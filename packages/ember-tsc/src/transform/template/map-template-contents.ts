import { AST, preprocess } from '@glimmer/syntax';
import { CodeInformation } from '@volar/language-server/node.js';
import { findRepairs } from 'glimmerust';
import { assert } from '../util.js';
import { codeFeatures } from './code-features.js';
import GlimmerASTMappingTree, {
  MappingSource,
  TemplateEmbedding,
} from './glimmer-ast-mapping-tree.js';
import { repairTemplate } from './template-repairs.js';
import { Directive, DirectiveKind, Range } from './transformed-module.js';

/**
 * @glimmer/syntax parses identifiers as strings. Aside from meaning
 * we often have to reverse engineer location information for them
 * by hand, it also means we can't treat mappings from identifiers
 * consistently with how we treat mappings from other AST nodes.
 *
 * This class just gives us a uniform way to store identifiers
 * or other nodes as the `source` for a mapping.
 */
export class Identifier {
  public readonly type = 'Identifier';
  public constructor(public readonly name: string) {}
}

export type Mapper = {
  /**
   * The template text that the AST's positions refer to. This is the template
   * itself, or the repaired text when parts of the template that were left
   * open have been closed. Search this text, not the template, for anything
   * located by an AST position.
   */
  templateText: string;

  /**
   * Given a @glimmer/syntax AST node, returns the corresponding start
   * and end offsets of that node in the original source.
   */
  rangeForNode: (node: AST.Node, span?: AST.Node['loc']) => Range;

  /**
   * Given a 0-based line number, returns the corresponding start and
   * end offsets for that line.
   */
  rangeForLine: (line: number) => Range;

  /**
   * Captures the existence of a directive specified by the given source
   * node and affecting the given range of text.
   */
  directive: (
    type: DirectiveKind,
    commentNode: AST.CommentStatement | AST.MustacheCommentStatement,
    location: Range,
    areaOfEffect: Range,
  ) => void;

  /**
   * Emits placeholder `ts-expect-error`s for corresponding `@glint-expect-error` directives.
   * This is called at the end of the template transformation to ensure that we're at a
   * top-level / statement-level point in the transformed code, which is a requirement for
   * the `ts-expect-error` placeholder diagnostics to be emitted.
   */
  emitDirectivePlaceholders: () => void;

  /**
   * Records an error at the given location.
   */
  error: (message: string, location: Range) => void;

  /**
   * Whether the given range of `templateText` is a placeholder, which is a
   * name that a repair inserted where one was not typed yet, as after the
   * dot of `{{this.`.
   */
  isPlaceholder: (range: Range) => boolean;

  /** Emit a newline in the transformed source */
  newline(): void;

  /** Increase the indent level for future emitted content */
  indent(): void;

  /** Decrease the indent level for future emitted content */
  dedent(): void;

  /** Append the given raw text to the transformed source */
  text(value: string): void;

  /**
   * Append the given raw text to the transformed source, creating
   * a 0-length mapping for it in the output.
   */
  synthetic(value: string): void;

  /**
   * Essentially the inverse of `emit.synthetic`, this notes the
   * presence of a template AST node at a given location while not
   * emitting anything in the resulting TS translation.
   */
  nothing(node: AST.Node, source?: MappingSource): void;

  /**
   * Append the given value to the transformed source, mapping
   * that span back to the given offset in the original source.
   */
  identifier(value: string, hbsOffset: number, hbsLength?: number): void;

  /**
   * Map all content emitted in the given callback to the span
   * corresponding to the given AST node in the original source.
   *
   * When `wideVerification` is set, an extra verification-only mapping covering
   * the callback's entire generated span is emitted so that diagnostics anchored
   * on synthetic generated boilerplate within it still map back to the node
   * (see `GlimmerASTMappingTree#wideVerification`).
   */
  forNode(
    node: AST.Node,
    callback: () => void,
    codeFeaturesForNode?: CodeInformation,
    wideVerification?: boolean,
  ): void;
  forNodeWithSpan(
    node: AST.Node,
    span: AST.Node['loc'],
    callback: () => void,
    codeFeaturesForNode?: CodeInformation,
  ): void;

  /**
   * Like `forNode`, but anchored to an explicit range in the original source
   * rather than an AST node's own span. Useful when the natural anchor is a
   * sub-token that @glimmer/syntax doesn't model as a node, such as a named
   * block's name.
   */
  forRange(
    range: Range,
    source: MappingSource,
    callback: () => void,
    codeFeaturesForNode?: CodeInformation,
    wideVerification?: boolean,
  ): void;
};

type LocalDirective = Omit<Directive, 'source'>;

/** The result of rewriting a template */
export type RewriteResult = {
  /**
   * Any errors discovered during rewriting, along with their location
   * in terms of the original source.
   */
  errors: Array<{ message: string; location: Range | undefined }>;

  /**
   * The source code and a `MappingTree` resulting from rewriting a
   * template. If the template contains unrecoverable syntax errors,
   * this may be undefined.
   */
  result?: {
    code: string;
    directives: Array<LocalDirective>;
    mapping: GlimmerASTMappingTree;
  };
};

/**
 * Syntax surrounding the contents of a template that marks it as
 * embedded within the surrounding context, like the `hbs` tag and
 * backticks on a tagged string or the `<template>` markers in a
 * `.gts`/`.gjs` file.
 */
export type EmbeddingSyntax = {
  prefix: string;
  suffix: string;
};

export type MapTemplateContentsOptions = {
  embeddingSyntax: EmbeddingSyntax;
};

/**
 * Given the text of a handlebars template (either standalone .hbs file, or the contents
 * of an embedded `<template>...</template>` within a .gts file), invokes the given callback
 * with a set of tools to emit mapped contents corresponding to
 * that template, tracking the text emitted in order to provide
 * a mapping of ranges in the input to ranges in the output.
 */
export function mapTemplateContents(
  template: string,
  { embeddingSyntax }: MapTemplateContentsOptions,
  callback: (ast: AST.Template | null, mapper: Mapper) => void,
): RewriteResult {
  let ast: AST.Template | null = null;
  let errors: Array<{ message: string; location: Range | undefined }> = [];
  let lineOffsets = calculateLineOffsets(template, embeddingSyntax.prefix.length);
  try {
    ast = preprocess(template);
  } catch (error) {
    let message = getErrorMessage(error);
    let location: Range | undefined;
    if (isHBSSyntaxError(error)) {
      location = {
        start: lineOffsets[error.hash.loc.first_line] + error.hash.loc.first_column,
        end: lineOffsets[error.hash.loc.last_line] + error.hash.loc.last_column,
      };
    } else {
      let match = /line (\d+) : column (\d+)/.exec(message);
      if (match) {
        let offset = lineOffsets[Number(match[1])] + Number(match[2]);
        location = { start: offset, end: offset };
      }
    }

    errors.push({ message, location });
  }

  // A template that is being typed often has a tag, an attribute value or a
  // mustache left open, such as `<Demo @foo="x" @na`. @glimmer/syntax either
  // rejects that, or silently drops the open tag. Either way nothing is
  // emitted for it, so completions inside it would not work. Closing what is
  // open and parsing again gives an AST to emit from.
  //
  // Each repair then replaces the error from the first parse. @glimmer/syntax
  // reports that error where it first notices something is wrong, which is
  // often the next tag. A repair's error covers the part that was left open.
  //
  // Offsets in that AST are offsets in the repaired text. Everything below
  // works with those, and `toOriginal` converts each range that is recorded
  // back to an offset in `template`.
  let toOriginal = (range: Range): Range => range;
  let isPlaceholder = (_range: Range): boolean => false;
  let templateText = template;
  if (!ast || !isComplete(template)) {
    let repairs = findRepairs(template);
    let repaired = repairTemplate(template, repairs, embeddingSyntax.prefix.length);
    if (repairs.length && isComplete(repaired.text)) {
      ast = preprocess(repaired.text);
      templateText = repaired.text;
      errors = repaired.errors;
      lineOffsets = calculateLineOffsets(repaired.text, embeddingSyntax.prefix.length);
      toOriginal = ({ start, end }) => ({
        start: repaired.toOriginalOffset(start),
        end: repaired.toOriginalOffset(end),
      });
      isPlaceholder = repaired.isPlaceholder;
    }
  }

  let segmentsStack: string[][] = [[]];
  let mappingsStack: GlimmerASTMappingTree[][] = [[]];
  let indent = '';
  let offset = 0;
  let directives: Array<LocalDirective> = [];

  // Associates all content emitted during the given callback with the
  // given range in the template source and corresponding AST node.
  // If an exception is thrown while executing the callback, the error
  // will be captured and associated with the given range, and no content
  // will be emitted.
  let captureMapping = (
    hbsRange: Range,
    source: MappingSource,
    allowEmpty: boolean,
    callback: () => void,
    codeFeaturesForNode?: CodeInformation,
    wideVerification = false,
  ): void => {
    let placeholder = isPlaceholder(hbsRange);
    hbsRange = toOriginal(hbsRange);
    let start = offset;
    let mappings: GlimmerASTMappingTree[] = [];
    let segments: string[] = [];

    segmentsStack.unshift(segments);
    mappingsStack.unshift(mappings);
    try {
      callback();
    } catch (error) {
      errors.push({ message: getErrorMessage(error), location: hbsRange });
      offset = start;
    }
    mappingsStack.shift();
    segmentsStack.shift();

    // If the offset didn't change (either because nothing was emitted
    // or because an exception was thrown), don't add a new node to the
    // mapping tree or flush any new content.
    if (start !== offset || allowEmpty) {
      let end = offset;
      let tsRange = { start, end };

      mappingsStack[0].push(
        new GlimmerASTMappingTree(
          tsRange,
          hbsRange,
          mappings,
          source,

          // Prevent TS's semantic classifications (used for semantic highlighting, see
          // https://code.visualstudio.com/api/language-extensions/semantic-highlight-guide) from being
          // source-mapped back to the glimmer template. These might be useful to reinstate at some
          // point in the future but by default tends to make the highlighting in gts files look wrong.
          augmentCodeFeaturesWithIgnoreDirectivesSupport(
            codeFeaturesForNode ?? codeFeatures.withoutHighlight,
            hbsRange,
          ),
          wideVerification,
          placeholder,
        ),
      );
      segmentsStack[0].push(...segments);
    }
  };

  /**
   * This function will conditionally augment the CodeInformation object
   * that's passed in for each mapping as a means to implement support for
   * `@glint-expect-error` directives.
   */
  function augmentCodeFeaturesWithIgnoreDirectivesSupport(
    features: CodeInformation,
    hbsRange: Range,
  ): CodeInformation {
    if (features.verification) {
      // If this code span requests verification (e.g. TS type-checking), then
      // we potentially need to decorate the `verification` value that we pass
      // back to Volar, in case we have active `glint-ignore/expect-error` directives
      // in active effect.

      let activeDirective: LocalDirective | undefined;
      for (let directive of directives) {
        if (
          directive.areaOfEffect.start <= hbsRange.start &&
          directive.areaOfEffect.end > hbsRange.start
        ) {
          if (!activeDirective) {
            activeDirective = directive;
          } else {
            // More than one directive applies here; glint-nocheck, if present, always wins.
            if (directive.kind === 'nocheck') {
              activeDirective = directive;
            }
          }
        }
      }

      if (!activeDirective) {
        return features;
      }

      if (activeDirective.kind === 'ignore' || activeDirective.kind === 'nocheck') {
        // We are currently in an ignored region of code, so don't
        // even bother performing any type-checking: override verification (i.e. type-checking) to false
        // for this mapping (note that the whole generated TS file will be type-checked but any
        // diagnostics in this region will be suppressed by Volar)
        return {
          ...features,
          verification: false,
        };
      } else if (activeDirective.kind === 'expect-error') {
        const expectErrorDirective = activeDirective;
        return {
          ...features,
          verification: {
            shouldReport: () => {
              // Keep track of any errors/diagnostics reported within this region of code...
              expectErrorDirective.errorCount++;

              // ...and suppress them from bubbling up as diagnostics/errrors/warnings.
              return false;
            },
          },
        };
      }
    }
    return features;
  }

  let mapper: Mapper = {
    templateText,
    indent() {
      indent += '  ';
    },
    dedent() {
      indent = indent.slice(2);
    },
    newline() {
      offset += 1;
      segmentsStack[0].push('\n');
    },
    text(value: string) {
      offset += value.length;
      segmentsStack[0].push(value);
    },
    synthetic(value: string) {
      if (value.length) {
        mapper.identifier(value, 0, 0);
      }
    },
    nothing(node: AST.Node, source: MappingSource = node) {
      captureMapping(mapper.rangeForNode(node), source, true, () => {});
    },
    identifier(value: string, hbsOffset: number, hbsLength = value.length) {
      let hbsRange = { start: hbsOffset, end: hbsOffset + hbsLength };
      let source = new Identifier(value);
      // A placeholder is emitted like any other name, so TypeScript offers
      // completions at it. The repair already reports that the name is
      // missing, so TypeScript's error for the placeholder is turned off. The
      // placeholder is on a line of its own so that nothing else is.
      let placeholder = isPlaceholder(hbsRange);
      if (placeholder) {
        mapper.newline();
        mapper.text('// @ts-ignore');
        mapper.newline();
      }
      captureMapping(hbsRange, source, true, () => mapper.text(value));
      if (placeholder) {
        mapper.newline();
      }
    },
    forNode(
      node: AST.Node,
      callback: () => void,
      codeFeaturesForNode?: CodeInformation,
      wideVerification?: boolean,
    ) {
      captureMapping(
        mapper.rangeForNode(node),
        node,
        false,
        callback,
        codeFeaturesForNode,
        wideVerification,
      );
    },

    forNodeWithSpan(
      node: AST.Node,
      span: AST.Node['loc'],
      callback: () => void,
      codeFeaturesForNode?: CodeInformation,
    ) {
      captureMapping(mapper.rangeForNode(node, span), node, false, callback, codeFeaturesForNode);
    },

    forRange(
      range: Range,
      source: MappingSource,
      callback: () => void,
      codeFeaturesForNode?: CodeInformation,
      wideVerification?: boolean,
    ) {
      captureMapping(range, source, false, callback, codeFeaturesForNode, wideVerification);
    },

    error(message: string, location: Range) {
      errors.push({ message, location: toOriginal(location) });
    },

    isPlaceholder: (range) => isPlaceholder(range),

    directive(
      kind: DirectiveKind,
      commentNode: AST.CommentStatement | AST.MustacheCommentStatement,
      location: Range,
      areaOfEffect: Range,
    ) {
      const directive: LocalDirective = {
        kind,
        commentNode,
        location: toOriginal(location),
        areaOfEffect: toOriginal(areaOfEffect),
        errorCount: 0,
      };

      directives.push(directive);
    },

    emitDirectivePlaceholders(): void {
      if (directives.length) {
        mapper.text('// begin directive placeholders');
        mapper.newline();
      }

      for (let directive of directives) {
        if (directive.kind !== 'expect-error') {
          continue;
        }

        mapper.forNode(
          directive.commentNode,
          () => {
            mapper.text(`// @ts-expect-error ${directive.kind}`);
          },
          {
            ...codeFeatures.withoutHighlight,
            verification: {
              shouldReport: () => {
                // This determines whether we raise the placeholder "unused ts-expect-error" diagnostic.
                // If errors were encountered in the region covered by the directive, then we suppress
                // the "unused ts-expect-error" diagnostic here.
                return directive.errorCount === 0;
              },
            },
          },
        );
        mapper.newline();
        mapper.text(';');
        mapper.newline();
      }

      if (directives.length) {
        mapper.text('// end directive placeholders');
        mapper.newline();
      }
    },

    rangeForNode: buildRangeForNode(lineOffsets),

    // Like `lineOffsets`, this is in the text that was parsed, which starts
    // after the embedding prefix.
    rangeForLine: (line: number): Range => ({
      start: lineOffsets[line],
      end: lineOffsets[line + 1] ?? embeddingSyntax.prefix.length + templateText.length,
    }),
  };

  callback(ast, mapper);

  assert(segmentsStack.length === 1);

  let code = segmentsStack[0].join('');

  let mapping = new GlimmerASTMappingTree(
    { start: 0, end: code.length },
    {
      start: 0,
      end: embeddingSyntax.prefix.length + template.length + embeddingSyntax.suffix.length,
    },
    mappingsStack[0],
    new TemplateEmbedding(),
    codeFeatures.all,
  );

  return { errors, result: { code, directives, mapping } };
}

const LEADING_WHITESPACE = /^\s+/;
const TRAILING_WHITESPACE = /\s+$/;

/**
 * Whether `template` parses, with nothing left open at its end. @glimmer/syntax
 * silently drops something still open at the end, such as `<Demo @na`, so the
 * last top-level node must reach the end of the template. This parses in
 * `codemod` mode, which keeps all whitespace, so a valid template always
 * passes.
 */
function isComplete(template: string): boolean {
  let ast;
  try {
    ast = preprocess(template, { mode: 'codemod' });
  } catch {
    return false;
  }
  let last = ast.body.at(-1);
  if (!last) {
    return template.length === 0;
  }
  let end = last.loc.endPosition;
  let templateEnd = ast.loc.endPosition;
  return end.line === templateEnd.line && end.column === templateEnd.column;
}

function calculateLineOffsets(template: string, contentOffset: number): Array<number> {
  let lines = template.split('\n');
  let total = contentOffset;
  let offsets = [contentOffset];

  for (let [index, line] of lines.entries()) {
    // lines from @glimmer/syntax are 1-indexed
    offsets[index + 1] = total;
    total += line.length + 1;
  }

  return offsets;
}

function buildRangeForNode(
  offsets: Array<number>,
): (node: AST.Node, span?: AST.Node['loc']) => Range {
  return (node, span) => {
    let { loc } = node;
    if (span) {
      loc = span;
    }
    let start = offsets[loc.start.line] + loc.start.column;
    let end = offsets[loc.end.line] + loc.end.column;

    // This makes error reporting for illegal text nodes (e.g. alongside named blocks)
    // a bit nicer by only highlighting the content rather than all the surrounding
    // newlines and attendant whitespace
    if (node.type === 'TextNode') {
      let leading = LEADING_WHITESPACE.exec(node.chars)?.[0].length ?? 0;
      let trailing = TRAILING_WHITESPACE.exec(node.chars)?.[0].length ?? 0;

      if (leading !== node.chars.length) {
        start += leading;
        end -= trailing;
      }
    }

    return { start, end };
  };
}

interface HBSSyntaxError extends Error {
  hash: {
    text: string;
    token: string;
    line: number;
    loc: {
      first_line: number;
      last_line: number;
      first_column: number;
      last_column: number;
    };
  };
}

function getErrorMessage(error: unknown): string {
  return (error as any)?.message ?? '(unknown error)';
}

function isHBSSyntaxError(error: unknown): error is HBSSyntaxError {
  if (typeof error === 'object' && !!error && 'hash' in error) {
    let { hash } = error as any;
    return typeof hash?.loc === 'object';
  }

  return false;
}
