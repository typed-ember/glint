import { GlintExtensionPreprocess } from '@glint/ember-tsc/config-types';
import { GLOBAL_TAG, PreprocessData, TemplateLocation } from './common.js';

// A `<template>` becomes a tagged-template expression `___T`...``. In a class
// body a bare expression is not a valid member, so there it is wrapped in a
// computed-property name `;[___T`...`]` (rewritten to a static block during
// transform). In every other position it is emitted bare: that keeps a
// user-authored array such as `[<template/>]` a single array literal, so it
// can never be confused with — and collapsed into — the wrapper.
const TAG_OPEN = `${GLOBAL_TAG}\``;
const TAG_CLOSE = '`';
// The leading `;` is an empty class element. It stops the `[` from being read
// as an element access on a preceding field whose initializer has no trailing
// semicolon (`isChecked = (v) => v === 1\n<template>...` would otherwise
// become `1[___T`...`]`, an expression template).
const CLASS_MEMBER_OPEN = ';[';
const CLASS_MEMBER_CLOSE = ']';

import { Preprocessor } from 'content-tag';
import { findEnd } from 'glimmerust';

// content-tag on its own ends a template at its first `</template>`, which is
// wrong when the template contains one, for example in `{{!-- </template> --}}`
// or a nested `<template id="row">` element. glimmerust reads the template the
// way Glimmer does to find the real end.
const p = new Preprocessor({
  tags: {
    template: {
      findEnd,
      transform(tag) {
        // Escape backslashes FIRST: template content is raw text, so a `\` in
        // it (e.g. `{{t 'you\'ve'}}`) is a literal character, but inside the
        // wrapped JS template literal it would start an escape sequence. The
        // transform reads the literal's *cooked* text back out (see
        // `transform/template/inlining/tagged-strings.ts`), which would
        // interpret that sequence: `\'` cooks to `'` (breaking the template
        // parse) and any multi-character escape shifts every downstream
        // source-map offset. Doubling each backslash makes cooking restore
        // the original text exactly.
        let content = tag.contents
          .replaceAll('\\', '\\\\')
          .replaceAll('${{', '\\${{')
          .replaceAll('`', '\\`');
        let literal = `${TAG_OPEN}${content}${TAG_CLOSE}`;
        return tag.type === 'class-member'
          ? `${CLASS_MEMBER_OPEN}${literal}${CLASS_MEMBER_CLOSE}`
          : literal;
      },
    },
  },
});

export const preprocess: GlintExtensionPreprocess<PreprocessData> = (source, path) => {
  // With `recover`, content-tag still finds the templates when the file has a
  // syntax error, which happens constantly while the user is typing. The
  // error is passed on in `contentTagErrors` instead of being thrown.
  let { code, tags = [], errors = [] } = p.process(source, { filename: path, recover: true });

  let templateLocations: Array<TemplateLocation> = tags.map((tag) => {
    let isClassMember = tag.type === 'class-member';
    let startTagOffset = tag.startRange.startUtf16Codepoint;
    let endTagOffset = tag.endRange.startUtf16Codepoint;
    return {
      type: tag.type,
      startTagOffset,
      endTagOffset,
      startTagLength: tag.startRange.endUtf16Codepoint - startTagOffset,
      endTagLength: tag.endRange.endUtf16Codepoint - endTagOffset,
      // `transformedStart`/`transformedEnd` bracket the tag literal itself
      // (`___T`...``), excluding any class-member `;[ ]`, so they line up
      // exactly with the tagged-template node's `getStart()`/`getEnd()`
      // during transform.
      transformedStart:
        tag.outputRange.startUtf16Codepoint + (isClassMember ? CLASS_MEMBER_OPEN.length : 0),
      transformedEnd:
        tag.outputRange.endUtf16Codepoint - (isClassMember ? CLASS_MEMBER_CLOSE.length : 0),
    };
  });

  return {
    contents: code,
    data: {
      templateLocations,
      contentTagErrors: errors.length
        ? errors.map((error) => ({
            kind: error.kind,
            message: error.message,
            start: error.range.startUtf16Codepoint,
            end: error.range.endUtf16Codepoint,
          }))
        : undefined,
    },
  };
};
