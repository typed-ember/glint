import { AST } from '@glimmer/syntax';
import { CodeInformation } from '@volar/language-server/node.js';
import { GlintEmitMetadata, GlintSpecialForm } from '@glint/ember-tsc/config-types';
import { assert, unreachable } from '../util.js';
import { TextContent } from './glimmer-ast-mapping-tree.js';
import {
  EmbeddingSyntax,
  Identifier,
  mapTemplateContents,
  RewriteResult,
} from './map-template-contents.js';
import ScopeStack from './scope-stack.js';

const SPLATTRIBUTES = '...attributes';

// Matches names that are safe to emit as a JS PropertyAccessExpression
// (e.g. `foo`, `_bar`, `$baz0`). Used by `emitIdentifierReference` to decide
// between `Globals.NAME` (which preserves JSDoc on hover/completions) and
// the bracket-string fallback `Globals["NAME"]` for hyphenated keywords.
const VALID_JS_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

// Tag names that become valid JS identifiers once hyphens are substituted
// with underscores, and can therefore be emitted as `elementTypes.tag_name`
// property accesses (see `emitPlainElement`).
const IDENTIFIER_SAFE_TAG_NAME = /^[A-Za-z_$][A-Za-z0-9_$-]*$/;

// https://html.spec.whatwg.org/multipage/parsing.html#html-integration-point
const SVG_HTML_INTEGRATION_POINTS = new Set(['foreignObject', 'desc', 'title']);

// Mapping capabilities for the two discarded `elementTypes` tag-name
// references (see `emitPlainElement`): the identifier form serves hover, the
// quoted-key form serves navigation (definition/references). Everything else
// is disabled so the two mappings can't produce duplicate or misanchored
// results for other language features.
const TAG_NAME_HOVER_FEATURES: CodeInformation = {
  semantic: { shouldHighlight: () => false },
  navigation: false,
  completion: false,
  verification: false,
};

const TAG_NAME_NAVIGATION_FEATURES: CodeInformation = {
  semantic: false,
  navigation: true,
  completion: false,
  verification: false,
};

// The `__glintY__`/`__glintY__.element` target argument of
// `applyTagAttributes`/`applyAttributes` is mapped onto the attribute node
// purely so that "can't apply attributes to this element" diagnostics show up
// on the attribute. It must not serve hover, navigation, or completion —
// those would surface the private `__glintY__` binding when pointing at the
// attribute name.
const ATTR_TARGET_FEATURES: CodeInformation = {
  semantic: false,
  navigation: false,
  completion: false,
  verification: true,
};

// Hyphenated globals translated to identifier-safe aliases declared on the
// `Globals` interface (see `KeywordAliasesForEmber` in
// `types/-private/dsl/globals.d.ts`). Aliases substitute `-` with `_` so the
// emitted identifier has the SAME length as the source keyword, which keeps
// the Volar source-to-TS character mapping balanced and lets hover surface
// JSDoc within the keyword token.
const HYPHENATED_GLOBAL_ALIASES: Record<string, string> = {
  'each-in': 'each_in',
  'has-block': 'has_block',
  'has-block-params': 'has_block_params',
  'in-element': 'in_element',
  'unique-id': 'unique_id',
};

// The HTML spec's "listed elements": the controls `form.elements` exposes.
// https://html.spec.whatwg.org/multipage/forms.html#category-listed
export const FORM_CONTROL_TAGS = [
  'button',
  'fieldset',
  'input',
  'object',
  'output',
  'select',
  'textarea',
] as const;

// How many controls can render under one name: none, one (of these types), several.
type Count = { none: boolean; one: Set<string>; many: boolean };

// What a form renders under one name: how many controls of which types, their
// values when all are radios, and whether a control of unknown type can.
type FoundControl = Count & {
  radioValues: Set<string> | null;
  unknown: boolean;
};
type FoundControls = Map<string, FoundControl>;

const NONE: Count = { none: true, one: new Set(), many: false };

function mergeControls(
  branches: Array<FoundControl | undefined>,
  combine: (counts: Array<Count>) => Count,
): FoundControl {
  let present = branches.filter((control) => control !== undefined);
  let { none, one, many } = combine(branches.map((control) => control ?? NONE));
  return {
    none,
    one,
    many,
    radioValues: present.every((control) => control.radioValues)
      ? new Set(present.flatMap((control) => [...(control.radioValues ?? [])]))
      : null,
    unknown: present.some((control) => control.unknown),
  };
}

const sum = (counts: Array<Count>): Count =>
  counts.reduce((a, b) => ({
    none: a.none && b.none,
    one: new Set([...(b.none ? a.one : []), ...(a.none ? b.one : [])]),
    many: a.many || b.many || (a.one.size > 0 && b.one.size > 0),
  }));

const either = (counts: Array<Count>): Count => ({
  none: counts.some((count) => count.none),
  one: new Set(counts.flatMap((count) => [...count.one])),
  many: counts.some((count) => count.many),
});

// Adds the controls of content rendered after `found`.
function addControls(found: FoundControls, next: FoundControls): void {
  for (let [name, control] of next) {
    let current = found.get(name);
    found.set(name, current ? mergeControls([current, control], sum) : control);
  }
}

// Branches of which exactly one renders. A missing `{{else}}` is an empty branch.
function exclusiveControls(branches: Array<FoundControls>): FoundControls {
  let result: FoundControls = new Map();
  for (let name of new Set(branches.flatMap((branch) => [...branch.keys()]))) {
    result.set(
      name,
      mergeControls(
        branches.map((branch) => branch.get(name)),
        either,
      ),
    );
  }
  return result;
}

// Content that renders any number of times, or at least once.
function repeatedControls(found: FoundControls, atLeastOnce = false): FoundControls {
  return new Map(
    [...found].map(([name, control]) => [
      name,
      {
        ...control,
        none: control.none || !atLeastOnce,
        many: control.many || control.one.size > 0,
      },
    ]),
  );
}

function formControlType({ one, many, radioValues, unknown }: FoundControl): string {
  if (unknown) return 'unknown';
  let group = radioValues?.size
    ? `globalThis.RadioNodeList & { value: ${[...radioValues, ''].map((value) => JSON.stringify(value)).join(' | ')} }`
    : 'globalThis.RadioNodeList';
  return [...one, ...(many ? [group] : [])].join(' | ');
}

// The members of `HTMLFormControlsCollection` and `HTMLCollection`.
export const FORM_COLLECTION_MEMBERS = ['item', 'length', 'namedItem'] as const;

// `form.elements` has no named property for an array index or for a name its
// prototype chain already defines.
function isNamedProperty(key: string): boolean {
  let arrayIndex = /^(0|[1-9][0-9]*)$/.test(key) && Number(key) < 2 ** 32 - 1;
  let member = FORM_COLLECTION_MEMBERS.some((name) => name === key);
  return !!key && !arrayIndex && !member && !(key in Object.prototype);
}

export type TemplateToTypescriptOptions = {
  typesModule: string;
  meta?: GlintEmitMetadata | undefined;
  globals?: Array<string> | undefined;
  backingValue?: string;
  lexicalThis?: boolean;
  preamble?: Array<string>;
  embeddingSyntax?: EmbeddingSyntax;
  useJsDoc?: boolean;
  specialForms?: Record<string, GlintSpecialForm>;
};

/**
 * NOTE: this is tech debt. Tho solving it will require more work than polyfilling old behavior of path.parts
 * @param node
 * @returns
 */
function getPathParts(node: AST.PathExpression): string[] {
  // The original code which used old @glimmer/syntax used node.parts,
  // which never included the @ of the path.
  let atLess = node.head.original.replace(/^@/, '');

  // The original path.parts array did not include "this" in the parts.
  if (atLess === 'this') return node.tail;

  return [atLess, ...node.tail];
}

/**
 * Given the text contents of a template, returns a  TypeScript representation
 * of that template's contents, as well as a mapping of offsets and ranges between
 * the original and transformed contents.
 */
export function templateToTypescript(
  originalTemplate: string,
  {
    typesModule,
    globals,
    meta,
    backingValue,
    lexicalThis = false,
    preamble = [],
    embeddingSyntax = { prefix: '', suffix: '' },
    specialForms = {},
    useJsDoc = false,
  }: TemplateToTypescriptOptions,
): RewriteResult {
  let { prefix, suffix } = embeddingSyntax;
  return mapTemplateContents(originalTemplate, { embeddingSyntax }, (ast, mapper) => {
    let { rangeForNode } = mapper;
    // Padded so that offsets in it line up with those from `rangeForNode`.
    let template = `${''.padEnd(prefix.length)}${mapper.templateText}${''.padEnd(suffix.length)}`;
    let scope = new ScopeStack([]);
    let inHtmlContext: 'svg' | 'math' | 'default' = 'default';

    emitTemplateBoilerplate(() => {
      for (let statement of ast?.body ?? []) {
        emitTopLevelStatement(statement);
      }
    });

    return;

    function emitTopLevelStatement(node: AST.TopLevelStatement): void {
      switch (node.type) {
        case 'Block':
          throw new Error(`Internal error: unexpected top-level ${node.type}`);
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-expect-error
        case 'PartialStatement':
          // eslint-disable-next-line @typescript-eslint/ban-ts-comment
          // @ts-expect-error
          throw new Error(`Internal error: unexpected top-level ${node.type}`);

        case 'TextNode':
          return emitTopLevelTextNode(node);

        case 'CommentStatement':
        case 'MustacheCommentStatement':
          return emitComment(node);

        case 'MustacheStatement':
          return emitTopLevelMustacheStatement(node);

        case 'BlockStatement':
          return emitBlockStatement(node);

        case 'ElementNode':
          return emitElementNode(node);

        default:
          unreachable(node);
      }
    }

    function emitTemplateBoilerplate(emitBody: () => void): void {
      if (meta?.prepend) {
        mapper.text(meta.prepend);
      }

      if (useJsDoc) {
        mapper.text(`(/** @type {typeof import(`);
        if (ast) {
          mapper.forNode(ast, () => {
            mapper.text(`"${typesModule}"`);
          });
        } else {
          mapper.text(`"${typesModule}"`);
        }
        mapper.text(`)} */ ({}))`);
      } else {
        mapper.text(`({} as typeof import(`);
        if (ast) {
          mapper.forNode(ast, () => {
            mapper.text(`"${typesModule}"`);
          });
        } else {
          mapper.text(`"${typesModule}"`);
        }
        mapper.text(`))`);
      }

      if (backingValue) {
        mapper.text(`.templateForBackingValue(${backingValue}, function(__glintRef__`);
      } else {
        // An expression template (RFC 931 implicit form) inside a class member
        // captures the lexical `this` of its position, the way an arrow
        // function does — a class field initializer sees the enclosing
        // instance. Emitting an arrow (and, when `lexicalThis` is set, raw
        // `this` for `{{this.*}}` paths — see `emitPathContents`) lets
        // TypeScript apply exactly those semantics. (#1182)
        mapper.text(`.templateExpression((__glintRef__`);
      }

      if (useJsDoc) {
        mapper.text(`, /** @type {typeof import("${typesModule}")} */ __glintDSL__)`);
      } else {
        mapper.text(`, __glintDSL__: typeof import("${typesModule}"))`);
      }

      mapper.text(backingValue ? ' {' : ' => {');

      mapper.newline();
      mapper.indent();

      for (let line of preamble) {
        mapper.text(line);
        mapper.newline();
      }

      if (ast) {
        mapper.forNode(ast, emitBody);
      }

      // Ensure the context and lib variables are always consumed to prevent
      // an unused variable warning
      mapper.text('__glintRef__; __glintDSL__;');
      mapper.newline();

      mapper.emitDirectivePlaceholders();

      mapper.dedent();
      mapper.text('})');

      if (meta?.append) {
        mapper.text(meta.append);
      }
    }

    function emitTopLevelTextNode(node: AST.TextNode): void {
      // We don't need to emit any code for text nodes, but we want to track
      // where they are so we know NOT to try and suggest global completions
      // in "text space" where it wouldn't make sense.
      mapper.nothing(node, new TextContent());
    }

    function emitComment(node: AST.MustacheCommentStatement | AST.CommentStatement): void {
      let text = node.value.trim();
      const directiveRegex = /^@glint-([a-z-]+)/i;
      let match = directiveRegex.exec(text);
      if (!match) {
        return mapper.nothing(node);
      }

      emitDirective(match, node);
    }

    function emitDirective(
      match: RegExpExecArray,
      node: AST.CommentStatement | AST.MustacheCommentStatement,
    ): void {
      let kind = match[1];
      let location = rangeForNode(node);
      if (kind === 'ignore' || kind === 'expect-error') {
        mapper.directive(kind, node, location, mapper.rangeForLine(node.loc.end.line + 1));
      } else if (kind === 'nocheck') {
        mapper.directive('ignore', node, location, { start: 0, end: template.length - 1 });
      } else if (kind === 'in-svg') {
        inHtmlContext = 'svg';
      } else if (kind === 'in-mathml') {
        inHtmlContext = 'math';
      } else if (kind === 'out-svg' || kind === 'out-mathml') {
        inHtmlContext = 'default';
      } else {
        // Push an error on the record
        mapper.error(`Unknown directive @glint-${kind}`, location);
      }
    }

    function emitTopLevelMustacheStatement(node: AST.MustacheStatement): void {
      emitMustacheStatement(node, 'top-level');
      mapper.text(';');
      mapper.newline();
    }

    // Captures the context in which a given invocation (i.e. a mustache or
    // sexpr) is being performed. Certain keywords like `yield` are only
    // valid in certain positions, and whether a param-less mustache implicitly
    // evaluates a helper or returns it also depends on the location it's in.
    type InvokePosition = 'top-level' | 'attr' | 'arg' | 'concat' | 'sexpr';

    function emitSpecialFormExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
      position: InvokePosition,
    ): void {
      // Operator special forms (`===`/`!==`/`&&`/`||`/`!`) emit the discarded
      // keyword reference (kept for hover/go-to-definition) attached to their
      // first operand rather than wrapping the whole expression — see
      // `emitConsumedOperand`. Wrapping the whole operator expression in the
      // `(__glintDSL__.noop(keyword), <expr>)` comma expression severs
      // TypeScript's control-flow narrowing of the operands inside `{{#if}}`
      // (e.g. `{{#if (and (isNumber x) (isNumber y))}}`), so they handle their
      // own consumption below. (#1169)
      let consumeAroundWholeExpression = formInfo.requiresConsumption && !isOperatorForm(formInfo);
      if (consumeAroundWholeExpression) {
        mapper.text('(__glintDSL__.noop(');
        emitExpression(node.path);
        mapper.text('), ');
      }

      switch (formInfo.form) {
        case 'yield':
          emitYieldExpression(formInfo, node, position);
          break;

        case 'if':
          emitIfExpression(formInfo, node);
          break;

        case 'if-not':
          emitIfNotExpression(formInfo, node);
          break;

        case 'object-literal':
          emitObjectExpression(formInfo, node);
          break;

        case 'array-literal':
          emitArrayExpression(formInfo, node);
          break;

        case 'bind-invokable':
          emitBindInvokableExpression(formInfo, node, position);
          break;

        case 'bind-positional':
          emitBindPositionalExpression(formInfo, node, position);
          break;

        case '===':
        case '!==':
          emitBinaryOperatorExpression(formInfo, node);
          break;

        case '&&':
        case '||':
          emitLogicalExpression(formInfo, node);
          break;

        case '!':
          emitUnaryOperatorExpression(formInfo, node);
          break;

        default:
          mapper.error(`${formInfo.name} is not valid in inline form`, rangeForNode(node));
          mapper.text('undefined');
      }

      if (consumeAroundWholeExpression) {
        mapper.text(')');
      }
    }

    // `===`/`!==`/`&&`/`||`/`!`: these emit the native operator (never a keyword
    // call), so TypeScript can narrow their operands as a condition.
    function isOperatorForm(formInfo: Pick<SpecialFormInfo, 'form'>): boolean {
      return (
        formInfo.form === '===' ||
        formInfo.form === '!==' ||
        formInfo.form === '&&' ||
        formInfo.form === '||' ||
        formInfo.form === '!'
      );
    }

    // `object-literal`/`array-literal`: these emit a native literal (never a
    // keyword call), so TypeScript treats the result as a fresh literal —
    // contextual typing, excess property checking, and overload resolution all
    // behave exactly as they would for a hand-written literal. (#1180)
    function isLiteralForm(formInfo: Pick<SpecialFormInfo, 'form'>): boolean {
      return formInfo.form === 'object-literal' || formInfo.form === 'array-literal';
    }

    // Emit a single operand as `(__glintDSL__.noop(keyword), <operand>)` when the
    // form requires consumption, so the discarded keyword reference (which
    // preserves hover/go-to-definition on e.g. `eq`/`neq`) rides along with the
    // operand instead of wrapping the whole operator expression. Because the
    // operator itself stays at the top level of the emitted condition,
    // TypeScript's control-flow analysis still narrows every operand. (#1169)
    function emitConsumedOperand(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
      emitOperand: () => void,
    ): void {
      if (formInfo.requiresConsumption) {
        mapper.text('(__glintDSL__.noop(');
        emitExpression(node.path);
        mapper.text('), ');
        emitOperand();
        mapper.text(')');
      } else {
        emitOperand();
      }
    }

    function emitBindInvokableExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
      position: InvokePosition,
    ): void {
      mapper.forNode(node, () => {
        assert(
          node.params.length >= 1,
          () => `{{${formInfo.name}}} requires at least one positional argument`,
        );

        assert(
          node.params.length === 1 || node.hash.pairs.length === 0,
          () =>
            `Due to TypeScript inference limitations, {{${formInfo.name}}} can only pre-bind ` +
            `either named or positional arguments in a single pass. You can instead break the ` +
            `binding into two parts, e.g. ` +
            `{{${formInfo.name} (${formInfo.name} ... posA posB) namedA=true namedB=true}}`,
        );

        if (position === 'top-level') {
          mapper.text('__glintDSL__.emitContent(');
        }

        // Emit the keyword call (with IIFE to isolate inference). This
        // validates arg types via Named/Return decomposition.
        function emitKeywordCall(): void {
          mapper.text('__glintDSL__.resolve(');
          emitExpression(node.path);
          mapper.text(')((() => __glintDSL__.resolveForBind(');
          emitExpression(node.params[0]);
          mapper.text('))(), ');
          emitArgs(node.params.slice(1), node.hash);
          mapper.text(')');
        }

        if (node.hash.pairs.length > 0) {
          // Two-stage comma expression (#1068): the keyword call validates
          // arg types (result discarded), while bindInvokable preserves
          // generic type parameters via Args/T holistic capture (result used).
          //
          // bindInvokable only reads the named args' keys,
          // so their values are emitted as a placeholder here.
          // A real value can collapse bindInvokable's inference.
          // During its first inference pass, TypeScript skips calls
          // to generic functions that return functions, such as `(fn f a)` and `(set this "el")`.
          // bindInvokable's type parameters are then lost (#1147).
          mapper.text('(');
          emitKeywordCall();
          mapper.text(', __glintDSL__.bindInvokable(__glintDSL__.resolveForBind(');
          emitExpression(node.params[0]);
          mapper.text('), ');
          emitBoundNamedArgs(node.hash);
          mapper.text('))');
        } else {
          emitKeywordCall();
        }

        if (position === 'top-level') {
          mapper.text(')');
        }
      });
    }

    function emitBindPositionalExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
      position: InvokePosition,
    ): void {
      // `wideVerification` (see #1168): some diagnostics on this emit anchor
      // on synthetic generated text — arity errors point at the emitted
      // callee — and would otherwise be silently dropped by Volar for want of
      // a covering verification mapping.
      const wideVerification = true;
      mapper.forNode(
        node,
        () => {
          if (position === 'top-level') {
            mapper.text('__glintDSL__.emitContent(');
          }

          // `fn` is a real call sitting directly in its slot,
          // so it gets the slot's contextual type.
          // Return-type inference from that context
          // lets a generic callback resolve its type parameters.
          // Take `fn this.update "name"`,
          // where `update` is `<K extends keyof M, V extends M[K]>(key: K, value: V) => void` (#1247).
          // A comma pair would leave the validating call without a contextual type.
          mapper.text('__glintDSL__.resolve(');
          emitExpression(node.path);
          mapper.text(')(');
          emitArgs(node.params, node.hash);
          mapper.text(')');

          if (position === 'top-level') {
            mapper.text(')');
          }
        },
        undefined,
        wideVerification,
      );
    }

    function emitObjectExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
    ): void {
      mapper.forNode(node, () => {
        assert(
          node.params.length === 0,
          () => `{{${formInfo.name}}} only accepts named parameters`,
        );

        if (!node.hash.pairs.length) {
          mapper.text('{}');
          return;
        }

        mapper.text('({');
        mapper.indent();
        mapper.newline();

        let start = template.indexOf('hash', rangeForNode(node).start) + 4;
        for (let pair of node.hash.pairs) {
          start = template.indexOf(pair.key, start);
          emitHashKey(pair.key, start);
          mapper.text(': ');
          emitExpression(pair.value);
          mapper.text(',');
          mapper.newline();
        }

        mapper.dedent();
        mapper.text('})');
      });
    }

    function emitArrayExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
    ): void {
      mapper.forNode(node, () => {
        assert(
          node.hash.pairs.length === 0,
          () => `{{${formInfo.name}}} only accepts positional parameters`,
        );

        mapper.text('[');

        for (let [index, param] of node.params.entries()) {
          emitExpression(param);

          if (index < node.params.length - 1) {
            mapper.text(', ');
          }
        }

        mapper.text(']');
      });
    }

    // Reports that a keyword such as `{{if}}` has the wrong number of params.
    // The params it has are still emitted, so completions work in them while
    // the rest are being typed, as in `{{if this.`.
    function emitWithWrongParams(
      node: AST.MustacheStatement | AST.SubExpression,
      message: string,
    ): void {
      mapper.error(message, rangeForNode(node));
      mapper.text('(__glintDSL__.noop([');
      for (let param of node.params) {
        emitExpression(param);
        mapper.text(', ');
      }
      mapper.text(']) as any)');
    }

    function emitIfExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
    ): void {
      mapper.forNode(node, () => {
        if (!(node.params.length >= 2)) {
          emitWithWrongParams(node, `{{${formInfo.name}}} requires at least two parameters`);
          return;
        }

        mapper.text('(');
        emitExpression(node.params[0]);
        mapper.text(') ? (');
        emitExpression(node.params[1]);
        mapper.text(') : (');

        if (node.params[2]) {
          emitExpression(node.params[2]);
        } else {
          mapper.text('undefined');
        }

        mapper.text(')');
      });
    }

    function emitIfNotExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
    ): void {
      mapper.forNode(node, () => {
        if (!(node.params.length >= 2)) {
          emitWithWrongParams(node, `{{${formInfo.name}}} requires at least two parameters`);
          return;
        }

        mapper.text('!(');
        emitExpression(node.params[0]);
        mapper.text(') ? (');
        emitExpression(node.params[1]);
        mapper.text(') : (');

        if (node.params[2]) {
          emitExpression(node.params[2]);
        } else {
          mapper.text('undefined');
        }

        mapper.text(')');
      });
    }

    // Operator emits opt into `wideVerification` (the literal `true` passed
    // to their `forNode` calls; see #1168): TypeScript anchors operator-level
    // diagnostics on the whole emitted expression — notably TS2367
    // ("comparison appears to be unintentional") for `===`/`!==` — and with
    // the keyword consumption attached to the first operand
    // (`((noop(eq), x) === y)`, #1169) that expression starts on synthetic
    // text. Without a covering verification mapping Volar silently dropped
    // such diagnostics, so impossible `(eq ...)` comparisons went unreported
    // and `@glint-expect-error` directives guarding them read as unused
    // (#1193). (A shared `const` is a TDZ trap here: these declarations sit
    // after the closure's early `return`, so only hoisted functions execute.)
    function emitBinaryOperatorExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
    ): void {
      mapper.forNode(
        node,
        () => {
          assert(
            node.hash.pairs.length === 0,
            () => `{{${formInfo.name}}} only accepts positional parameters`,
          );
          if (!(node.params.length === 2)) {
            emitWithWrongParams(node, `{{${formInfo.name}}} requires exactly two parameters`);
            return;
          }

          const [left, right] = node.params;

          mapper.text('(');
          emitConsumedOperand(formInfo, node, () => emitExpression(left));
          mapper.text(` ${formInfo.form} `);
          emitExpression(right);
          mapper.text(')');
        },
        undefined,
        /* wideVerification */ true,
      );
    }

    function emitLogicalExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
    ): void {
      mapper.forNode(
        node,
        () => {
          assert(
            node.hash.pairs.length === 0,
            () => `{{${formInfo.name}}} only accepts positional parameters`,
          );
          if (!(node.params.length >= 2)) {
            emitWithWrongParams(node, `{{${formInfo.name}}} requires at least two parameters`);
            return;
          }

          mapper.text('(');
          for (const [index, param] of node.params.entries()) {
            if (index === 0) {
              emitConsumedOperand(formInfo, node, () => emitExpression(param));
            } else {
              emitExpression(param);
            }

            if (index < node.params.length - 1) {
              mapper.text(` ${formInfo.form} `);
            }
          }
          mapper.text(')');
        },
        undefined,
        /* wideVerification */ true,
      );
    }

    function emitUnaryOperatorExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
    ): void {
      mapper.forNode(
        node,
        () => {
          assert(
            node.hash.pairs.length === 0,
            () => `{{${formInfo.name}}} only accepts positional parameters`,
          );
          if (!(node.params.length === 1)) {
            emitWithWrongParams(node, `{{${formInfo.name}}} requires exactly one parameter`);
            return;
          }

          const [param] = node.params;

          mapper.text(formInfo.form);
          emitConsumedOperand(formInfo, node, () => emitExpression(param));
        },
        undefined,
        /* wideVerification */ true,
      );
    }

    type SpecialFormInfo = {
      form: GlintSpecialForm;
      name: string;
      requiresConsumption: boolean;
    };

    function checkSpecialForm(node: AST.CallNode): SpecialFormInfo | null {
      if (
        node.path.type === 'PathExpression' &&
        node.path.head.type === 'VarHead' &&
        !node.path.tail.length
      ) {
        let name = node.path.head.name;
        if (typeof specialForms[name] === 'string' && !scope.hasBinding(name)) {
          let isGlobal = globals ? globals.includes(name) : true;
          let form = specialForms[name];

          // Operator special forms (`===`, `!==`, `&&`, `||`, `!`) and literal
          // forms (`object-literal`, `array-literal`) emit only the resulting
          // expression — never a reference to the keyword itself. For a
          // documented global keyword (e.g. `eq`/`neq`, `hash`) that would drop
          // hover docs and go-to-definition, so we still emit a discarded
          // reference to it. For operator forms, narrowing is preserved by
          // attaching that reference to the first operand rather than wrapping
          // the whole expression — see `emitConsumedOperand`
          // (`((noop(eq), a) === b)`). (#1169)
          return {
            name,
            form,
            requiresConsumption: !isGlobal || isOperatorForm({ form }) || isLiteralForm({ form }),
          };
        }
      }

      return null;
    }

    function emitExpression(node: AST.Expression): void {
      switch (node.type) {
        case 'PathExpression':
          return emitPath(node);

        case 'SubExpression':
          return emitSubExpression(node);

        case 'BooleanLiteral':
        case 'NullLiteral':
        case 'NumberLiteral':
        case 'StringLiteral':
        case 'UndefinedLiteral':
          return emitLiteral(node);

        default:
          unreachable(node);
      }
    }

    function emitElementNode(node: AST.ElementNode): void {
      if (isComponentTag(node.tag)) {
        emitComponent(node);
      } else {
        emitPlainElement(node);
      }
    }

    function emitQuotedTextNodeValue(node: AST.TextNode): void {
      mapper.text('"');
      mapper.identifier(
        JSON.stringify(node.chars).slice(1, -1),
        node.loc.getStart().offset! + prefix.length + 1,
        node.chars.length,
      );
      mapper.text('"');
    }

    function emitConcatStatement(node: AST.ConcatStatement): void {
      mapper.forNode(node, () => {
        mapper.text('`');
        for (let part of node.parts) {
          if (part.type === 'MustacheStatement') {
            mapper.text('$' + '{');
            emitMustacheStatement(part, 'concat');
            mapper.text('}');
          }
        }
        mapper.text('`');
      });
    }

    function emitIdentifierReference(name: string, hbsOffset: number): void {
      // A placeholder is emitted as a plain name, never as a global.
      let placeholder = mapper.isPlaceholder({ start: hbsOffset, end: hbsOffset + name.length });
      if (!placeholder && treatAsGlobal(name)) {
        // Emit dotted property access (e.g. `__glintDSL__.Globals.eq`) when
        // `name` is a valid JS identifier so the TS language service surfaces
        // JSDoc, go-to-definition, and completions for the underlying member
        // of `Globals`. For known hyphenated keywords, translate to an
        // identifier-safe alias declared on the `Globals` interface so JSDoc
        // still surfaces; fall back to bracket-string access otherwise.
        if (VALID_JS_IDENTIFIER.test(name)) {
          mapper.text('__glintDSL__.Globals.');
          mapper.identifier(name, hbsOffset, name.length);
        } else if (Object.prototype.hasOwnProperty.call(HYPHENATED_GLOBAL_ALIASES, name)) {
          // The mapper still receives the original `name.length` so source
          // positions continue to point at the HBS keyword token, and the
          // alias has the same character length as the source keyword so the
          // per-character source-to-TS mapping stays balanced.
          mapper.text('__glintDSL__.Globals.');
          mapper.identifier(HYPHENATED_GLOBAL_ALIASES[name], hbsOffset, name.length);
        } else {
          mapper.text('__glintDSL__.Globals["');
          mapper.identifier(JSON.stringify(name).slice(1, -1), hbsOffset, name.length);
          mapper.text('"]');
        }
      } else {
        mapper.identifier(makeJSSafe(name), hbsOffset, name.length);
      }
    }

    function treatAsGlobal(name: string): boolean {
      if (globals) {
        // If we have a known set of global identifiers, we should only treat
        // members of that set as global, unless the identifier is in scope,
        // and assume everything else is local. This is typically true in
        // environments that capture scope, like strict-mode Ember.
        return globals.includes(name) && !scope.hasBinding(name);
      } else {
        // Otherwise, we assume everything is global unless we can see it
        // in scope as a block variable. This is the case in resolver-based
        // environments like loose-mode Ember.
        return !scope.hasBinding(name);
      }
    }

    function tagNameToPathContents(node: AST.ElementNode): {
      start: number;
      kind: PathKind;
      path: Array<string>;
    } {
      let tagName = node.tag;
      let start = template.indexOf(tagName, rangeForNode(node).start);

      if (tagName.startsWith('@')) {
        return {
          start,
          kind: 'arg',
          path: tagName.slice(1).split('.'),
        };
      } else if (tagName.startsWith('this.')) {
        return {
          start,
          kind: 'this',
          path: tagName.slice('this.'.length).split('.'),
        };
      } else {
        return {
          start,
          kind: 'free',
          path: tagName.split('.'),
        };
      }
    }

    function emitComponent(node: AST.ElementNode): void {
      mapper.forNode(node, () => {
        let { start, path, kind } = tagNameToPathContents(node);

        for (let comment of node.comments) {
          emitComment(comment);
        }

        mapper.text('{');
        mapper.newline();
        mapper.indent();

        // Resolve the component and stash into the `__glintY__` variable for later invocation.
        mapper.text(`${elementBinding(node, 'component')}__glintDSL__.emitComponent(`);

        // Error boundary: "Expected 1 arguments, but got 0." e.g. when invoking `<ComponentThatHasArgs />`
        mapper.forNode(node.path, () => {
          mapper.text('__glintDSL__.resolve(');
          emitPathContents(path, start, kind);
          mapper.text(')');
        });

        // "Call" the component, optionally passing args if they are provided in the template.
        mapper.text('(');

        let dataAttrs = node.attributes.filter(({ name }) => name.startsWith('@'));
        if (dataAttrs.length) {
          // Error boundary: "Expected 0 arguments, but got 1." e.g. when invoking `<ComponentThatHasNoArgs @foo={{bar}} />`
          mapper.forNodeWithSpan(node, node.openTag, () => {
            mapper.text('{ ');

            for (let attr of dataAttrs) {
              // The arg opts into `wideVerification` (see #1168) for the same
              // reason as plain attributes in `emitPlainAttributes`: unsafe
              // arg names (e.g. dashed ones) are emitted as *quoted* object
              // keys, and TS anchors diagnostics such as TS2353 on the full
              // quoted key. The quotes are generated-only text, so without a
              // covering verification mapping Volar cannot translate the
              // diagnostic back to the template and silently drops it.
              mapper.forNode(
                attr,
                () => {
                  mapper.newline();

                  const attrStartOffset = attr.loc.getStart().offset!;
                  emitHashKey(attr.name.slice(1), attrStartOffset + prefix.length + 1);
                  mapper.text(': ');

                  switch (attr.value.type) {
                    case 'TextNode':
                      emitQuotedTextNodeValue(attr.value);
                      break;
                    case 'ConcatStatement':
                      emitConcatStatement(attr.value);
                      break;
                    case 'MustacheStatement':
                      emitMustacheStatement(attr.value, 'arg');
                      break;
                    default:
                      unreachable(attr.value);
                  }
                },
                undefined,
                /* wideVerification */ !isSafeKey(attr.name.slice(1)),
              );

              start = rangeForNode(attr.value).end;
              mapper.text(', ');
            }

            mapper.text('...__glintDSL__.NamedArgsMarker }');
          });
        }

        mapper.text('));');
        mapper.newline();

        emitAttributesAndModifiers(node, 'component');

        if (!node.selfClosing) {
          let blocks = determineBlockChildren(node);
          if (blocks.type === 'named') {
            for (const child of blocks.children) {
              if (child.type === 'CommentStatement' || child.type === 'MustacheCommentStatement') {
                emitComment(child);
                continue;
              }

              let childStart = rangeForNode(child).start;
              let nameStart = template.indexOf(child.tag, childStart) + ':'.length;
              let name = child.tag.slice(1);

              mapper.forNode(child, () =>
                emitBlockContents(name, nameStart, child.params, child.children),
              );
            }
          } else {
            emitBlockContents('default', undefined, node.params, blocks.children);
          }
        }

        mapper.dedent();
        mapper.text('}');
        mapper.newline();
      });
    }

    function isAllowedAmongNamedBlocks(node: AST.Node): boolean {
      return (
        (node.type === 'TextNode' && node.chars.trim() === '') ||
        node.type === 'CommentStatement' ||
        node.type === 'MustacheCommentStatement'
      );
    }

    function isNamedBlock(node: AST.Node): node is AST.ElementNode {
      return node.type === 'ElementNode' && node.tag.startsWith(':');
    }

    type NamedBlockChild = AST.ElementNode | AST.CommentStatement | AST.MustacheCommentStatement;
    type BlockChildren =
      | { type: 'named'; children: NamedBlockChild[] }
      | { type: 'default'; children: AST.TopLevelStatement[] };

    function determineBlockChildren(node: AST.ElementNode): BlockChildren {
      let named = 0;
      let other = 0;

      for (let child of node.children) {
        if (isAllowedAmongNamedBlocks(child)) {
          continue;
        }

        if (isNamedBlock(child)) {
          named += 1;
        } else {
          other += 1;
        }
      }

      if (named === 0) {
        return { type: 'default', children: node.children };
      } else if (other === 0) {
        return {
          type: 'named',
          children: node.children.filter(
            // Filter out ignorable content between named blocks, but keep
            // comments: they may carry `@glint-expect-error`/`@glint-ignore`
            // directives that apply to the named block that follows them.
            (child): child is NamedBlockChild =>
              child.type === 'ElementNode' ||
              child.type === 'CommentStatement' ||
              child.type === 'MustacheCommentStatement',
          ),
        };
      } else {
        // If we get here, meaningful content was mixed with named blocks,
        // so it's worth doing the additional work to produce errors for
        // those nodes
        for (let child of node.children) {
          if (!isNamedBlock(child)) {
            mapper.forNode(child, () =>
              assert(
                isAllowedAmongNamedBlocks(child),
                'Named blocks may not be mixed with other content',
              ),
            );
          }
        }

        return { type: 'named', children: [] };
      }
    }

    function emitPlainElement(node: AST.ElementNode): void {
      mapper.forNode(node, () => {
        let outerContext = inHtmlContext;
        if (node.tag === 'svg') {
          inHtmlContext = 'svg';
        }

        if (node.tag === 'math') {
          inHtmlContext = 'math';
        }

        for (let comment of node.comments) {
          emitComment(comment);
        }

        mapper.text('{');
        mapper.newline();
        mapper.indent();

        let binding = elementBinding(node, 'element');

        if (inHtmlContext === 'default') {
          // The tag name is mapped onto discarded `elementTypes` lookups
          // (rather than onto `emitElement`'s string argument) so that
          // hovering the tag name shows the element's type and
          // go-to-definition resolves to its `HTMLElementTagNameMap` /
          // `GlintCustomElementTagNameMap` entry. Each feature needs its own
          // reference form:
          //
          // - Hover requires an *identifier* whose length matches the source
          //   tag name (hyphens substituted with underscores, matching
          //   `elementTypes`' remapped keys — like `each-in` ->
          //   `Globals.each_in`): a quoted key's quickinfo textSpan includes
          //   the quotes, which Volar can't map back to the template, so the
          //   hover result gets dropped.
          // - Go-to-definition requires the *raw quoted key*: TypeScript
          //   retains no declaration links through the key-remapped mapped
          //   type, so definition comes up empty on the identifier form.
          if (IDENTIFIER_SAFE_TAG_NAME.test(node.tag)) {
            mapper.text('__glintDSL__.noop(__glintDSL__.elementTypes.');
            mapper.forNode(
              node.path,
              () => {
                mapper.text(node.tag.replace(/-/g, '_'));
              },
              TAG_NAME_HOVER_FEATURES,
            );
            mapper.text(');');
            mapper.newline();
          }
          mapper.text('__glintDSL__.noop(__glintDSL__.elementTypes["');
          mapper.forNode(
            node.path,
            () => {
              mapper.text(node.tag);
            },
            TAG_NAME_NAVIGATION_FEATURES,
          );
          mapper.text('"]);');
          mapper.newline();
          // JSDoc has no type arguments.
          let controls = node.tag === 'form' && !useJsDoc ? collectFormControls(node) : undefined;
          if (controls?.size) {
            mapper.text(`${binding}__glintDSL__.emitFormElement<{ `);
            for (let [name, control] of controls) {
              let key = JSON.stringify(name) + (control.none ? '?' : '');
              mapper.text(`${key}: ${formControlType(control)}; `);
            }
            mapper.text('}>("form");');
          } else {
            mapper.text(`${binding}__glintDSL__.emitElement("${node.tag}");`);
          }
        } else {
          // In SVG/MathML context the tag name stays mapped onto the emit
          // function's argument: its `keyof` constraint anchors "unknown
          // element" diagnostics there.
          if (inHtmlContext === 'svg') {
            mapper.text(`${binding}__glintDSL__.emitSVGElement("`);
          } else {
            mapper.text(`${binding}__glintDSL__.emitMathMlElement("`);
          }
          mapper.forNode(node.path, () => {
            mapper.text(node.tag);
          });
          mapper.text('");');
        }
        mapper.newline();

        emitAttributesAndModifiers(node, 'element');

        // The children of SVG's HTML integration points are parsed as HTML.
        let isIntegrationPoint =
          inHtmlContext === 'svg' && SVG_HTML_INTEGRATION_POINTS.has(node.tag);
        if (isIntegrationPoint) {
          inHtmlContext = 'default';
        }

        for (let child of node.children) {
          emitTopLevelStatement(child);
        }

        if (node.tag === 'svg' || node.tag === 'math' || isIntegrationPoint) {
          inHtmlContext = outerContext;
        }

        mapper.dedent();
        mapper.text('}');
        mapper.newline();
      });
    }

    // Finds the controls a form renders under a static `name` or `id`, or `null`
    // when a control or image named `elements` replaces `form.elements`.
    function collectFormControls(form: AST.ElementNode): FoundControls | null {
      let formId = attributeValue(form, 'id');
      let spreadId = form.attributes.some((attr) => attr.name === SPLATTRIBUTES);
      let replaced = false;

      // Whether a `form` attribute leaves the control in this form. It names the
      // first element with that id, which may be another copy of this form.
      let association = (node: AST.ElementNode): 'yes' | 'no' | 'maybe' => {
        let value = attributeValue(node, 'form');
        if (value === undefined) return 'yes';
        if (value === '') return 'no';
        return value === null || spreadId || formId === null || formId === value ? 'maybe' : 'no';
      };

      // `inner` holds the block params bound inside the form, which are not in
      // scope where the form is emitted.
      let visit = (statements: Array<AST.Statement>, inner: ReadonlySet<string>): FoundControls => {
        let found: FoundControls = new Map();
        let within = (params: Array<string>): Set<string> => new Set([...inner, ...params]);
        // The built-in a block or helper invokes, as the emitter resolves it.
        let keyword = (path: AST.Expression): string => {
          if (path.type !== 'PathExpression' || path.head.type !== 'VarHead' || path.tail.length) {
            return '';
          }
          let { name } = path.head;
          if (inner.has(name)) return '';
          let special = typeof specialForms[name] === 'string';
          return (special ? !scope.hasBinding(name) : treatAsGlobal(name)) ? name : '';
        };

        for (let statement of statements) {
          if (statement.type === 'BlockStatement') {
            let { program, inverse } = statement;
            let name = keyword(statement.path);
            // `{{#in-element}}` renders its contents outside the form.
            if (name === 'in-element') continue;

            let body = visit(program.body, within(program.blockParams));
            let otherwise = visit(inverse?.body ?? [], within(inverse?.blockParams ?? []));
            if (name === 'let') {
              addControls(found, body);
            } else if (specialForms[name] === 'if' || specialForms[name] === 'if-not') {
              addControls(found, exclusiveControls([body, otherwise]));
            } else if (name === 'each' || name === 'each-in') {
              // `{{else}}` renders when there is nothing to repeat.
              let repeated = repeatedControls(body, !!inverse);
              addControls(found, inverse ? exclusiveControls([repeated, otherwise]) : repeated);
            } else {
              // Any other block may yield any number of times.
              addControls(found, repeatedControls(body));
              addControls(found, repeatedControls(otherwise));
            }
          } else if (statement.type === 'ElementNode') {
            let component = isComponentTag(statement.tag) || inner.has(statement.tag);
            // Browsers lowercase tag names.
            let tag = component ? '' : statement.tag.toLowerCase();
            // Nested forms are invalid HTML.
            if (tag === 'form') continue;

            let listed = FORM_CONTROL_TAGS.some((listed) => listed === tag);
            let custom = tag.includes('-');
            // `...attributes` can replace a control's `name`, `type` and `form`.
            let spread = statement.attributes.some((attr) => attr.name === SPLATTRIBUTES);
            let types = tag !== 'input' ? [] : spread ? null : inputTypes(statement, keyword);
            let every = (type: string): boolean =>
              !!types?.length && types.every((t) => t === type);
            // A component's `type` and `form` may not reach the element it renders,
            // and an image always belongs to the form around it.
            let joins = component ? 'maybe' : listed || custom ? association(statement) : 'yes';
            let image = every('image');

            let named = [attributeValue(statement, 'name'), attributeValue(statement, 'id')];
            if (
              named.includes('elements') &&
              joins !== 'no' &&
              (component || custom || tag === 'img' || (listed && !image))
            ) {
              replaced = true;
            }

            if (joins === 'no' || image) {
              // The control belongs to another form, or is an image button, which is
              // not in `elements`.
            } else if (component || custom) {
              // A component or a form-associated custom element may render a control here.
              addControls(found, controlKeys(statement, null));
            } else if (listed) {
              addControls(
                found,
                controlKeys(statement, {
                  type: `globalThis.HTMLElementTagNameMap[${JSON.stringify(tag)}]`,
                  certain: joins === 'yes' && !spread && !!types && !types.includes('image'),
                  radioValue: every('radio') ? attributeValue(statement, 'value') : null,
                }),
              );
            }

            if (component) {
              // A component may render each of its blocks any number of times.
              let blocks = statement.children.filter(isNamedBlock);
              let rest = statement.children.filter((child) => !isNamedBlock(child));
              for (let block of blocks) {
                addControls(
                  found,
                  repeatedControls(visit(block.children, within(block.blockParams))),
                );
              }
              addControls(found, repeatedControls(visit(rest, within(statement.blockParams))));
            } else {
              addControls(found, visit(statement.children, inner));
            }
          }
        }
        return found;
      };

      let found = visit(form.children, new Set());
      return replaced ? null : found;
    }

    // The values an input's `type` can have, or `null` when the template does
    // not show them. `{{if}}` and `{{unless}}` with literal branches are read.
    function inputTypes(
      node: AST.ElementNode,
      keyword: (path: AST.Expression) => string,
    ): Array<string> | null {
      let attr = lastAttribute(node, 'type');
      if (!attr) return ['text'];
      if (attr.value.type === 'TextNode') return [attr.value.chars.toLowerCase()];
      if (attr.value.type !== 'MustacheStatement') return null;

      let { path, params } = attr.value;
      let form = specialForms[keyword(path)];
      let branches = params.slice(1);
      if ((form !== 'if' && form !== 'if-not') || params.length < 2 || params.length > 3) {
        return null;
      }
      if (!branches.every((param) => param.type === 'StringLiteral')) return null;
      return [
        ...branches.map((param) => param.value.toLowerCase()),
        ...(params.length < 3 ? [''] : []),
      ];
    }

    // `form.elements` finds a control by its `name` and by its `id`. A `null`
    // control is one of a type the template does not show.
    function controlKeys(
      node: AST.ElementNode,
      control: { type: string; certain: boolean; radioValue: string | null | undefined } | null,
    ): FoundControls {
      let keys = [attributeValue(node, 'name'), attributeValue(node, 'id')].filter(
        (key): key is string => typeof key === 'string' && isNamedProperty(key),
      );
      let found: FoundControl = control
        ? {
            none: !control.certain,
            one: new Set([control.type]),
            many: false,
            radioValues:
              typeof control.radioValue === 'string' ? new Set([control.radioValue]) : null,
            unknown: false,
          }
        : { ...NONE, radioValues: new Set(), unknown: true };
      return new Map(keys.map((key) => [key, found]));
    }

    // The static value of an attribute, `null` when it is dynamic, and
    // `undefined` when it is absent.
    function attributeValue(
      node: Pick<AST.ElementNode, 'attributes'>,
      name: string,
    ): string | null | undefined {
      let attr = lastAttribute(node, name);
      if (!attr) return undefined;
      return attr.value.type === 'TextNode' ? attr.value.chars : null;
    }

    // Of duplicate attributes, the last one applies.
    function lastAttribute(
      node: Pick<AST.ElementNode, 'attributes'>,
      name: string,
    ): AST.AttrNode | undefined {
      return [...node.attributes].reverse().find((attr) => attr.name.toLowerCase() === name);
    }

    function isComponentTag(tag: string): boolean {
      let firstCharacter = tag.charAt(0);
      return (
        firstCharacter.toUpperCase() === firstCharacter ||
        tag.includes('.') ||
        scope.hasBinding(tag)
      );
    }

    /**
     * The declaration of the `__glintY__` binding, or nothing when no
     * generated code reads it. An unread binding is a TS6133 error under
     * `noUnusedLocals` where TypeScript checks the generated code directly.
     */
    function elementBinding(node: AST.ElementNode, kind: 'component' | 'element'): string {
      let isRead =
        node.modifiers.length > 0 ||
        node.attributes.some((attr) => !attr.name.startsWith('@')) ||
        (kind === 'component' && !node.selfClosing);

      return isRead ? 'const __glintY__ = ' : '';
    }

    function emitAttributesAndModifiers(
      node: AST.ElementNode,
      kind: 'component' | 'element',
    ): void {
      emitSplattributes(node);
      emitPlainAttributes(node, kind);
      emitModifiers(node);
    }

    function emitPlainAttributes(node: AST.ElementNode, kind: 'component' | 'element'): void {
      let attributes = node.attributes.filter(
        (attr) => !attr.name.startsWith('@') && attr.name !== SPLATTRIBUTES,
      );

      // Only emit `applyAttributes` if there are attributes to apply.
      if (attributes.length === 0) return;

      const attrsSpan = node.openTag
        .withStart(node.path.loc.getEnd())
        .withEnd(node.openTag.getEnd().move(-1));
      mapper.forNodeWithSpan(node, attrsSpan, () => {
        // Each attribute is applied in its own call: TypeScript's
        // excess-property check only reports the FIRST unknown key in an
        // object literal, so bundling all attributes into one object would
        // surface an "unknown attribute" error only for the first offender.
        for (let attr of attributes) {
          // Components resolve attributes from their signature's `Element`
          // type; plain elements resolve them from the tag name they were
          // emitted with, which is what allows registered custom elements
          // to have their attributes checked.
          mapper.text(
            kind === 'component'
              ? '__glintDSL__.applyAttributes('
              : '__glintDSL__.applyTagAttributes(',
          );

          // We map the `__glintY__.element`/`__glintY__` arg to the attribute node, which has the
          // effect such that diagnostics due to passing attributes to invalid elements will show
          // up on the attribute, rather than on the whole element.
          mapper.forNode(
            attr,
            () => {
              mapper.text(kind === 'component' ? '__glintY__.element' : '__glintY__');
            },
            ATTR_TARGET_FEATURES,
          );

          mapper.text(', {');
          mapper.newline();
          mapper.indent();

          // Unsafe attribute names (e.g. dashed ones like `vector-effect`)
          // are emitted as *quoted* object keys, and TS anchors diagnostics
          // such as TS2353 ("Object literal may only specify known
          // properties") on the full quoted key. The quotes are
          // generated-only text, so without a covering verification mapping
          // Volar cannot translate the diagnostic back to the template and
          // silently drops it — hence `wideVerification` (see #1168) for
          // unsafe keys. Safe identifier keys are mapped 1:1 and their
          // diagnostics already survive, so they don't need the extra
          // covering mapping.
          mapper.forNode(
            attr,
            () => {
              const attrStartOffset = attr.loc.getStart().offset!;
              emitHashKey(attr.name, attrStartOffset + prefix.length);
              mapper.text(': ');

              if (attr.value.type === 'MustacheStatement') {
                emitMustacheStatement(attr.value, 'attr');
              } else if (attr.value.type === 'ConcatStatement') {
                emitConcatStatement(attr.value);
              } else {
                mapper.text(JSON.stringify(attr.value.chars));
              }

              mapper.text(',');
              mapper.newline();
            },
            undefined,
            /* wideVerification */ !isSafeKey(attr.name),
          );

          mapper.dedent();
          mapper.text('});');
          mapper.newline();
        }
      });
    }

    function emitSplattributes(node: AST.ElementNode): void {
      let splattributes = node.attributes.find((attr) => attr.name === SPLATTRIBUTES);
      if (!splattributes) return;

      assert(
        splattributes.value.type === 'TextNode' && splattributes.value.chars === '',
        '`...attributes` cannot accept a value',
      );

      mapper.forNode(splattributes, () => {
        mapper.text('__glintDSL__.applySplattributes(');
        // Map __glintRef__.element to the splattributes node so that element
        // constraint diagnostics (e.g. missing Element in the component signature)
        // surface on ...attributes in the template.
        mapper.forNode(splattributes, () => {
          mapper.text('__glintRef__.element');
        });
        mapper.text(', ');
        // Also map __glintY__.element: TS anchors the target-element
        // mismatch (e.g. `<div ...attributes>` where the signature declares
        // `Element: HTMLCanvasElement`) on this *second* argument, and
        // without a mapping the diagnostic is silently dropped.
        mapper.forNode(splattributes, () => {
          mapper.text('__glintY__.element');
        });
        mapper.text(');');
      });

      mapper.newline();
    }

    function emitModifiers(node: AST.ElementNode): void {
      for (let modifier of node.modifiers) {
        mapper.forNode(modifier, () => {
          mapper.text('__glintDSL__.applyModifier(');

          mapper.forNode(modifier, () => {
            mapper.text('__glintDSL__.resolve(');
            emitExpression(modifier.path);
            mapper.text(')');
          });

          mapper.text('(');
          // Map __glintY__.element to the modifier node so that element
          // constraint diagnostics (e.g. applying a HTMLCanvasElement modifier
          // to a <div>) surface on the modifier in the template.
          mapper.forNode(modifier, () => {
            mapper.text('__glintY__.element');
          });
          mapper.text(', ');
          emitArgs(modifier.params, modifier.hash);
          mapper.text('));');
          mapper.newline();
        });
      }
    }

    function emitMustacheStatement(node: AST.MustacheStatement, position: InvokePosition): void {
      let specialFormInfo = checkSpecialForm(node);
      if (specialFormInfo) {
        emitSpecialFormExpression(specialFormInfo, node, position);
        return;
      } else if (node.path.type !== 'PathExpression' && node.path.type !== 'SubExpression') {
        // This assertion is currently meaningless, as @glimmer/syntax silently drops
        // any named or positional parameters passed in a literal mustache
        assert(
          node.params.length === 0 && node.hash.pairs.length === 0,
          'Literals do not accept params',
        );

        emitLiteral(node.path);
        return;
      }

      mapper.forNode(node, () => {
        // If a mustache has parameters, we know it must be an invocation; if
        // not, it depends on where it appears. In arg position, it's always
        // passed directly as a value; otherwise it's invoked if it's a
        // component/helper, and returned as a value otherwise.
        let hasParams = Boolean(node.hash.pairs.length || node.params.length);
        if (!hasParams && position === 'arg' && !isGlobal(node.path)) {
          // A `{{#let}}`-bound curried component passed as an arg must not
          // contribute inference candidates to the consuming component's type
          // parameters: `bindInvokable` keeps the curried component's own
          // generic free, and TypeScript instantiates a free generic to its
          // constraint during inference, which then beats the correct
          // candidates supplied by sibling args (#1068). The cast keeps the
          // value invokable-shaped while making it inference-inert; in every
          // other position (notably `{{yield}}`) the reference stays fully
          // typed so generic-shaped targets like `WithBoundArgs<typeof C, K>`
          // keep working.
          //
          // Untyped scripts are left alone: the collapse requires a generic
          // class component, which is a TypeScript-only concern, and `as`
          // casts aren't valid syntax in the JS intermediate format.
          if (
            !useJsDoc &&
            node.path.type === 'PathExpression' &&
            node.path.head.type === 'VarHead' &&
            node.path.tail.length === 0 &&
            scope.isCurriedInvokable(node.path.head.name)
          ) {
            mapper.text('(');
            emitExpression(node.path);
            mapper.text(` as import("${typesModule}").InferenceInertInvokable)`);
          } else {
            emitExpression(node.path);
          }
        } else if (position === 'top-level') {
          // e.g. top-level mustache `{{someValue}}`
          mapper.text('__glintDSL__.emitContent(');
          // Direct mustache invocations opt into wide verification so a missing
          // required argument is reported (#1168); see `emitResolve`.
          emitResolve(node, hasParams ? 'resolve' : 'resolveOrReturn', true);
          mapper.text(')');
        } else {
          emitResolve(node, hasParams ? 'resolve' : 'resolveOrReturn', true);
        }
      });
    }

    function isGlobal(path: AST.Expression): boolean {
      return Boolean(
        path.type === 'PathExpression' &&
        path.head.type === 'VarHead' &&
        globals?.includes(path.head.name) &&
        !scope.hasBinding(path.head.name),
      );
    }

    function emitYieldExpression(
      formInfo: SpecialFormInfo,
      node: AST.MustacheStatement | AST.SubExpression,
      position: InvokePosition,
    ): void {
      // `wideVerification` (see #1168): TS anchors "Expected N arguments,
      // but got M" for an under-supplied `{{yield}}` on the generated
      // `__glintDSL__.yieldToBlock(__glintRef__, "...")` callee, which is
      // generated-only text; without a covering verification mapping Volar
      // cannot translate the diagnostic back to the template and silently
      // drops it.
      mapper.forNode(
        node,
        () => {
          assert(
            position === 'top-level',
            () => `{{${formInfo.name}}} may only appear as a top-level statement`,
          );

          let to = 'default';
          let toPair = node.hash.pairs.find((pair) => pair.key === 'to');
          if (toPair) {
            assert(
              toPair.value.type === 'StringLiteral',
              () => `Named block {{${formInfo.name}}}s must have a literal block name`,
            );
            to = toPair.value.value;
          }

          if (to === 'inverse') {
            to = 'else';
          }

          mapper.text('__glintDSL__.yieldToBlock(__glintRef__, ');
          if (toPair) {
            // Map the emitted block-name string to the `to='...'` literal so
            // that a TS2345 for an undeclared block anchors on the name in
            // the template rather than on unmapped generated text.
            mapper.forNode(toPair.value, () => {
              mapper.text(JSON.stringify(to));
            });
          } else {
            // No explicit target; map the implicit "default" to the yield
            // statement itself.
            mapper.forNode(node, () => {
              mapper.text(JSON.stringify(to));
            });
          }
          mapper.text(')(');

          for (let [index, param] of node.params.entries()) {
            if (index) {
              mapper.text(', ');
            }

            emitExpression(param);
          }

          mapper.text(')');
        },
        undefined,
        /* wideVerification */ true,
      );
    }

    function emitSpecialFormStatement(formInfo: SpecialFormInfo, node: AST.BlockStatement): void {
      if (formInfo.requiresConsumption) {
        emitExpression(node.path);
        mapper.text(';');
        mapper.newline();
      }

      switch (formInfo.form) {
        case 'if':
          emitIfStatement(formInfo, node);
          break;

        case 'if-not':
          emitUnlessStatement(formInfo, node);
          break;

        case 'bind-invokable':
          mapper.error(
            `The {{${formInfo.name}}} helper can't be used directly in block form under Glint. ` +
              `Consider first binding the result to a variable, e.g. '{{#let (${formInfo.name} ...) as |...|}}' ` +
              `and then using the bound value.`,
            rangeForNode(node.path),
          );
          break;

        default:
          mapper.error(`${formInfo.name} is not valid in block form`, rangeForNode(node.path));
      }
    }

    function emitIfStatement(formInfo: SpecialFormInfo, node: AST.BlockStatement): void {
      if (!hasOneCondition(formInfo, node)) return;

      mapper.forNode(node, () => {
        mapper.text('if (');
        emitExpression(node.params[0]);
        mapper.text(') {');
        mapper.newline();
        mapper.indent();

        for (let statement of node.program.body) {
          emitTopLevelStatement(statement);
        }

        if (node.inverse) {
          mapper.dedent();
          mapper.text('} else {');
          mapper.indent();
          mapper.newline();

          for (let statement of node.inverse.body) {
            emitTopLevelStatement(statement);
          }
        }

        mapper.dedent();
        mapper.text('}');
        mapper.newline();
      });
    }

    /**
     * Reports an `{{#if}}` or `{{#unless}}` that does not have exactly one
     * condition, such as one whose condition is still being typed. The error
     * covers the keyword, and the block's contents are still emitted, each
     * branch in a plain `{ }` block, so they are checked and completions work
     * inside them.
     */
    function hasOneCondition(formInfo: SpecialFormInfo, node: AST.BlockStatement): boolean {
      if (node.params.length === 1) return true;

      mapper.error(`{{#${formInfo.name}}} requires exactly one condition`, rangeForNode(node.path));
      mapper.forNode(node, () => {
        for (let block of [node.program, node.inverse]) {
          if (!block) continue;
          mapper.text('{');
          mapper.newline();
          mapper.indent();
          for (let statement of block.body) {
            emitTopLevelStatement(statement);
          }
          mapper.dedent();
          mapper.text('}');
          mapper.newline();
        }
      });
      return false;
    }

    function emitUnlessStatement(formInfo: SpecialFormInfo, node: AST.BlockStatement): void {
      if (!hasOneCondition(formInfo, node)) return;

      mapper.forNode(node, () => {
        mapper.text('if (!(');
        emitExpression(node.params[0]);
        mapper.text(')) {');
        mapper.newline();
        mapper.indent();

        for (let statement of node.program.body) {
          emitTopLevelStatement(statement);
        }

        if (node.inverse) {
          mapper.dedent();
          mapper.text('} else {');
          mapper.indent();
          mapper.newline();

          for (let statement of node.inverse.body) {
            emitTopLevelStatement(statement);
          }
        }

        mapper.dedent();
        mapper.text('}');
        mapper.newline();
      });
    }

    function emitBlockStatement(node: AST.BlockStatement): void {
      let specialFormInfo = checkSpecialForm(node);
      if (specialFormInfo) {
        emitSpecialFormStatement(specialFormInfo, node);
        return;
      }

      mapper.forNode(node, () => {
        mapper.text('{');
        mapper.newline();
        mapper.indent();

        mapper.text('const __glintY__ = __glintDSL__.emitComponent(');
        // `wideVerification` (see #1168) for the same reason as direct
        // mustaches and sub-expressions: TS anchors missing-argument
        // diagnostics on the generated `__glintDSL__.resolve(...)` callee,
        // which needs a covering mapping to survive translation back to the
        // template.
        emitResolve(node, 'resolve', /* wideVerification */ true);
        mapper.text(');');
        mapper.newline();

        emitBlock('default', node.program, curriedLetBindings(node));

        if (node.inverse) {
          emitBlock('else', node.inverse);
        }

        // TODO: emit something corresponding to `{{/foo}}` like we do
        // for angle bracket components, so that symbol renames propagate?
        // A little hairier (ha) for mustaches, since they
        if (node.path.type === 'PathExpression') {
          let start = template.lastIndexOf(node.path.original, rangeForNode(node).end);
          emitPathContents(getPathParts(node.path), start, determinePathKind(node.path));
          mapper.text(';');
          mapper.newline();
        }

        mapper.dedent();
        mapper.text('}');
      });

      mapper.newline();
    }

    // For `{{#let}}`, identify block params bound to `(component ... named=args)`
    // (or `helper`/`modifier`) curried invokables. Their references need to be
    // cast to an inference-inert type when consumed in argument position — see
    // `emitMustacheStatement` and `InferenceInertInvokable` in the environment
    // DSL. (#1068)
    function curriedLetBindings(node: AST.BlockStatement): Set<string> | undefined {
      let path = node.path;
      if (
        path.type !== 'PathExpression' ||
        path.tail.length > 0 ||
        path.head.type !== 'VarHead' ||
        path.head.name !== 'let' ||
        scope.hasBinding('let')
      ) {
        return undefined;
      }

      let curried: Set<string> | undefined;
      for (let [index, param] of node.params.entries()) {
        let name = node.program.blockParams[index];
        if (
          name &&
          param.type === 'SubExpression' &&
          checkSpecialForm(param)?.form === 'bind-invokable' &&
          param.hash.pairs.length > 0
        ) {
          (curried ??= new Set()).add(name);
        }
      }
      return curried;
    }

    function emitBlock(name: string, node: AST.Block, curriedInvokables?: Set<string>): void {
      emitBlockContents(name, undefined, node.params, node.body, curriedInvokables);
    }

    function emitBlockContents(
      name: string,
      nameOffset: number | undefined,
      params: AST.VarHead[],
      children: AST.TopLevelStatement[],
      curriedInvokables?: Set<string>,
    ): void {
      let blockParams = params.map((param) => param.name);
      assert(
        blockParams.every((name) => !name.includes('-')),
        'Block params must be valid TypeScript identifiers',
      );

      scope.push(blockParams, curriedInvokables);

      mapper.text('{');
      mapper.newline();
      mapper.indent();

      mapper.text('const [');

      for (let [index, param] of params.entries()) {
        if (index) mapper.text(', ');

        let start = param.loc.getStart().offset! + prefix.length;
        mapper.identifier(makeJSSafe(param.name), start, param.name.length);
      }

      mapper.text('] = ');

      // When a block name isn't declared in the component's signature, TS
      // anchors its "Property 'foo' does not exist" diagnostic on the whole
      // `__glintY__.blockParams["foo"]` element access, whose start is
      // synthetic text with no covering mapping — so Volar would silently
      // drop it (#1132). Wrapping the access in a `wideVerification` mapping
      // (see #1168) anchored to the block name lets the diagnostic map back.
      const emitBlockParamsAccess = (): void => {
        mapper.text('__glintY__.blockParams');
        emitPropertyAccesss(name, { offset: nameOffset, synthetic: true });
      };

      if (nameOffset !== undefined) {
        mapper.forRange(
          { start: nameOffset, end: nameOffset + name.length },
          new Identifier(name),
          emitBlockParamsAccess,
          undefined,
          true,
        );
      } else {
        emitBlockParamsAccess();
      }

      mapper.text(';');
      mapper.newline();

      for (let statement of children) {
        emitTopLevelStatement(statement);
      }

      mapper.dedent();
      mapper.text('}');
      mapper.newline();
      scope.pop();
    }

    function emitSubExpression(node: AST.SubExpression): void {
      let specialFormInfo = checkSpecialForm(node);
      if (specialFormInfo) {
        emitSpecialFormExpression(specialFormInfo, node, 'sexpr');
        return;
      }

      mapper.forNode(node, () => {
        // `wideVerification` (see #1168) for the same reason as direct
        // mustaches: TS anchors missing-argument diagnostics on the
        // generated `__glintDSL__.resolve(...)` callee, which needs a
        // covering mapping to survive translation back to the template.
        emitResolve(node, 'resolve', /* wideVerification */ true);
      });
    }

    /** An AST node that represents an invocation of some template entity in curlies */
    type CurlyInvocationNode =
      | AST.MustacheStatement
      | AST.SubExpression
      | AST.BlockStatement
      | AST.ElementModifierStatement;

    function emitResolve(
      node: CurlyInvocationNode,
      resolveType: string,
      wideVerification = false,
    ): void {
      // We use forNode here to wrap the emitted resolve expression here so that when
      // we convert to Volar mappings, we can create a boundary around
      // e.g. "__glintDSL__.resolveOrReturn(expectsAtLeastOneArg)()", which is required because
      // this is where TS might generate a diagnostic error.
      mapper.forNode(node, () => {
        if (wideVerification) {
          // Wrap just the synthetic callee `__glintDSL__.resolve(<path>)` and
          // map its whole generated span back to the path. TS anchors an
          // "Expected N arguments, but got M" diagnostic (raised when a required
          // positional arg is missing) on this callee rather than on the args;
          // without a covering mapping Volar drops it and the missing-arg goes
          // unreported (#1168). Mapping to the tight `path` node (rather than the
          // whole invocation) keeps `@glint-expect-error` suppression scoped
          // correctly.
          mapper.forNode(
            node.path,
            () => {
              mapper.text('__glintDSL__.');
              mapper.text(resolveType);
              mapper.text('(');
              emitExpression(node.path);
              mapper.text(')');
            },
            undefined,
            true,
          );
          mapper.text('(');
        } else {
          mapper.text('__glintDSL__.');
          mapper.text(resolveType);
          mapper.text('(');
          emitExpression(node.path);
          mapper.text(')(');
        }
        emitArgs(node.params, node.hash);
        mapper.text(')');
      });
    }

    function emitArgs(positional: Array<AST.Expression>, named: AST.Hash): void {
      // Emit positional args
      for (let [index, param] of positional.entries()) {
        if (index) {
          mapper.text(', ');
        }

        emitExpression(param);
      }

      // Emit named args
      if (named.pairs.length) {
        if (positional.length) {
          mapper.text(', ');
        }

        // TS diagnostic error boundary
        mapper.forNode(named, () => {
          mapper.text('{ ');

          let { start } = rangeForNode(named);
          for (let [index, pair] of named.pairs.entries()) {
            start = template.indexOf(pair.key, start);
            emitHashKey(pair.key, start);
            mapper.text(': ');
            emitExpression(pair.value);

            if (index === named.pairs.length - 1) {
              mapper.text(' ');
            }

            start = rangeForNode(pair.value).end;
            mapper.text(', ');
          }

          mapper.text('...__glintDSL__.NamedArgsMarker }');
        });
      }
    }

    // Emits `{ key: __glintDSL__.boundArg, ... }` for the named args
    // of a `bindInvokable(...)` call. See `emitBindInvokableExpression`.
    function emitBoundNamedArgs(named: AST.Hash): void {
      mapper.forNode(named, () => {
        mapper.text('{ ');

        let { start } = rangeForNode(named);
        for (let pair of named.pairs) {
          start = template.indexOf(pair.key, start);
          emitHashKey(pair.key, start);
          mapper.text(': __glintDSL__.boundArg, ');
          start = rangeForNode(pair.value).end;
        }

        mapper.text('...__glintDSL__.NamedArgsMarker }');
      });
    }

    type PathKind = 'this' | 'arg' | 'free';

    function emitPath(node: AST.PathExpression): void {
      mapper.forNode(node, () => {
        let { start } = rangeForNode(node);
        emitPathContents(getPathParts(node), start, determinePathKind(node));
      });
    }

    function determinePathKind(node: AST.PathExpression): PathKind {
      switch (node.head.type) {
        case 'AtHead':
          return 'arg';
        case 'ThisHead':
          return 'this';
        case 'VarHead':
          return 'free';
      }
    }

    function emitPathContents(parts: string[], start: number, kind: PathKind): void {
      if (kind === 'this') {
        let thisStart = template.indexOf('this', start);
        // An expression template inside a class member (`lexicalThis`) sees
        // the *lexical* `this` of its position (its body is emitted as an
        // arrow function), so we reference it directly (#1182). Everywhere
        // else `this` comes from the template context: a class-member
        // template's context holds the backing class instance, and an
        // expression template elsewhere (module scope, a call argument) gets
        // its context from contextual typing — e.g. `typeTest` from
        // `@glint/type-test` assigns `Context['this']` through the expected
        // type of the expression, which raw lexical `this` (type `undefined`
        // at module scope) would sever (#1186).
        if (!lexicalThis) {
          mapper.text('__glintRef__.');
        }
        mapper.identifier('this', thisStart);
        start = template.indexOf('.', thisStart) + 1;
      } else if (kind === 'arg') {
        mapper.text('__glintRef__.args');
        start = template.indexOf('@', start) + 1;
      }

      let head = parts[0];
      if (!head) return;

      start = template.indexOf(head, start);

      // The first segment of a non-this, non-arg path must resolve
      // to some in-scope identifier.
      if (kind === 'free') {
        emitIdentifierReference(head, start);
      } else {
        emitPropertyAccesss(head, { offset: start, optional: false });
      }

      start += head.length;

      for (let i = 1; i < parts.length; i++) {
        let part = parts[i];
        start = template.indexOf(part, start);
        emitPropertyAccesss(part, { offset: start, optional: true });
        start += part.length;
      }
    }

    type PropertyAccessOptions = {
      offset?: number;
      optional?: boolean;
      synthetic?: boolean;
    };

    function emitPropertyAccesss(
      name: string,
      { offset, optional, synthetic }: PropertyAccessOptions = {},
    ): void {
      // Synthetic accesses should always use `[]` notation to avoid incidentally triggering
      // `noPropertyAccessFromIndexSignature`. Emitting `{{foo.bar}}` property accesses, however,
      // should use `.` notation for exactly the same reason.
      // A placeholder is a letter outside ASCII, and is still emitted after
      // a `.` so that completions for it are member completions.
      let placeholder =
        offset !== undefined && mapper.isPlaceholder({ start: offset, end: offset + name.length });
      if (!synthetic && (isSafeKey(name) || placeholder)) {
        mapper.text(optional ? '?.' : '.');
        if (offset) {
          mapper.identifier(name, offset);
        } else {
          mapper.text(name);
        }
      } else {
        mapper.text(optional ? '?.[' : '[');
        if (offset) {
          emitIdentifierString(name, offset);
        } else {
          mapper.text(JSON.stringify(name));
        }
        mapper.text(']');
      }
    }

    function emitHashKey(name: string, start: number): void {
      if (isSafeKey(name)) {
        mapper.identifier(name, start);
      } else {
        emitIdentifierString(name, start);
      }
    }

    function emitIdentifierString(name: string, start: number): void {
      mapper.text('"');
      mapper.identifier(JSON.stringify(name).slice(1, -1), start, name.length);
      mapper.text('"');
    }

    function emitLiteral(node: AST.Literal): void {
      mapper.forNode(node, () =>
        mapper.text(node.value === undefined ? 'undefined' : JSON.stringify(node.value)),
      );
    }

    function isSafeKey(key: string): boolean {
      return /^[a-z_$][a-z0-9_$]*$/i.test(key);
    }
  });
}

const JSKeywords = new Set([
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'eval',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

function isJSKeyword(token: string): boolean {
  return JSKeywords.has(token);
}

function makeJSSafe(identifier: string): string {
  if (isJSKeyword(identifier) || identifier.startsWith('__')) {
    return `__${identifier}`;
  }

  return identifier;
}
