import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { Effect } from "effect";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { useEffectQuery } from "@/effect/runtime";
import type { PullDetail } from "@/effect/schema";
import { useAuth } from "@/effect/services/Auth";
import { Git } from "@/effect/services/Git";
import { splitRepo, type PrRef } from "@/effect/services/GitHub";
import { SearchableBranchPicker } from "@/features/local/searchable-branch-picker";
import { branchName, branchReviewKey, githubRemoteSlug } from "@/features/pr/branch-review";
import { fromLocalId } from "@/lib/local-id";

import { ReviewWorkspace } from "./pr";

export function BranchReviewScreen() {
  const { id } = useParams({ from: "/local/$id/review" });
  const search = useSearch({ from: "/local/$id/review" });
  const path = fromLocalId(id);
  const navigate = useNavigate();
  const auth = useAuth();
  const refs = useEffectQuery(
    ["branch-review-refs", path],
    Effect.flatMap(Git, (g) => g.branchReviewRefs(path)),
  );
  const valid = (ref: string) => refs.data?.refs.includes(ref) ?? false;
  const [head, setHead] = useState("");
  const [base, setBase] = useState("");
  useEffect(() => {
    if (!refs.data) return;
    const data = refs.data;
    setHead(data.refs.includes(search.head ?? "") ? search.head ?? "" : data.current || data.refs[0] || "");
    setBase(data.refs.includes(search.base ?? "") ? search.base ?? "" :
      data.defaultBase && data.defaultBase !== data.current ? data.defaultBase :
      data.refs.find((ref) => ref !== data.current) ?? "");
  }, [refs.data, search.head, search.base]);
  const selectedHead = search.head ?? "";
  const selectedBase = search.base ?? "";
  const comparing = valid(selectedHead) && valid(selectedBase) && selectedHead !== selectedBase;
  const compare = useEffectQuery(
    ["branch-review", path, selectedHead, selectedBase],
    Effect.flatMap(Git, (g) => g.branchReview(path, selectedHead, selectedBase)),
    { enabled: comparing, retry: false },
  );
  const back = useCallback(() => navigate({ to: "/local/$id", params: { id }, search: {} }), [id, navigate]);
  const repo = useMemo(() => {
    const remotes = refs.data?.remotes ?? [];
    const name = /^refs\/remotes\/([^/]+)\//.exec(selectedBase)?.[1] ?? "origin";
    const url = remotes.find((r) => r.name === name)?.url;
    const slug = url ? githubRemoteSlug(url, auth.host) : null;
    return (slug && splitRepo(slug)) || { owner: "local", repo: path.split(/[\\/]/).at(-1) || "repository" };
  }, [auth.host, path, refs.data?.remotes, selectedBase]);
  const ref = useMemo<PrRef>(() => ({ ...repo, number: 0 }), [repo]);
  const pull = useMemo<PullDetail | undefined>(() => {
    const data = compare.data;
    if (!data) return undefined;
    return {
      id: 0, number: 0, state: "local", draft: false,
      title: `${branchName(selectedHead)} → ${branchName(selectedBase)}`,
      user: { login: "", id: 0, avatar_url: "", html_url: "" },
      created_at: "", updated_at: "", html_url: "", body: null,
      head: { ref: selectedHead, sha: data.headSha, label: null },
      base: { ref: selectedBase, sha: data.baseSha, label: null },
      mergeable: null, mergeable_state: null, merged: null,
      additions: data.files.reduce((sum, file) => sum + file.additions, 0),
      deletions: data.files.reduce((sum, file) => sum + file.deletions, 0),
      changed_files: data.files.length, commits: null, labels: [], auto_merge: null,
    };
  }, [compare.data, selectedHead, selectedBase]);
  const key = branchReviewKey(path, selectedHead, selectedBase);
  return (
    <div className="flex h-full min-h-0 flex-col bg-page">
      <form
        aria-label="Branch comparison"
        className="flex shrink-0 flex-wrap items-end gap-3 border-b border-hair px-8 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid(head) || !valid(base) || head === base) return;
          if (head === selectedHead && base === selectedBase) void compare.refetch();
          else void navigate({ to: "/local/$id/review", params: { id }, search: { head, base } });
        }}
      >
        {!comparing ? <Button type="button" variant="ghost" onClick={back}>Back to repository</Button> : null}
        <label className="grid gap-1 text-[12px] text-ink-2">
          Branch
          <select value={head} onChange={(e) => setHead(e.target.value)} className="max-w-72 rounded-md border border-edge bg-sink px-2 py-1.5 text-ink">
            <option value="" disabled>Choose a branch</option>
            {refs.data?.refs.map((r) => <option key={r} value={r}>{r.replace(/^refs\/(heads|remotes)\//, "")}</option>)}
          </select>
        </label>
        <div className="grid gap-1 text-[12px] text-ink-2">
          <span>Base</span>
          <SearchableBranchPicker
            branches={refs.data?.refs ?? []}
            value={base}
            onChange={setBase}
            label="Base branch"
            heading="Choose a base branch"
            searchLabel="Search base branches"
            displayBranch={(ref) => ref.replace(/^refs\/(heads|remotes)\//, "")}
            buttonText={base ? undefined : "Choose a base"}
            className="min-w-36 max-w-72 border-edge bg-sink"
          />
        </div>
        <Button type="submit" size="sm" disabled={!valid(head) || !valid(base) || head === base || compare.isFetching}>
          {compare.isFetching ? "Comparing…" : comparing && head === selectedHead && base === selectedBase ? "Refresh comparison" : "Review branch"}
        </Button>
      </form>
      {refs.isError ? (
        <p role="alert" className="px-8 py-4 text-[13px] text-del">{String(refs.error)}</p>
      ) : !comparing ? (
        <p className="px-8 py-4 text-[13px] text-ink-3">
          {refs.isPending ? "Reading branches…" : "Choose two different branches to review their committed changes."}
        </p>
      ) : (
        <div className="min-h-0 flex-1">
          <ReviewWorkspace
            key={key}
            prRef={ref}
            branch={{
              key,
              path,
              head: selectedHead,
              base: selectedBase,
              remotes: refs.data?.remotes ?? [],
              pull,
              files: compare.data?.files ?? [],
              mergeBase: compare.data?.mergeBase ?? "",
              error: compare.error,
              refresh: compare.refetch,
              back,
            }}
          />
        </div>
      )}
    </div>
  );
}
