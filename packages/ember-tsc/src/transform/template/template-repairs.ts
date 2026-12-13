import type { Repair } from 'glimmerust';
import type { Range } from './transformed-module.js';

export type RepairedTemplate = {
  /** The template with the text of each repair inserted. */
  text: string;
  /**
   * Converts an offset in `text` to an offset in the original template. Both
   * include `contentOffset`. An offset inside inserted text becomes the offset
   * where it was inserted, so no range reaches past the text the user wrote.
   */
  toOriginalOffset: (offset: number) => number;
  /**
   * Whether a range in `text` is inside a placeholder, which is a name that a
   * repair inserted where one was not typed yet, as after the dot of
   * `{{this.`. Both offsets include `contentOffset`.
   */
  isPlaceholder: (range: Range) => boolean;
  /** The error for the part of the template that each repair closes. */
  errors: Array<{ message: string; location: Range }>;
};

/**
 * Inserts the text of each repair into `template`. `repairs` must be sorted by
 * `offset`, as glimmerust's `findRepairs` returns them. `contentOffset` is
 * where the template starts in its file, which is the length of the embedding
 * prefix.
 */
export function repairTemplate(
  template: string,
  repairs: Array<Repair>,
  contentOffset: number,
): RepairedTemplate {
  let text = '';
  let last = 0;
  for (let repair of repairs) {
    text += template.slice(last, repair.offset) + repair.text;
    last = repair.offset;
  }
  text += template.slice(last);

  return {
    text,
    toOriginalOffset: (offset) => {
      let inserted = 0;
      for (let repair of repairs) {
        let start = contentOffset + repair.offset + inserted;
        if (offset < start) break;
        if (offset < start + repair.text.length) return contentOffset + repair.offset;
        inserted += repair.text.length;
      }
      return offset - inserted;
    },
    isPlaceholder: ({ start, end }) => {
      let inserted = 0;
      for (let repair of repairs) {
        let repairStart = contentOffset + repair.offset + inserted;
        let repairEnd = repairStart + repair.text.length;
        if (repair.placeholder && start < end && start >= repairStart && end <= repairEnd) {
          return true;
        }
        inserted += repair.text.length;
      }
      return false;
    },
    // Two repairs can close the same part, such as the `<!--` and `-->` that
    // go around an end tag with no element to close. They have the same
    // error, which is reported once.
    errors: repairs
      .filter(
        (repair, index) =>
          !repairs
            .slice(0, index)
            .some(
              (earlier) =>
                earlier.start === repair.start &&
                earlier.end === repair.end &&
                earlier.message === repair.message,
            ),
      )
      .map(({ start, end, message }) => ({
        message,
        location: { start: contentOffset + start, end: contentOffset + end },
      })),
  };
}
