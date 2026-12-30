import { describe, expect, it } from "vite-plus/test";
import {
  clearSubmittedReview,
  decodeReviewDrafts,
  EMPTY_REVIEW_DRAFT,
  mergeRestoredReviewDrafts,
  pullRequestReviewKey,
  reviewCommentsForSubmission,
  reviewDraftReplacement,
  type ReviewDraft,
} from "./pullRequestReviewDrafts.ts";
const comment = {
  id: "one",
  path: "renamed.ts",
  oldPath: "old.ts",
  position: { kind: "deleted" as const, oldLine: 9 },
  body: "Keep this",
  headSha: "abc",
  code: "old line",
};
const draft: ReviewDraft = {
  summary: "Review",
  comment: "Separate PR comment",
  comments: [comment],
};
describe("mobile review draft recovery", () => {
  it("omits empty legacy snapshots without losing valid reviewed commits", () => {
    const [empty, captured] = reviewCommentsForSubmission([
      { ...comment, headSha: "", baseSha: " " },
      { ...comment, baseSha: "base" },
    ]);
    expect(empty).not.toHaveProperty("headSha");
    expect(empty).not.toHaveProperty("baseSha");
    expect(empty).not.toHaveProperty("id");
    expect(captured).toMatchObject({ headSha: "abc", baseSha: "base", body: comment.body });
  });
  it("keeps unconfirmed comments and summary and persists an unknown outcome", () => {
    const second = { ...comment, id: "two", baseSha: "base" };
    const submitted = { ...draft, comments: [comment, second] };
    const partial = {
      status: "partial" as const,
      postedCommentIndexes: [0],
      summaryPosted: false,
      outcomeUnknown: true,
      message: "Comment outcome unknown",
    };
    const remaining = clearSubmittedReview(submitted, submitted, partial);
    expect(remaining.comments).toEqual([second]);
    expect(remaining.summary).toBe(draft.summary);
    expect(remaining.outcomeUnknown).toBe(true);
    expect(
      decodeReviewDrafts(JSON.stringify({ version: 1, drafts: { key: remaining } })).key,
    ).toEqual(remaining);
  });
  it("preserves replies edited or cleared during restoration without losing other drafts", () => {
    const saved = {
      review: draft,
      edited: { ...EMPTY_REVIEW_DRAFT, comment: "Older reply" },
      cleared: { ...EMPTY_REVIEW_DRAFT, comment: "Sent reply" },
    };
    const typed = {
      edited: { ...EMPTY_REVIEW_DRAFT, comment: "New reply" },
      cleared: EMPTY_REVIEW_DRAFT,
      new: { ...EMPTY_REVIEW_DRAFT, comment: "Another reply" },
    };

    expect(mergeRestoredReviewDrafts(saved, {})).toBe(saved);
    expect(mergeRestoredReviewDrafts(saved, typed)).toEqual({ review: draft, ...typed });
  });

  it("clears a submitted snapshot while retaining edits made during the request", () => {
    const current = {
      ...draft,
      summary: "New summary",
      comments: [
        { ...comment, body: "New feedback" },
        { ...comment, id: "two" },
      ],
    };
    expect(clearSubmittedReview(current, draft)).toEqual(current);
    expect(clearSubmittedReview(draft, draft)).toEqual({
      summary: "",
      comment: draft.comment,
      comments: [],
    });
  });

  it("keeps replacing an outdated draft until it is moved to the current head", () => {
    expect(reviewDraftReplacement(draft, null, "one")).toStrictEqual({});
    expect(reviewDraftReplacement(draft, "def", "one")).toStrictEqual({ draftId: "one" });
    expect(reviewDraftReplacement(draft, "abc", "one")).toStrictEqual({
      resetOnReload: { replacingDraftId: undefined },
    });
  });
});

it("keys an unsent reply by its discussion, apart from the review and other discussions", () => {
  const params = { environmentId: "mac", projectId: "app", repository: "acme/app", number: 7 };
  // Drafts already saved on a device use this key.
  expect(pullRequestReviewKey(params)).toBe('["mac","app","","acme/app",7]');
  expect(pullRequestReviewKey(params, "one")).not.toBe(pullRequestReviewKey(params));
  expect(pullRequestReviewKey(params, "one")).not.toBe(pullRequestReviewKey(params, "two"));
});

describe("decodeReviewDrafts", () => {
  it("starts empty only when the file is missing", () => {
    expect(decodeReviewDrafts(undefined)).toEqual({});
    const drafts = { key: draft };
    expect(decodeReviewDrafts(JSON.stringify({ version: 1, drafts }))).toEqual(drafts);
  });

  it.each([
    ["truncated JSON", '{"version":1,"drafts":'],
    ["a newer version", '{"version":2,"drafts":{}}'],
    ["a malformed draft", '{"version":1,"drafts":{"key":{"summary":1}}}'],
  ])("throws on %s so saved drafts are not overwritten", (_, raw) => {
    expect(() => decodeReviewDrafts(raw)).toThrow();
  });
});
