import { expect, test } from 'vitest'
import {
  diffReview,
  REVIEW_COMPARE_LINE_LIMIT,
  REVIEW_COMPARE_TEXT_LIMIT,
} from './compare-review.ts'

test('shows common lines and literal removals and additions', () => {
  expect(diffReview('head\n<b>Original</b>\ntail', 'head\n<script>Reply</script>\ntail')).toEqual([
    { kind: 'same', text: 'head' },
    { kind: 'removed', text: '<b>Original</b>' },
    { kind: 'added', text: '<script>Reply</script>' },
    { kind: 'same', text: 'tail' },
  ])
})

test('ignores CRLF differences but keeps whitespace and an ending blank line', () => {
  expect(diffReview('one\r\n\r\ntwo \r\n', 'one\n\ntwo \n')).toEqual([
    { kind: 'same', text: 'one' },
    { kind: 'same', text: '' },
    { kind: 'same', text: 'two ' },
    { kind: 'same', text: '' },
  ])
  expect(diffReview('line\n', 'line')).toEqual([
    { kind: 'same', text: 'line' },
    { kind: 'removed', text: '' },
  ])
})

test('bounds both text sizes and the complete line matrix instead of truncating', () => {
  const textLimit = 'x'.repeat(REVIEW_COMPARE_TEXT_LIMIT)
  const linesLimit = Array.from({ length: REVIEW_COMPARE_LINE_LIMIT }, () => 'x').join('\n')
  expect(diffReview(textLimit, textLimit)).toEqual([{ kind: 'same', text: textLimit }])
  expect(diffReview(linesLimit, linesLimit)).toHaveLength(REVIEW_COMPARE_LINE_LIMIT)
  expect(diffReview(textLimit + 'x', '')).toBeNull()
  expect(diffReview('', textLimit + 'x')).toBeNull()
  expect(diffReview(linesLimit + '\n', '')).toBeNull()
  expect(diffReview('', linesLimit + '\n')).toBeNull()
})

test('handles an empty side without inventing a blank line', () => {
  expect(diffReview('', 'reply')).toEqual([{ kind: 'added', text: 'reply' }])
  expect(diffReview('original', '')).toEqual([{ kind: 'removed', text: 'original' }])
  expect(diffReview('', '')).toEqual([])
})
