import { persistedStore, useStore } from "@/effect/store";
import { Schema } from "effect";

import type { PullFile } from "@/effect/schema";

import { commentVersion, mapDraft, type ComparisonRevision } from "./branch-review";

/**
 * What you have done on a pull request before sending anything: files read,
 * comments drafted, the summary half-written, the decision you leaned to.
 * Kept per PR on the machine, so leaving the page loses nothing, and keyed to
 * the head commit, so a push resets the read marks for files that changed.
 */
const ReviewEvent = Schema.Literals(["COMMENT", "REQUEST_CHANGES", "APPROVE"]);
const Draft = Schema.Struct({
  key: Schema.String,
  path: Schema.String,
  side: Schema.Literals(["L", "R"]),
  line: Schema.Number,
  startLine: Schema.optionalKey(Schema.Number),
  body: Schema.String,
  anchor: Schema.optionalKey(Schema.Struct({
    head: Schema.String,
    base: Schema.String,
    lines: Schema.Array(Schema.String),
    before: Schema.optionalKey(Schema.String),
    after: Schema.optionalKey(Schema.String),
  })),
  needsPlacement: Schema.optionalKey(Schema.Boolean),
});
const FileFold = Schema.Struct({ open: Schema.Boolean, viewed: Schema.Boolean });
export type FileFold = typeof FileFold.Type;

const ReviewView = Schema.Literals(["overview", "files", "guided", "discussion", "commits", "checks"]);
export type ReviewView = typeof ReviewView.Type;
const ReviewScroll = Schema.Struct({
  top: Schema.Number,
  file: Schema.optionalKey(Schema.String),
  offset: Schema.optionalKey(Schema.Number),
});
export type ReviewScroll = typeof ReviewScroll.Type;

const PrReview = Schema.Struct({
  activeView: Schema.optionalKey(ReviewView),
  scrollPositions: Schema.optionalKey(Schema.Record(Schema.String, ReviewScroll)),
  headSha: Schema.NullOr(Schema.String),
  /** The head you read last time, while it differs from headSha: "since you last looked". */
  previousHead: Schema.NullOr(Schema.String),
  seenAt: Schema.NullOr(Schema.String),
  /** The head you sent your last review against: the base of "what changed since". */
  reviewedSha: Schema.NullOr(Schema.String),
  viewed: Schema.Array(Schema.String),
  viewedFileVersions: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  viewedBaseSha: Schema.optionalKey(Schema.String),
  fileFolds: Schema.optionalKey(Schema.Record(Schema.String, FileFold)),
  drafts: Schema.Array(Draft),
  body: Schema.String,
  event: Schema.NullOr(ReviewEvent),
  /** Where the read was scrolled to when you left. */
  scrollTop: Schema.optionalKey(Schema.Number),
  updatedAt: Schema.Number,
  linkedPull: Schema.optionalKey(Schema.Struct({
    host: Schema.String,
    owner: Schema.String,
    repo: Schema.String,
    number: Schema.Number,
  })),

});
export type PrReview = typeof PrReview.Type;
const State = Schema.Struct({
  prs: Schema.Record(Schema.String, PrReview),
  /** The decision you sent last, anywhere — the dialog opens on it. */
  lastEvent: Schema.NullOr(ReviewEvent),
});
type State = typeof State.Type;

const EMPTY_REVIEW: PrReview = {
  headSha: null,
  previousHead: null,
  seenAt: null,
  reviewedSha: null,
  viewed: [],
  drafts: [],
  body: "",
  event: null,
  updatedAt: 0,
};

const decodeOne = Schema.decodeUnknownSync(PrReview);
const decodeEvent = Schema.decodeUnknownSync(Schema.NullOr(ReviewEvent));

function decode(raw: unknown): State {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as {
    prs?: Record<string, unknown>;
    lastEvent?: unknown;
  };
  const prs: Record<string, PrReview> = {};
  for (const [k, v] of Object.entries(r.prs ?? {})) {
    try {
      prs[k] = decodeOne({ reviewedSha: null, ...(v as object) });
    } catch {
      /* one broken entry, not the store */
    }
  }
  let lastEvent: State["lastEvent"] = null;
  try {
    lastEvent = decodeEvent(r.lastEvent ?? null);
  } catch {
    /* default */
  }
  return { prs, lastEvent };
}

export const reviewStore = persistedStore<State>(
  "reviewly.v2.review",
  { prs: {}, lastEvent: null },
  decode,
);

/** Entries older than this with nothing pending are dropped on write. */
const KEEP_MS = 90 * 24 * 3600_000;
function prune(prs: Record<string, PrReview>): Record<string, PrReview> {
  const cutoff = Date.now() - KEEP_MS;
  const out: Record<string, PrReview> = {};
  for (const [k, r] of Object.entries(prs)) {
    if (r.drafts.length || r.body || r.updatedAt > cutoff) out[k] = r;
  }
  return out;
}

/** Keep existing GitHub.com drafts while isolating repositories on other hosts. */
export function pullReviewKey(host: string, repo: string, number: number): string {
  const tenant = host.trim().toLowerCase();
  return tenant === "github.com"
    ? `${repo}#${number}`
    : JSON.stringify(["pull", tenant, repo.toLowerCase(), number]);
}

export const getReview = (prKey: string): PrReview => reviewStore.get().prs[prKey] ?? EMPTY_REVIEW;

/** Returning the same object leaves the store untouched. */
export function updateReview(prKey: string, f: (r: PrReview) => PrReview): void {
  const s = reviewStore.get();
  const prev = s.prs[prKey] ?? EMPTY_REVIEW;
  const next = f(prev);
  if (next === prev) return;
  reviewStore.set({ ...s, prs: prune({ ...s.prs, [prKey]: { ...next, updatedAt: Date.now() } }) });
}

export const useReview = (prKey: string): PrReview =>
  useStore(reviewStore, (s) => s.prs[prKey] ?? EMPTY_REVIEW);

export const useLastEvent = () => useStore(reviewStore, (s) => s.lastEvent);

const fileVersions = new WeakMap<PullFile, string>();

function fileVersion(file: PullFile): string {
  const cached = fileVersions.get(file);
  if (cached != null) return cached;
  const patch = file.patch;
  const version = JSON.stringify([
    file.comparison_identity, file.sha, file.status, file.previous_filename,
    file.additions, file.deletions, patch?.length, patch == null ? null : commentVersion(patch),
  ]);
  fileVersions.set(file, version);
  return version;
}

/** Keep a Viewed mark only when it still belongs to the comparison being shown. */
export function reconcileViewedFiles(
  review: PrReview,
  revision: string,
  files: ReadonlyArray<PullFile>,
  baseSha = review.viewedBaseSha,
): PrReview {
  const changedHead = review.headSha !== revision;
  const changedBase = review.viewedBaseSha != null && review.viewedBaseSha !== baseSha;
  const changedRevision = changedHead || changedBase;
  const byPath = new Map(files.map((file) => [file.filename, file]));
  const viewed: string[] = [];
  const versions = new Map<string, string>();
  const originalVersions = review.viewedFileVersions;
  for (const path of review.viewed) {
    const file = byPath.get(path);
    if (!file) continue;
    const currentVersion = fileVersion(file);
    const previous = originalVersions && Object.hasOwn(originalVersions, path) ? originalVersions[path] : undefined;
    const canIdentify = file.comparison_identity != null || file.patch != null ||
      (!changedBase && file.sha != null);
    if (previous == null ? changedRevision : previous !== currentVersion) continue;
    if (changedRevision && !canIdentify) continue;
    viewed.push(path);
    versions.set(path, currentVersion);
  }

  const oldVersionCount = Object.keys(originalVersions ?? {}).length;
  if (!changedRevision && review.viewedBaseSha === baseSha &&
      viewed.length === review.viewed.length && versions.size === oldVersionCount &&
      viewed.every((path) => versions.get(path) === originalVersions?.[path])) return review;

  const fileFolds = review.fileFolds && { ...review.fileFolds };
  if (fileFolds) {
    for (const path of review.viewed) {
      if (!versions.has(path) && fileFolds[path]?.viewed) delete fileFolds[path];
    }
  }
  return {
    ...review,
    headSha: revision,
    previousHead: changedHead ? review.headSha : review.previousHead,
    viewedBaseSha: baseSha,
    viewed,
    viewedFileVersions: Object.fromEntries(versions),
    fileFolds,
  };
}

export type LinkedPull = NonNullable<PrReview["linkedPull"]>;

/** Move drafts only once the user confirms the destination. Both reviews are written together. */
export function transferBranchReview(
  branchKey: string,
  pull: LinkedPull,
  branchFiles: ReadonlyArray<PullFile>,
  pullFiles: ReadonlyArray<PullFile>,
  remote: ComparisonRevision,
): void {
  const state = reviewStore.get();
  const source = state.prs[branchKey] ?? EMPTY_REVIEW;
  const key = pullReviewKey(pull.host, `${pull.owner}/${pull.repo}`, pull.number);
  const target = reconcileViewedFiles(state.prs[key] ?? EMPTY_REVIEW, remote.head, pullFiles, remote.base);
  const branchByName = new Map(branchFiles.map((file) => [file.filename, file]));
  const unchangedPaths = new Set(pullFiles.filter((file) => {
    const local = branchByName.get(file.filename);
    return local && local.patch != null && local.patch.replace(/\n$/, "") === file.patch?.replace(/\n$/, "");
  }).map((file) => file.filename));
  const carriedViewed = source.viewed.filter((path) => unchangedPaths.has(path));
  const continued = reconcileViewedFiles({
    ...target, viewed: [...new Set([...target.viewed, ...carriedViewed])],
  }, remote.head, pullFiles, remote.base);
  const now = Date.now();
  reviewStore.set({
    ...state,
    prs: prune({
      ...state.prs,
      [branchKey]: { ...source, linkedPull: pull, drafts: [], body: "", event: null, updatedAt: now },
      [key]: {
        ...continued,
        drafts: [...target.drafts, ...source.drafts.map((draft) => mapDraft(draft, pullFiles, remote, true))],
        body: [target.body, source.body].filter((body, index, bodies) => body && bodies.indexOf(body) === index).join("\n\n"),
        event: target.event ?? source.event,
        updatedAt: now,
      },
    }),
  });
}
