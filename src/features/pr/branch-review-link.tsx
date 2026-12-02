import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState } from "react";

import { toast } from "@/app/toast";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle,
} from "@/components/ui/dialog";
import { run } from "@/effect/runtime";
import type { BranchReviewPull, LocalBranchReviewRefs, PullFile } from "@/effect/schema";
import { authStore, useAuth } from "@/effect/services/Auth";
import { GitHub, splitRepo, type PrRef } from "@/effect/services/GitHub";

import { branchName, repositoryCandidates } from "./branch-review";
import { isReviewablePull, pullKey } from "./model";
import { transferBranchReview, useReview } from "./review-state";

type Candidate = { ref: PrRef; pull: BranchReviewPull };

/** Fetch an internally consistent snapshot and fail before using files for a moving pull request. */
export async function currentPullDiff(ref: PrRef, { requireOpen = true } = {}) {
  return run(Effect.gen(function* () {
    const github = yield* GitHub;
    const before = yield* github.pull(ref);
    const files = yield* github.files(ref);
    const after = yield* github.pull(ref);
    if ((requireOpen && !isReviewablePull(after)) ||
        before.head.sha !== after.head.sha || before.base.sha !== after.base.sha) {
      throw new Error("The pull request changed while loading its diff. Refresh the review and try again.");
    }
    return { pull: after, files, revision: { head: after.head.sha, base: after.base.sha } };
  }));
}

export function BranchReviewLink({ branchKey, head, base, remotes, files }: {
  branchKey: string;
  head: string;
  base: string;
  remotes: LocalBranchReviewRefs["remotes"];
  files: ReadonlyArray<PullFile>;
}) {
  const auth = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const review = useReview(branchKey);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [message, setMessage] = useState("");
  const search = async () => {
    setOpen(true);
    setCandidates([]);
    setMessage("");
    if (!auth.signedIn) {
      setMessage("Sign in to GitHub to find a matching pull request.");
      return;
    }
    const repos = repositoryCandidates(remotes, head, base, auth.host);
    if (!repos.length) {
      setMessage(`This repository has no remote on ${auth.host} for the selected branches.`);
      return;
    }
    setLoading(true);
    try {
      const results = await Promise.allSettled(repos.map(async ({ headRepo, baseRepo }) => {
        const { owner, repo } = splitRepo(baseRepo)!;
        return run(Effect.flatMap(GitHub, (g) => g.branchReviewPulls(
          owner, repo, headRepo, branchName(head), branchName(base),
        )));
      }));
      const found = new Map<string, Candidate>();
      for (const result of results) {
        if (result.status === "rejected") continue;
        for (const pull of result.value) {
          const repo = pull.base.repo && splitRepo(pull.base.repo.full_name);
          if (repo) found.set(`${repo.owner}/${repo.repo}#${pull.number}`, { pull, ref: { ...repo, number: pull.number } });
        }
      }
      setCandidates([...found.values()]);
      if (!found.size) {
        setMessage(results.every((r) => r.status === "rejected")
          ? "GitHub couldn’t check the configured remotes. Check your connection and repository access, then try again."
          : "No open GitHub pull request matches these branches.");
      }
    } finally {
      setLoading(false);
    }
  };

  const continueOnPull = async ({ ref, pull: matched }: Candidate) => {
    if (busy) return;
    setBusy(true);
    try {
      const target = await currentPullDiff(ref);
      if (target.pull.head.ref !== matched.head.ref || target.pull.head.label !== matched.head.label ||
          target.pull.base.ref !== matched.base.ref || target.pull.base.label !== matched.base.label) {
        throw new Error("The pull request now points to different branches. Find matching pull requests again.");
      }
      if (authStore.get().host !== auth.host) throw new Error("GitHub host changed. Find matching pull requests again.");
      transferBranchReview(branchKey, { ...ref, host: auth.host }, files, target.files, target.revision);
      queryClient.setQueryData(pullKey(ref, "detail"), target.pull);
      queryClient.setQueryData(pullKey(ref, "files"), target.files);
      await navigate({
        to: "/pr/$owner/$repo/$number",
        params: { owner: ref.owner, repo: ref.repo, number: String(ref.number) },
        search: { from: "local" },
      });
    } catch (error) {
      toast.fail("Couldn’t continue this review on GitHub", error);
    } finally {
      setBusy(false);
    }
  };

  const linked = review.linkedPull?.host === auth.host ? review.linkedPull : undefined;
  return (
    <>
      <Button variant="ghost" type="button" size="sm" disabled={loading || busy} onClick={() => void search()}>
        {linked ? `Continue on #${linked.number}` : "Find matching PR"}
      </Button>
      <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
        <DialogPopup className="max-w-[560px] rounded-xl border-edge bg-popover">
          <DialogHeader>
            <DialogTitle>Continue on GitHub</DialogTitle>
            <DialogDescription>
              Choose a pull request to transfer your review drafts. You can preview and submit them from the pull request.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="grid gap-2 px-6 pb-6">
            {loading ? <p role="status" className="text-[13px] text-ink-3">Checking GitHub…</p> : null}
            {message ? <p role="status" className="text-[13px] text-ink-3">{message}</p> : null}
            {candidates.map((candidate) => (
              <div key={candidate.pull.html_url} className="grid gap-2 rounded-md border border-edge p-3">
                <p className="text-[13px] text-ink">{candidate.pull.title}</p>
                <p className="text-[12px] text-ink-3">
                  {candidate.ref.owner}/{candidate.ref.repo} #{candidate.ref.number}
                </p>
                <Button type="button" size="sm" disabled={busy} onClick={() => void continueOnPull(candidate)}>
                  {busy ? "Checking current diff…" : "Continue review on this PR"}
                </Button>
              </div>
            ))}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
