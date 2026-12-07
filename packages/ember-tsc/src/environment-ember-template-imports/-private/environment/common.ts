export type PreprocessData = {
  templateLocations: Array<TemplateLocation>;
  /**
   * The errors content-tag found in a file with a syntax error. content-tag
   * then finds the templates without parsing the file, so `templateLocations`
   * is still filled in. Not set when the file parsed.
   */
  contentTagErrors?: Array<ContentTagError>;
};

export type ContentTagError = {
  /**
   * - `syntax`: the code outside the templates does not parse.
   * - `missing-closing-tag`: a `<template>` has no closing tag. It was cut at a
   *   guess or not found at all, so its raw `<template>` may be left in the
   *   output for TypeScript to misread.
   * - `tag-content`: something in a template is not closed, such as a
   *   comment. The template was still found.
   */
  kind: 'syntax' | 'missing-closing-tag' | 'tag-content';
  message: string;
  /** Offsets in the original source. For a missing closing tag, the opening tag. */
  start: number;
  end: number;
};

export type TemplateLocation = {
  /** content-tag's classification: a class's own template, or a template expression. */
  type: 'expression' | 'class-member';
  startTagOffset: number;
  startTagLength: number;
  endTagOffset: number;
  endTagLength: number;
  transformedStart: number;
  transformedEnd: number;
};

export const GLOBAL_TAG = `___T`;
