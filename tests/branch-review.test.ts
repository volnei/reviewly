import { describe, expect, test } from "bun:test";

import { anchorDraft, branchPullTitles, branchReviewKey, formatInlineDrafts, mapDraft, repositoryCandidates, savedBranchRevision, suggestedBranchRef, unfetchedOriginPulls } from "@/features/pr/branch-review";
import { decodePrefs } from "@/effect/services/Prefs";
import type { PullFile } from "@/effect/schema";
import type { Draft } from "@/features/pr/thread";
import { getReview, pullReviewKey, reconcileViewedFiles, reviewStore, transferBranchReview, updateReview } from "@/features/pr/review-state";

const old = { head: "first-head", base: "first-base" };
const current = { head: "next-head", base: "next-base" };
const draft: Draft = { path: "test.txt", key: "1", side: "R", line: 2, body: "Clarify this." };

const patch = (text: string, filename = draft.path, previous_filename: string | null = null): PullFile => ({
  filename, previous_filename, patch: text, status: "modified", sha: null, additions: 1, deletions: 1, changes: 2,
});

describe("branch review comment anchors", () => {
  const source = patch("@@ -1,3 +1,3 @@\n header\n-old\n+target  \n footer");
  const anchored = () => anchorDraft(draft, [source], old);

  test("records the exact text from the displayed diff", () => {
    expect(anchored().anchor?.lines).toEqual(["target  "]);
  });

  test("moves a draft to a uniquely matching line in the current PR diff", () => {
    const changed = patch("@@ -9,3 +10,3 @@\n header\n-old\n+target  \n footer");
    expect(mapDraft(anchored(), [changed], current)).toMatchObject({ line: 11, needsPlacement: false });
  });

  test("follows a rename without changing the comment body", () => {
    const renamed = patch(source.patch!, "new.txt", "test.txt");
    expect(mapDraft(anchored(), [renamed], current)).toMatchObject({
      path: "new.txt", line: 2, body: draft.body, needsPlacement: false,
    });
  });

  test("flags ambiguous matches even when the old line still has the same text", () => {
    const changed = patch("@@ -1,3 +1,4 @@\n header\n-old\n+target  \n+target  \n footer");
    expect(mapDraft(anchored(), [changed], current).needsPlacement).toBe(true);
    expect(mapDraft(anchored(), [changed], old).needsPlacement).toBe(false);
  });

  test("flags a removed hunk and ignores the end-of-file marker", () => {
    const changed = patch("@@ -1 +1 @@\n-old\n+something else\n\\ No newline at end of file\n");
    expect(mapDraft(anchored(), [changed], current).needsPlacement).toBe(true);
    expect(anchorDraft(draft, [changed], old).needsPlacement).toBe(true);
  });

  test("keeps a deleted multiline range on its original side when it moves", () => {
    const range = { ...draft, side: "L" as const, startLine: 2, line: 3 };
    const before = patch("@@ -1,4 +1,2 @@\n header\n-first\n-second\n footer");
    const after = patch("@@ -5,4 +2,2 @@\n header\n-first\n-second\n footer");
    expect(mapDraft(anchorDraft(range, [before], old), [after], current)).toMatchObject({
      startLine: 6, line: 7, side: "L", needsPlacement: false,
    });
  });

  test("requires manual selection after a failed transfer even if text reappears", () => {
    const stale = mapDraft(anchored(), [], current);
    expect(mapDraft(stale, [source], old).needsPlacement).toBe(true);
  });
});

test("agent context includes the latest local inline comments and their locations", () => {
  const text = formatInlineDrafts([
    { ...draft, body: "Current draft text" },
    { ...draft, key: "2", side: "L", startLine: 1, body: "Check this range", needsPlacement: true },
  ]);
  expect(text).toContain("test.txt:2 (new side)");
  expect(text).toContain("Current draft text");
  expect(text).toContain("test.txt:1–2 (old side, needs placement)");
  expect(text).toContain("Check this range");
});

test("a fork's push remote can match a PR into the selected upstream base", () => {
  const remotes = [
    { name: "origin", url: "git@github.com:parent/app.git", pushUrl: "git@github.com:reviewer/app.git" },
    { name: "upstream", url: "https://github.com/parent/app", pushUrl: "https://github.com/parent/app" },
    { name: "forge", url: "ssh://git@code.example.test/parent/app.git", pushUrl: "https://code.example.test/parent/app" },
  ];
  expect(repositoryCandidates(remotes, "refs/heads/fix/retry", "refs/remotes/upstream/main", "github.com")).toEqual([
    { headRepo: "reviewer/app", baseRepo: "parent/app" },
    { headRepo: "parent/app", baseRepo: "parent/app" },
  ]);
  expect(repositoryCandidates(remotes, "refs/remotes/forge/fix", "refs/remotes/upstream/main", "github.com")).toEqual([]);
});

test("GitHub handoff requires a valid side on the current patch", () => {
  const leftContext = { ...draft, side: "L" as const, line: 1 };
  const files = [patch("@@ -1,2 +1,2 @@\n header\n-old\n+new")];
  const local = anchorDraft(leftContext, files, old);
  expect(local.needsPlacement).toBe(false);
  expect(mapDraft(local, files, old, true).needsPlacement).toBe(true);
});

test("confirmed transfer preserves existing PR drafts and keeps an unplaced comment local", () => {
  const branch = branchReviewKey("/worktree", "refs/heads/feature", "refs/heads/main");
  const destination = { owner: "parent", repo: "app", number: 47, host: "github.com" };
  const pr = "parent/app#47";
  const files = [patch("@@ -1,3 +1,3 @@\n header\n-old\n+target\n footer")];
  const original = reviewStore.get();
  try {
    reviewStore.set({ prs: {}, lastEvent: null });
    updateReview(branch, (review) => ({
      ...review, viewed: [draft.path], body: "Branch summary", drafts: [
        anchorDraft(draft, files, old), { ...draft, key: "orphan", line: 999 },
      ],
    }));
    updateReview(pr, (review) => ({ ...review, body: "Existing summary", drafts: [{ ...draft, key: "existing" }] }));
    transferBranchReview(branch, destination, files, files, old);
    transferBranchReview(branch, destination, files, files, old);
    expect(getReview(branch)).toMatchObject({ drafts: [], body: "", linkedPull: destination });
    expect(getReview(pr)).toMatchObject({ body: "Existing summary\n\nBranch summary", viewed: [draft.path] });
    expect(getReview(pr).drafts.map(({ key, needsPlacement }) => ({ key, needsPlacement }))).toEqual([
      { key: "existing", needsPlacement: undefined },
      { key: draft.key, needsPlacement: false },
      { key: "orphan", needsPlacement: true },
    ]);
  } finally {
    reviewStore.set(original);
  }
});

test("a transferred comment remains on the confirmed GitHub host", () => {
  const branch = branchReviewKey("/private", "refs/heads/fix", "refs/heads/main");
  const files = [patch("@@ -1,2 +1,2 @@\n header\n-old\n+secret text")];
  const original = reviewStore.get();
  try {
    reviewStore.set({ prs: {}, lastEvent: null });
    updateReview(branch, (review) => ({ ...review, drafts: [anchorDraft(draft, files, old)] }));
    transferBranchReview(branch, { owner: "Team", repo: "Repo", number: 7, host: "git.internal.example" }, files, files, old);
    expect(pullReviewKey("github.com", "Team/Repo", 7)).toBe("Team/Repo#7");
    expect(getReview(pullReviewKey("github.com", "Team/Repo", 7)).drafts).toEqual([]);
    expect(getReview(pullReviewKey("other.internal.example", "team/repo", 7)).drafts).toEqual([]);
    expect(getReview(pullReviewKey("GIT.INTERNAL.EXAMPLE", "team/repo", 7)).drafts).toHaveLength(1);
  } finally {
    reviewStore.set(original);
  }
});

test("a common line in a different function requires manual placement", () => {
  const before = patch("@@ -44,3 +21,3 @@\n function canDelete() {\n-return false;\n+return true;\n }");
  const after = patch("@@ -11,3 +7,3 @@\n function canRead() {\n-return false;\n+return true;\n }");
  const comment = anchorDraft({ ...draft, line: 22 }, [before], old);
  expect(mapDraft(comment, [after], current).needsPlacement).toBe(true);
});

test("a legacy anchor without surrounding context requires manual placement after a revision change", () => {
  const files = [patch("@@ -1,3 +1,3 @@\n header\n-old\n+target\n footer")];
  const legacy = { ...draft, anchor: { ...old, lines: ["target"] } };
  expect(mapDraft(legacy, files, old).needsPlacement).toBe(false);
  expect(mapDraft(legacy, files, current).needsPlacement).toBe(true);
});


test("matches PR titles to branch names in the correct remote, including closed PRs", () => {
  const refs = ["refs/heads/fix/receipts", "refs/remotes/origin/fix/receipts", "refs/remotes/fork/fix/receipts", "refs/heads/main"];
  const remotes = [
    { name: "origin", url: "git@github.com:org/project.git", pushUrl: "git@github.com:org/project.git" },
    { name: "fork", url: "git@github.com:developer/project.git", pushUrl: "git@github.com:developer/project.git" },
  ];
  const pulls = [
    { title: "Restore after interruption", head: { ref: "fix/receipts", label: "ORG:fix/receipts", sha: "a" }, state: "closed" },
    { title: "Add receipts to the log", head: { ref: "fix/receipts", label: "developer:fix/receipts", sha: "b" }, state: "open" },
    { title: "Unrelated same-name fork branch", head: { ref: "fix/receipts", label: "third-party:fix/receipts", sha: "c" }, state: "open" },
  ];
  const titles = branchPullTitles(refs, remotes, "github.com", pulls);
  expect(titles.get(refs[0])).toEqual(["Restore after interruption", "Add receipts to the log"]);
  expect(titles.get(refs[1])).toEqual(["Restore after interruption"]);
  expect(titles.get(refs[2])).toEqual(["Add receipts to the log"]);
  expect(titles.has(refs[3])).toBe(false);
});

test("discovers an unfetched draft branch by its PR title only when its head is on origin", () => {
  const remotes = [
    { name: "origin", url: "git@github.com:org/project.git", pushUrl: "git@github.com:org/push-fork.git" },
  ];
  const pull = (ref: string, fullName: string | null, state = "open", title = ref) => ({
    state, title, draft: true,
    head: { ref, label: `org:${ref}`, sha: "a", repo: fullName ? { full_name: fullName } : null },
  });
  const refs = ["refs/heads/research/topic", "refs/remotes/origin/already-fetched"];
  const pulls = [
    pull("research/topic", "ORG/Project", "open", "Research governance"),
    pull("research/topic", "org/project", "open", "Research governance"),
    pull("research/topic", "org/project", "open", "Coordinate stock governance"),
    pull("research/topic", "org/same-owner-fork", "open", "Wrong repository"),
    pull("already-fetched", "org/project"),
    pull("closed", "org/project", "closed"),
    pull("same-owner-fork", "org/push-fork"),
    pull("deleted-fork", null),
    pull("HEAD", "org/project"),
  ];

  expect([...unfetchedOriginPulls(refs, remotes, "github.com", pulls)]).toEqual([
    ["refs/remotes/origin/research/topic", ["Research governance", "Coordinate stock governance"]],
  ]);
});

test("restores session by default and honors an explicit opt-out", () => {
  expect(decodePrefs({ landing: "home" }).restoreSession).toBe(true);
  expect(decodePrefs({ restoreSession: false }).restoreSession).toBe(false);
});

test("restores the exact saved branch revision using full commit IDs", () => {
  const base = "b".repeat(40);
  const head = "a".repeat(40);
  expect(savedBranchRevision(`${base}:${head}`)).toEqual({ base, head });
  expect(savedBranchRevision("refs/heads/main:refs/heads/topic")).toBeNull();
  expect(savedBranchRevision(head)).toBeNull();
});

test("prefills PR branches from the matching remote and leaves unavailable fork refs empty", () => {
  const data = {
    current: "refs/heads/topic",
    defaultBase: "refs/heads/main",
    refs: ["refs/heads/topic", "refs/heads/main", "refs/remotes/origin/topic", "refs/remotes/fork/topic"],
    remotes: [
      { name: "origin", url: "git@github.com:org/project.git", pushUrl: "git@github.com:org/project.git" },
      { name: "fork", url: "git@github.com:contributor/project.git", pushUrl: "git@github.com:contributor/project.git" },
    ],
  };
  expect(suggestedBranchRef(data, "github.com", "CONTRIBUTOR:topic")).toBe("refs/remotes/fork/topic");
  expect(suggestedBranchRef(data, "github.com", "org:main")).toBe("refs/heads/main");
  expect(suggestedBranchRef(data, "github.com", "topic")).toBe("refs/heads/topic");
  expect(suggestedBranchRef(data, "github.com", "someone-else:topic")).toBe("");
});

test("clears Viewed for a changed diff, including updated binary files, while keeping unchanged files", () => {
  const original = [
    patch("@@ -1 +1 @@\n-old\n+before", "changed.ts"),
    patch("@@ -1 +1 @@\n-old\n+keep", "unchanged.ts"),
    { ...patch("", "asset.bin"), patch: null, comparison_identity: "old-blob new-blob" },
    patch("@@ -1 +1 @@\n-old\n+gone", "gone.ts"),
  ];
  const saved = reconcileViewedFiles({
    ...getReview("test-viewed-files"),
    headSha: "first",
    viewed: original.map(({ filename }) => filename),
    fileFolds: { "changed.ts": { viewed: true, open: false }, "unchanged.ts": { viewed: true, open: false } },
  }, "first", original, "base");
  const updated = reconcileViewedFiles(saved, "next", [
    { ...original[0], patch: "@@ -1 +1 @@\n-old\n+latest" },
    original[1],
    { ...original[2], comparison_identity: "old-blob other-blob" },
  ], "base");
  expect(updated.viewed).toEqual(["unchanged.ts"]);
  expect(updated.fileFolds).toEqual({ "unchanged.ts": { viewed: true, open: false } });
  expect(updated.previousHead).toBe("first");
});

test("detects a base-only diff change and does not guess at opaque GitHub binary diffs", () => {
  const original = [
    { ...patch("@@ -1 +1 @@\n-before\n+same", "changed.ts"), sha: "same-blob" },
    { ...patch("", "asset.bin"), patch: null, sha: "same-asset-blob" },
  ];
  const saved = reconcileViewedFiles({
    ...getReview("test-viewed-base"),
    headSha: "head",
    viewed: ["changed.ts", "asset.bin"],
  }, "head", original, "base-one");
  const updated = reconcileViewedFiles(saved, "head", [
    { ...original[0], patch: "@@ -1 +1 @@\n-latest\n+same" },
    original[1],
  ], "base-two");
  expect(updated.viewed).toEqual([]);
});
