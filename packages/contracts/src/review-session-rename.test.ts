import { expect, test } from 'vitest'
import {
  MAX_REVIEW_SESSION_TITLE_UNITS,
  RenameReviewSessionInput,
  RenameReviewSessionResult,
  ReviewSessionTitle,
  renameReviewSession,
} from './review-session-rename.ts'

const projectId = '00000000-0000-4000-8000-000000000001',
  sessionId = '00000000-0000-4000-8000-000000000002'
const valid = {
  projectId,
  sessionId,
  expectedTitle: null,
  expectedTitleRevision: 0,
  title: '\u041f\u0440\u043e\u0435\u043a\u0442 Review \u4e2d\u6587',
}
test('defines only a non-replaying write method with correlated strict request and result', () => {
  expect(renameReviewSession.name).toBe('agent.reviewSession.rename')
  expect(renameReviewSession.scope).toBe('write')
  expect(renameReviewSession.replay).toBe(false)
  expect(RenameReviewSessionInput.parse(valid)).toEqual(valid)
  expect(RenameReviewSessionInput.safeParse({ ...valid, requestId: sessionId }).success).toBe(false)
  expect(RenameReviewSessionInput.safeParse({ ...valid, expectedTitleRevision: -1 }).success).toBe(
    false,
  )
  expect(RenameReviewSessionInput.safeParse({ ...valid, expectedTitleRevision: 1.1 }).success).toBe(
    false,
  )
  expect(
    RenameReviewSessionResult.safeParse({ projectId, sessionId, title: valid.title, position: 1 })
      .success,
  ).toBe(true)
  expect(
    RenameReviewSessionResult.safeParse({ projectId, sessionId, title: valid.title, position: 0 })
      .success,
  ).toBe(false)
})
test('title is canonical one-line printable bounded Unicode and never silently trimmed', () => {
  expect(ReviewSessionTitle.safeParse('中文 Review 😀').success).toBe(true)
  expect(ReviewSessionTitle.safeParse('a'.repeat(MAX_REVIEW_SESSION_TITLE_UNITS)).success).toBe(
    true,
  )
  for (const title of [
    '',
    ' ',
    ' text',
    'text ',
    'text\nnext',
    'text\u2028next',
    'x\u202eY',
    '\uD800',
    'a'.repeat(MAX_REVIEW_SESSION_TITLE_UNITS + 1),
  ]) {
    expect(ReviewSessionTitle.safeParse(title).success).toBe(false)
  }
  // Legacy expected title is used for equality only, not written as the new value.
  expect(
    RenameReviewSessionInput.safeParse({ ...valid, expectedTitle: 'old\u202e title' }).success,
  ).toBe(true)
})
