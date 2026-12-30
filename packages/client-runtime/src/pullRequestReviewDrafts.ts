import {
  type PullRequestReviewCommentDraft,
  PullRequestReviewCommentDraft as CommentSchema,
  type PullRequestSubmitReviewResult,
} from "@t3tools/contracts/pullRequest";
import * as Schema from "effect/Schema";

export type PendingReviewComment = PullRequestReviewCommentDraft & {
  readonly id: string;
  readonly headSha: string;
  readonly code: string;
};
export type ReviewDraft = {
  readonly outcomeUnknown?: boolean;
  readonly summary: string;
  readonly comment: string;
  readonly comments: readonly PendingReviewComment[];
};
export const EMPTY_REVIEW_DRAFT: ReviewDraft = { summary: "", comment: "", comments: [] };

export function reviewDraftReplacement(draft: ReviewDraft, headSha: string | null, id?: string) {
  if (!id || headSha === null) return {};
  return draft.comments.some((comment) => comment.id === id && comment.headSha !== headSha)
    ? { draftId: id }
    : { resetOnReload: { replacingDraftId: undefined } };
}

/** With a discussion, the key of its unsent reply, which is that entry's `comment`. */
export function pullRequestReviewKey(
  params: {
    readonly environmentId: string;
    readonly projectId: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  },
  discussionId?: string,
) {
  return JSON.stringify([
    params.environmentId,
    params.projectId,
    params.host ?? "",
    params.repository,
    params.number,
    ...(discussionId === undefined ? [] : [discussionId]),
  ]);
}
const ReviewDraftDocument = Schema.Struct({
  version: Schema.Literal(1),
  drafts: Schema.Record(
    Schema.String,
    Schema.Struct({
      outcomeUnknown: Schema.optionalKey(Schema.Boolean),
      summary: Schema.String,
      comment: Schema.String,
      comments: Schema.Array(
        Schema.Struct({
          ...CommentSchema.fields,
          id: Schema.String,
          headSha: Schema.String,
          code: Schema.String,
        }),
      ),
    }),
  ),
});
const decodeDocument = Schema.decodeUnknownSync(Schema.fromJsonString(ReviewDraftDocument));

/** A missing file starts empty; one that does not decode throws, so callers never save over it. */
export function decodeReviewDrafts(raw: string | undefined): Readonly<Record<string, ReviewDraft>> {
  return raw === undefined ? {} : decodeDocument(raw).drafts;
}

export function reviewCommentsForSubmission(
  comments: ReadonlyArray<PendingReviewComment>,
): ReadonlyArray<PullRequestReviewCommentDraft> {
  return comments.map(({ id: _id, code: _code, headSha, baseSha, ...comment }) => ({
    ...comment,
    ...(headSha.trim() ? { headSha } : {}),
    ...(baseSha?.trim() ? { baseSha } : {}),
  }));
}

/** Drafts edited while the file was loading take precedence, even if cleared. */
export function mergeRestoredReviewDrafts(
  saved: Readonly<Record<string, ReviewDraft>>,
  typed: Readonly<Record<string, ReviewDraft>>,
): Readonly<Record<string, ReviewDraft>> {
  return Object.keys(typed).length ? { ...saved, ...typed } : saved;
}

export function clearSubmittedReview(
  current: ReviewDraft,
  submitted: ReviewDraft,
  result?: PullRequestSubmitReviewResult,
): ReviewDraft {
  const posted =
    result === undefined
      ? submitted.comments
      : result.postedCommentIndexes.flatMap((index) =>
          submitted.comments[index] ? [submitted.comments[index]] : [],
        );
  return {
    ...current,
    ...(result === undefined && current.outcomeUnknown === undefined
      ? {}
      : { outcomeUnknown: result?.outcomeUnknown === true }),
    summary:
      (result === undefined || result.summaryPosted) && current.summary === submitted.summary
        ? ""
        : current.summary,
    comments: current.comments.filter(
      (comment) =>
        !posted.some(
          (saved) =>
            saved.id === comment.id &&
            saved.body === comment.body &&
            saved.headSha === comment.headSha &&
            saved.baseSha === comment.baseSha &&
            saved.path === comment.path &&
            saved.oldPath === comment.oldPath &&
            saved.code === comment.code &&
            samePosition(saved.position, comment.position),
        ),
    ),
  };
}

function samePosition(
  left: PendingReviewComment["position"],
  right: PendingReviewComment["position"],
) {
  if (left.kind === "added" && right.kind === "added") return left.newLine === right.newLine;
  if (left.kind === "deleted" && right.kind === "deleted") return left.oldLine === right.oldLine;
  return (
    left.kind === "context" &&
    right.kind === "context" &&
    left.oldLine === right.oldLine &&
    left.newLine === right.newLine &&
    left.side === right.side
  );
}
