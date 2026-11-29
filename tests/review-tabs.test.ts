import { expect, test } from "bun:test";

import { toLocalId } from "@/lib/local-id";
import { rememberReviewTab, reviewTabFromHref } from "@/lib/review-tabs";

const repository = toLocalId("/work/project");
const comparison = (head: string, base: string) =>
  `/local/${repository}/review?${new URLSearchParams({ head, base })}`;

test("keeps two different branch and base combinations in the same checkout", () => {
  const first = reviewTabFromHref(comparison("refs/heads/fix/first", "refs/heads/main"))!;
  const second = reviewTabFromHref(comparison("refs/heads/fix/first", "refs/remotes/origin/main"))!;
  expect(first.label).toBe("fix/first → main");
  expect(second.label).toBe("fix/first → origin/main");
  expect(rememberReviewTab([first], second)).toEqual([first, second]);
  expect(rememberReviewTab([first, second], first)).toEqual([first, second]);
});

test("does not open a tab for branch setup, an invalid comparison or an unrelated route", () => {
  expect(reviewTabFromHref(`/local/${repository}/review`)).toBeNull();
  expect(reviewTabFromHref(comparison("refs/heads/main", "refs/heads/main"))).toBeNull();
  expect(reviewTabFromHref("//example.org/pr/Org/project/20")).toBeNull();
  expect(reviewTabFromHref("/\n/example.org/pr/Org/project/20")).toBeNull();
  expect(reviewTabFromHref("/settings")).toBeNull();
});

test("uses one PR tab across list origins and remembers the most recent link", () => {
  const inbox = reviewTabFromHref("/pr/Org/project/20?from=inbox")!;
  const list = reviewTabFromHref("/pr/org/project/20?from=prs")!;
  expect(inbox.key).toBe(list.key);
  expect(rememberReviewTab([inbox], list)).toEqual([list]);
});
