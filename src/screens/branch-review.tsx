import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { Effect } from "effect";
import { useCallback, useEffect, useMemo, useState } from "react";

import { toast } from "@/app/toast";
import { Button } from "@/components/ui/button";
import { run, useEffectQuery } from "@/effect/runtime";
import type { LocalBranchReview, PullDetail } from "@/effect/schema";
import { useAuth } from "@/effect/services/Auth";
import { Git } from "@/effect/services/Git";
import { GitHub, splitRepo, type PrRef } from "@/effect/services/GitHub";
import { prefsStore } from "@/effect/services/Prefs";
import { SearchableBranchPicker } from "@/features/local/searchable-branch-picker";
import { branchName, branchPullTitles, branchReviewKey, githubRemoteSlug, savedBranchRevision, suggestedBranchRef, unfetchedOriginPulls } from "@/features/pr/branch-review";
import { getReview } from "@/features/pr/review-state";
import { fromLocalId } from "@/lib/local-id";

import { ReviewWorkspace } from "./pr";

const reviewQueryKey = (path: string, head: string, base: string) =>
  ["branch-review", path, head, base] as const;

export function BranchReviewScreen() {
  const { id } = useParams({ from: "/local/$id/review" });
  const search = useSearch({ from: "/local/$id/review" });
  const path = fromLocalId(id);
  const navigate = useNavigate();
  const auth = useAuth();
  const queryClient = useQueryClient();
  const refs = useEffectQuery(
    ["branch-review-refs", path],
    Effect.flatMap(Git, (g) => g.branchReviewRefs(path)),
  );
  const remoteRepos = useMemo(() => [...new Set(
    refs.data?.remotes.flatMap(({ url, pushUrl }) =>
      [url, pushUrl].flatMap((remoteUrl) => {
        const slug = githubRemoteSlug(remoteUrl, auth.host);
        return slug ? [slug] : [];
      }),
    ),
  )].sort(), [auth.host, refs.data?.remotes]);
  const branchPulls = useEffectQuery(
    ["branch-picker-pulls", auth.host, auth.viewer?.login, remoteRepos],
    Effect.forEach(remoteRepos, (slug) => {
      const [owner, repo] = slug.split("/");
      return Effect.flatMap(GitHub, (github) => github.branchPickerPulls(owner, repo))
        .pipe(Effect.orElseSucceed(() => []));
    }, { concurrency: 3 }).pipe(Effect.map((pulls) => pulls.flat())),
    { enabled: auth.signedIn && remoteRepos.length > 0, staleTime: 300_000 },
  );
  const { headOptions, pullTitles, unfetchedRefs } = useMemo(() => {
    const localRefs = refs.data?.refs ?? [];
    const remotes = refs.data?.remotes ?? [];
    const pulls = branchPulls.data ?? [];
    const unfetched = unfetchedOriginPulls(localRefs, remotes, auth.host, pulls);
    return {
      headOptions: [...localRefs, ...unfetched.keys()],
      pullTitles: new Map([...branchPullTitles(localRefs, remotes, auth.host, pulls), ...unfetched]),
      unfetchedRefs: new Set(unfetched.keys()),
    };
  }, [auth.host, branchPulls.data, refs.data]);
  const valid = (ref: string) => refs.data?.refs.includes(ref) ?? false;
  const [chosenHead, setHead] = useState("");
  const [base, setBase] = useState("");
  useEffect(() => {
    if (!refs.data) return;
    const data = refs.data;
    const initialRef = (selected: string | undefined, suggestion: string | undefined, fallback: string) =>
      selected && data.refs.includes(selected) ? selected
        : suggestion ? suggestedBranchRef(data, auth.host, suggestion)
        : fallback;
    setHead(initialRef(search.head, search.suggestedHead, data.current || data.refs[0] || ""));
    const defaultBase = data.defaultBase && data.defaultBase !== data.current
      ? data.defaultBase : data.refs.find((ref) => ref !== data.current) ?? "";
    setBase(initialRef(search.base, search.suggestedBase, defaultBase));
  }, [auth.host, refs.data, search.head, search.base, search.suggestedHead, search.suggestedBase]);
  const suggestedHead = refs.data && search.suggestedHead
    ? suggestedBranchRef({ ...refs.data, refs: headOptions }, auth.host, search.suggestedHead)
    : "";
  const head = chosenHead || suggestedHead;
  const missingSuggestion = refs.data && (
    (search.suggestedHead && !suggestedHead) ||
    (search.suggestedBase && !suggestedBranchRef(refs.data, auth.host, search.suggestedBase))
  );
  const selectedHead = search.head ?? "";
  const selectedBase = search.base ?? "";
  const key = branchReviewKey(path, selectedHead, selectedBase);
  const saved = prefsStore.get().restoreSession ? savedBranchRevision(getReview(key).headSha) : null;
  const comparing = (Boolean(saved) || (valid(selectedHead) && valid(selectedBase))) &&
    selectedHead !== selectedBase;
  const comparisonKey = reviewQueryKey(path, selectedHead, selectedBase);
  const compare = useEffectQuery(
    comparisonKey,
    Effect.flatMap(Git, (g) => g.branchReview(
      path, saved?.head ?? selectedHead, saved?.base ?? selectedBase,
    )),
    { enabled: comparing, retry: false, staleTime: Infinity, refetchOnReconnect: false },
  );
  const latest = useEffectQuery(
    ["branch-review-revision", path, selectedHead, selectedBase],
    Effect.flatMap(Git, (g) => g.branchReviewRevision(path, selectedHead, selectedBase)),
    { enabled: comparing && !!compare.data, retry: false, refetchInterval: 3_000, refetchOnWindowFocus: true },
  );
  const tracksOrigin = [selectedHead, selectedBase].some((ref) => ref.startsWith("refs/remotes/origin/"));
  const { refetch: fetchOrigin } = useEffectQuery(
    ["branch-review-origin", path, selectedHead, selectedBase],
    Effect.flatMap(Git, (g) => g.branchReviewFetchOrigin(path, selectedHead, selectedBase).pipe(Effect.as(true))),
    {
      enabled: comparing && !!compare.data && tracksOrigin,
      retry: false,
      refetchInterval: ({ state }) => state.status === "error" ? 60_000 : 15_000,
      staleTime: 15_000,
      refetchOnWindowFocus: true,
    },
  );
  const updateAvailable = !!(compare.data && latest.data &&
    (compare.data.headSha !== latest.data.headSha || compare.data.baseSha !== latest.data.baseSha));
  const { mutateAsync, isPending, error: refreshError, variables } = useMutation({
    mutationFn: async ([, repoPath, headRef, baseRef]: ReturnType<typeof reviewQueryKey>) => {
      if (tracksOrigin) await fetchOrigin({ cancelRefetch: false, throwOnError: true });
      return run(Effect.flatMap(Git, (git) => git.branchReview(repoPath, headRef, baseRef)));
    },
    onSuccess: (data, queryKey) => {
      queryClient.setQueryData<LocalBranchReview>(queryKey, data);
      const [, repoPath, headRef, baseRef] = queryKey;
      void queryClient.invalidateQueries({
        queryKey: ["branch-review-revision", repoPath, headRef, baseRef],
      });
    },
    onError: (error, queryKey) => {
      if (queryClient.getQueryData(queryKey)) toast.fail("Couldn’t refresh the branch review", error);
    },
  });
  const refreshingThisComparison = variables?.[1] === path &&
    variables[2] === selectedHead && variables[3] === selectedBase;
  const refreshing = isPending && refreshingThisComparison;
  const refresh = useCallback(async () => {
    try {
      await mutateAsync(reviewQueryKey(path, selectedHead, selectedBase));
    } catch {
      // Keep the current comparison visible. The mutation reports the failure.
    }
  }, [mutateAsync, path, selectedHead, selectedBase]);
  const back = useCallback(() => navigate({ to: "/local/$id", params: { id }, search: {} }), [id, navigate]);
  const repo = useMemo(() => {
    const remotes = refs.data?.remotes ?? [];
    const name = /^refs\/remotes\/([^/]+)\//.exec(selectedBase)?.[1] ?? "origin";
    const url = remotes.find((r) => r.name === name)?.url;
    const slug = url ? githubRemoteSlug(url, auth.host) : null;
    return (slug && splitRepo(slug)) || { owner: "local", repo: path.split(/[\\/]/).at(-1) || "repository" };
  }, [auth.host, path, refs.data?.remotes, selectedBase]);
  const ref = useMemo<PrRef>(() => ({ ...repo, number: 0 }), [repo]);
  const { mutate: fetchBranch, isPending: fetchingBranch } = useMutation({
    mutationFn: async ({ head, base }: { head: string; base: string }) => {
      await run(Effect.flatMap(Git, (git) => git.branchReviewFetchOrigin(path, head, "")));
      const { data } = await refs.refetch({ cancelRefetch: false, throwOnError: true });
      if (!data?.refs.includes(head) || !data.refs.includes(base)) {
        throw new Error("The selected branches are no longer available.");
      }
    },
    onError: (error) => toast.fail("Couldn’t fetch the branch from origin", error),
  });
  const canCompare = (valid(head) || unfetchedRefs.has(head)) && valid(base) && head !== base;
  const reviewBranch = (head: string, base: string) =>
    navigate({ to: "/local/$id/review", params: { id }, search: { head, base } });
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
  const comparisonForm = (
    <form
      aria-label="Branch comparison"
      className="flex flex-wrap items-end gap-3 border-b border-hair px-8 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canCompare || fetchingBranch || compare.isFetching || refreshing) return;
        if (unfetchedRefs.has(head)) {
          fetchBranch({ head, base }, { onSuccess: (_, selection) => void reviewBranch(selection.head, selection.base) });
        } else if (head === selectedHead && base === selectedBase) void refresh();
        else void reviewBranch(head, base);
      }}
    >
      {!comparing ? <Button type="button" variant="ghost" onClick={back}>Back to repository</Button> : null}
      <div className="grid gap-1 text-[12px] text-ink-2">
        <span>Branch</span>
        <SearchableBranchPicker
          branches={headOptions}
          value={head}
          onChange={setHead}
          label="Branch to review"
          heading="Choose a branch to review"
          searchLabel="Search branches or PR titles"
          displayBranch={(ref) => ref.replace(/^refs\/(heads|remotes)\//, "")}
          branchDetails={pullTitles}
          unfetchedRefs={unfetchedRefs}
          disabled={fetchingBranch}
          buttonText={head ? undefined : "Choose a branch"}
          className="min-w-36 max-w-72 border-edge bg-sink"
        />
      </div>
      <div className="grid gap-1 text-[12px] text-ink-2">
        <span>Base</span>
        <SearchableBranchPicker
          branches={refs.data?.refs ?? []}
          value={base}
          onChange={setBase}
          label="Base branch"
          heading="Choose a base branch"
          searchLabel="Search base branches"
          disabled={fetchingBranch}
          displayBranch={(ref) => ref.replace(/^refs\/(heads|remotes)\//, "")}
          buttonText={base ? undefined : "Choose a base"}
          className="min-w-36 max-w-72 border-edge bg-sink"
        />
      </div>
      <Button type="submit" size="sm" disabled={!canCompare || fetchingBranch || compare.isFetching || refreshing}>
        {fetchingBranch ? "Fetching branch…" : compare.isFetching || refreshing ? "Comparing…"
          : unfetchedRefs.has(head) ? "Fetch and review branch"
          : comparing && head === selectedHead && base === selectedBase ? "Refresh comparison" : "Review branch"}
      </Button>
    </form>
  );

  if (comparing && !refs.isError) {
    return (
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
          error: compare.data ? null : (refreshingThisComparison ? refreshError : null) ?? compare.error,
          refresh,
          refreshing: compare.isFetching || refreshing,
          updateAvailable,
          back,
          comparisonForm,
        }}
      />
    );
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto bg-page">
      {comparisonForm}
      {refs.isError ? (
        <p role="alert" className="px-8 py-4 text-[13px] text-del">{String(refs.error)}</p>
      ) : (
        <p className="px-8 py-4 text-[13px] text-ink-3">
          {refs.isPending ? "Reading branches…" : missingSuggestion && (!head || !base)
            ? "Some PR branches are unavailable in this checkout. Select the refs you want to compare."
            : "Choose two different branches to review their committed changes."}
        </p>
      )}
    </div>
  );
}
