import type { LocalBranchReviewRefs, PullFile, PullSummary } from "@/effect/schema";
import { parsePatch } from "@/lib/diff";

import type { Draft } from "./thread";

export interface ComparisonRevision {
  readonly head: string;
  readonly base: string;
}

export interface DraftAnchor extends ComparisonRevision {
  readonly lines: ReadonlyArray<string>;
  readonly before?: string;
  readonly after?: string;
}

const linesOnSide = (file: PullFile, side: Draft["side"]) =>
  parsePatch(file.patch).map((hunk) =>
    hunk.lines.flatMap((line) => {
      const number = side === "R" ? line.newLine : line.oldLine;
      return number != null && number > 0 ? [{ number, text: line.text, kind: line.kind }] : [];
    }),
  );

type SideLine = ReturnType<typeof linesOnSide>[number][number];

function canAnchorRange(lines: ReadonlyArray<SideLine>, start: number, github: boolean, side: Draft["side"]) {
  return lines.every((line, offset) =>
    line.number === start + offset && (!github || side === "R" || line.kind === "del"),
  );
}

function contextAt(hunk: ReadonlyArray<SideLine>, index: number, count: number) {
  return {
    before: hunk[index - 1]?.text,
    after: hunk[index + count]?.text,
  };
}

export function anchorDraft(
  draft: Draft,
  files: ReadonlyArray<PullFile>,
  revision: ComparisonRevision,
  github = false,
): Draft {
  const file = files.find((f) => f.filename === draft.path);
  const start = draft.startLine ?? draft.line;
  const count = draft.line - start + 1;
  if (!file || count < 1) return { ...draft, anchor: undefined, needsPlacement: true };
  for (const hunk of linesOnSide(file, draft.side)) {
    const index = hunk.findIndex(({ number }) => number === start);
    if (index < 0) continue;
    const range = hunk.slice(index, index + count);
    if (range.length === count && canAnchorRange(range, start, github, draft.side)) {
      const anchor = { ...revision, lines: range.map(({ text }) => text), ...contextAt(hunk, index, count) };
      return { ...draft, anchor, needsPlacement: false };
    }
  }
  return { ...draft, anchor: undefined, needsPlacement: true };
}

/** On a changed diff, require one match for the full range and its available neighbors. */
export function mapDraft(
  draft: Draft,
  files: ReadonlyArray<PullFile>,
  revision: ComparisonRevision,
  github = false,
): Draft {
  const unplaced = { ...draft, needsPlacement: true };
  if (draft.needsPlacement || !draft.anchor) return unplaced;
  const { lines, head, base, before, after } = draft.anchor;
  if (lines.length === 0) return unplaced;
  const unchanged = head === revision.head && base === revision.base;
  if (!unchanged && (!before?.trim() && !after?.trim())) return unplaced;
  const target = files.filter((f) => f.filename === draft.path || f.previous_filename === draft.path);
  let match: Draft | null = null;
  for (const file of target) {
    for (const hunk of linesOnSide(file, draft.side)) {
      for (let index = 0; index <= hunk.length - lines.length; index++) {
        const start = hunk[index].number;
        if (unchanged && start !== (draft.startLine ?? draft.line)) continue;
        if (!lines.every((text, offset) => hunk[index + offset].text === text)) continue;
        const range = hunk.slice(index, index + lines.length);
        if (!canAnchorRange(range, start, github, draft.side)) continue;
        const context = contextAt(hunk, index, lines.length);
        if (!unchanged && ((before != null && before !== context.before) ||
          (after != null && after !== context.after))) continue;
        if (match) return unplaced;
        match = {
          ...draft,
          path: file.filename,
          startLine: draft.startLine == null ? undefined : start,
          line: start + lines.length - 1,
          anchor: { ...revision, lines, ...context },
          needsPlacement: false,
        };
      }
    }
  }
  return match ?? unplaced;
}

export const branchReviewKey = (path: string, head: string, base: string) =>
  JSON.stringify(["branch", path, head, base]);

/** Plain text for the configured agent and for copying to another review tool. */
export function formatInlineDrafts(drafts: ReadonlyArray<Draft>): string {
  return drafts.map((draft) => {
    const line = draft.startLine == null ? draft.line : `${draft.startLine}–${draft.line}`;
    const side = draft.side === "L" ? "old side" : "new side";
    const placement = draft.needsPlacement ? ", needs placement" : "";
    return `${draft.path}:${line} (${side}${placement})\n${draft.body}`;
  }).join("\n\n");
}

/** Local review keys store the displayed base and head so that a restart can reopen the same diff. */
export function savedBranchRevision(value: string | null): { head: string; base: string } | null {
  const match = /^([0-9a-f]{40}|[0-9a-f]{64}):([0-9a-f]{40}|[0-9a-f]{64})$/i.exec(value ?? "");
  return match ? { base: match[1], head: match[2] } : null;
}

export function branchName(ref: string): string {
  return ref.replace(/^refs\/heads\//, "").replace(/^refs\/remotes\/[^/]+\//, "");
}

export function githubRemoteSlug(url: string, host: string): string | null {
  const scp = /^git@([^:]+):(.+)$/.exec(url);
  let path: string;
  if (scp && scp[1].toLowerCase() === host.toLowerCase()) {
    path = scp[2];
  } else {
    try {
      const parsed = new URL(url);
      if (!["https:", "http:", "ssh:"].includes(parsed.protocol) || parsed.host.toLowerCase() !== host.toLowerCase()) {
        return null;
      }
      path = parsed.pathname;
    } catch {
      return null;
    }
  }
  const slug = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  return /^[\w.-]+\/[\w.-]+$/.test(slug) ? slug : null;
}

/** Match GitHub's owner:branch label to a ref in the checkout. */
export function suggestedBranchRef(data: LocalBranchReviewRefs, host: string, label: string): string {
  const separator = label.indexOf(":");
  const owner = separator < 0 ? null : label.slice(0, separator).toLowerCase();
  const name = label.slice(separator + 1);
  const refs = new Set(data.refs);
  const ownerOf = (url: string) => githubRemoteSlug(url, host)?.split("/")[0]?.toLowerCase();
  const local = `refs/heads/${name}`;
  if (!owner && refs.has(local)) return local;
  for (const remote of data.remotes) {
    const ref = `refs/remotes/${remote.name}/${name}`;
    if (refs.has(ref) && (!owner || ownerOf(remote.url) === owner)) return ref;
  }
  const origin = data.remotes.find((remote) => remote.name === "origin") ?? data.remotes[0];
  return refs.has(local) && origin && (ownerOf(origin.url) === owner || ownerOf(origin.pushUrl) === owner)
    ? local : "";
}

/** Open PR heads on the fetch remote can be selected before their first fetch. */
export function unfetchedOriginPulls(
  refs: ReadonlyArray<string>,
  remotes: LocalBranchReviewRefs["remotes"],
  host: string,
  pulls: ReadonlyArray<Pick<PullSummary, "head" | "state" | "title">>,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const origin = remotes.find(({ name }) => name === "origin");
  const slug = origin && githubRemoteSlug(origin.url, host)?.toLowerCase();
  const titles = new Map<string, Set<string>>();
  if (!slug) return new Map();

  const fetched = new Set(refs);
  for (const { head, state, title } of pulls) {
    if (state !== "open" || !head?.ref || head.ref === "HEAD" ||
        head.repo?.full_name.toLowerCase() !== slug) continue;

    const ref = `refs/remotes/origin/${head.ref}`;
    if (fetched.has(ref)) continue;
    const matches = titles.get(ref) ?? new Set<string>();
    matches.add(title);
    titles.set(ref, matches);
  }
  return new Map([...titles].sort(([a], [b]) => a.localeCompare(b)).map(([ref, matches]) => [ref, [...matches]]));
}

/** A tracked ref only inherits PR titles from its own GitHub remote. */
export function branchPullTitles(
  refs: ReadonlyArray<string>,
  remotes: LocalBranchReviewRefs["remotes"],
  host: string,
  pulls: ReadonlyArray<Pick<PullSummary, "head" | "title">>,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const ownerOf = (url: string) => githubRemoteSlug(url, host)?.split("/")[0]?.toLowerCase();
  const remoteOwners = new Map(remotes.map(({ name, url }) => [name, ownerOf(url)]));
  const localOwners = new Set(remotes.flatMap(({ url, pushUrl }) => [ownerOf(url), ownerOf(pushUrl)]));
  const byBranch = new Map<string, Array<{ owner: string; title: string }>>();
  for (const { head, title } of pulls) {
    const owner = head?.label?.split(":")[0]?.toLowerCase();
    if (!head || !owner) continue;
    const entry = { owner, title };
    const titles = byBranch.get(head.ref);
    if (titles) titles.push(entry);
    else byBranch.set(head.ref, [entry]);
  }

  const titles = new Map<string, ReadonlyArray<string>>();
  for (const ref of refs) {
    const remote = /^refs\/remotes\/([^/]+)\//.exec(ref)?.[1];
    const matches = byBranch.get(branchName(ref))?.filter(({ owner }) =>
      remote ? owner === remoteOwners.get(remote) : localOwners.has(owner),
    );
    if (matches?.length) titles.set(ref, [...new Set(matches.map(({ title }) => title))]);
  }
  return titles;
}

export function repositoryCandidates(
  remotes: ReadonlyArray<{ name: string; url: string; pushUrl: string }>,
  head: string,
  base: string,
  host: string,
): Array<{ headRepo: string; baseRepo: string }> {
  const forRef = (ref: string, push: boolean) => {
    const remote = /^refs\/remotes\/([^/]+)\//.exec(ref)?.[1];
    return [...new Set(remotes.flatMap((r) => {
      if (remote && r.name !== remote) return [];
      const slug = githubRemoteSlug(push && !remote ? r.pushUrl : r.url, host);
      return slug ? [slug] : [];
    }))];
  };
  return forRef(base, false).flatMap((baseRepo) =>
    forRef(head, true).map((headRepo) => ({ headRepo, baseRepo })),
  );
}

/** A compact revision for deciding when a saved guided review needs to be regenerated. */
export function commentVersion(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(36);
}
