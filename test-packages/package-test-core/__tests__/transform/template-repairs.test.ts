import { repairTemplate } from '@glint/ember-tsc/transform/template/template-repairs';
import { describe, expect, test } from 'vitest';

// A repair as glimmerust's `findRepairs` returns it. Only `offset` and `text`
// decide the repaired text and its offsets.
function repair(
  offset: number,
  text: string,
  placeholder = false,
): Parameters<typeof repairTemplate>[1][number] {
  return { offset, text, start: 0, end: offset, message: `closes with ${text}`, placeholder };
}

describe('Transform: repairTemplate', () => {
  test('inserts the text of each repair', () => {
    let cases: Array<[string, Array<[number, string]>, string]> = [
      ['<p>hi</p>', [], '<p>hi</p>'],
      ['<Demo @na', [[9, '/>']], '<Demo @na/>'],
      ['<Demo @na\n<p>x</p>', [[9, '/>']], '<Demo @na/>\n<p>x</p>'],
      ['{{foo', [[0, '']], '{{foo'],
      // Several at one offset are inserted in the order they are given.
      [
        '<Demo @a={{foo',
        [
          [14, '}}'],
          [14, '/>'],
        ],
        '<Demo @a={{foo}}/>',
      ],
      // At the start, and at two places.
      [
        'ab',
        [
          [0, 'X'],
          [1, 'Y'],
        ],
        'XaYb',
      ],
    ];
    for (let [template, repairs, expected] of cases) {
      let repaired = repairTemplate(
        template,
        repairs.map(([offset, text]) => repair(offset, text)),
        0,
      );
      expect(repaired.text, template).toBe(expected);
    }
  });

  describe('toOriginalOffset', () => {
    // `<Demo @na` becomes `<Demo @na/>\n<p>x</p>`.
    let repaired = repairTemplate('<Demo @na\n<p>x</p>', [repair(9, '/>')], 0);

    test('leaves an offset before the inserted text as it is', () => {
      expect(repaired.toOriginalOffset(0)).toBe(0);
      expect(repaired.toOriginalOffset(8)).toBe(8);
    });

    test('moves an offset inside the inserted text to where it was inserted', () => {
      expect(repaired.toOriginalOffset(9)).toBe(9);
      expect(repaired.toOriginalOffset(10)).toBe(9);
    });

    test('moves an offset after the inserted text back by its length', () => {
      // The new line after `/>` is at 11 in the repaired text and 9 in the
      // original.
      expect(repaired.toOriginalOffset(11)).toBe(9);
      expect(repaired.toOriginalOffset(12)).toBe(10);
      expect(repaired.toOriginalOffset(repaired.text.length)).toBe('<Demo @na\n<p>x</p>'.length);
    });

    test('accounts for every repair before the offset', () => {
      // `ab` becomes `XaYYb`.
      let two = repairTemplate('ab', [repair(0, 'X'), repair(1, 'YY')], 0);
      expect([0, 1, 2, 3, 4, 5].map(two.toOriginalOffset)).toEqual([0, 0, 1, 1, 1, 2]);
    });

    test('accounts for several repairs at one offset', () => {
      // `ab` becomes `aXYb`.
      let same = repairTemplate('ab', [repair(1, 'X'), repair(1, 'Y')], 0);
      expect([0, 1, 2, 3, 4].map(same.toOriginalOffset)).toEqual([0, 1, 1, 1, 2]);
    });

    test('counts in UTF-16 code units, as the repairs do', () => {
      // `💩<p` becomes `💩<p/>`. The emoji is two code units.
      let emoji = repairTemplate('💩<p', [repair(4, '/>')], 0);
      expect(emoji.text).toBe('💩<p/>');
      expect([2, 4, 5, 6].map(emoji.toOriginalOffset)).toEqual([2, 4, 4, 4]);
    });

    test('offsets include where the template starts in its file', () => {
      // The template starts after a 10 character `<template>`.
      let embedded = repairTemplate('<Demo @na\n<p>x</p>', [repair(9, '/>')], 10);
      expect(embedded.toOriginalOffset(10)).toBe(10);
      expect(embedded.toOriginalOffset(19)).toBe(19);
      expect(embedded.toOriginalOffset(20)).toBe(19);
      expect(embedded.toOriginalOffset(21)).toBe(19);
      expect(embedded.toOriginalOffset(22)).toBe(20);
    });

    test('a range that is only inserted text becomes empty', () => {
      let start = repaired.toOriginalOffset(9);
      let end = repaired.toOriginalOffset(11);
      expect(end - start).toBe(0);
    });
  });

  describe('isPlaceholder', () => {
    // `{{foo this.` becomes `{{foo this.ɵ}}`, and starts at offset 10 in its
    // file.
    let repaired = repairTemplate('{{foo this.', [repair(11, 'ɵ', true), repair(11, '}}')], 10);

    test('is true for the inserted name', () => {
      expect(repaired.text).toBe('{{foo this.ɵ}}');
      expect(repaired.isPlaceholder({ start: 21, end: 22 })).toBe(true);
    });

    test('is false for a range that reaches outside the inserted name', () => {
      expect(repaired.isPlaceholder({ start: 16, end: 22 })).toBe(false);
      expect(repaired.isPlaceholder({ start: 21, end: 23 })).toBe(false);
    });

    test('is false for inserted text that is not a placeholder', () => {
      expect(repaired.isPlaceholder({ start: 22, end: 24 })).toBe(false);
    });

    test('is false for an empty range', () => {
      expect(repaired.isPlaceholder({ start: 21, end: 21 })).toBe(false);
    });

    test('accounts for the text inserted before the placeholder', () => {
      // The `X` moves the placeholder on by one.
      let later = repairTemplate('a{{this.', [repair(0, 'X'), repair(8, 'ɵ', true)], 0);
      expect(later.text).toBe('Xa{{this.ɵ');
      expect(later.isPlaceholder({ start: 9, end: 10 })).toBe(true);
      expect(later.isPlaceholder({ start: 8, end: 9 })).toBe(false);
    });
  });

  test('gives an error for the part that each repair closes', () => {
    let repaired = repairTemplate(
      '<Demo @na',
      [
        {
          offset: 9,
          text: '/>',
          start: 0,
          end: 9,
          message: 'The `Demo` tag is not closed',
          placeholder: false,
        },
      ],
      10,
    );
    expect(repaired.errors).toEqual([
      { message: 'The `Demo` tag is not closed', location: { start: 10, end: 19 } },
    ]);
  });

  test('reports an error once when two repairs close the same part', () => {
    // `</Demo>` becomes `<!--</Demo>-->`.
    let message = 'The `Demo` end tag has no element to close';
    let repaired = repairTemplate(
      'a </Demo> b',
      [
        { offset: 2, text: '<!--', start: 2, end: 9, message, placeholder: false },
        { offset: 9, text: '-->', start: 2, end: 9, message, placeholder: false },
      ],
      0,
    );
    expect(repaired.text).toBe('a <!--</Demo>--> b');
    expect(repaired.errors).toEqual([{ message, location: { start: 2, end: 9 } }]);
  });
});
