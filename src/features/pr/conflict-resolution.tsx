import { toast } from "@/app/toast";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { run, useEffectQuery } from "@/effect/runtime";
import type * as S from "@/effect/schema";
import { GitHub, type PrRef } from "@/effect/services/GitHub";
import { usePrefs } from "@/effect/services/Prefs";
import { useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import { useState } from "react";

type Operation = "prepare" | "discard" | "push";

export function ConflictResolution({
  prRef,
  pull,
  clone,
  open,
  onOpenChange,
  onPushed,
}: {
  prRef: PrRef;
  pull: S.PullDetail;
  clone: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPushed: () => Promise<unknown>;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<Operation | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const ai = usePrefs((p) => p.ai);
  const configured = ai.provider === "openai" && !!ai.baseUrl.trim() && !!ai.model.trim();
  const key = ["conflict-resolution", prRef.owner, prRef.repo, prRef.number] as const;
  const pending = useEffectQuery(
    key,
    Effect.flatMap(GitHub, (g) => g.getConflictResolution(prRef)),
    { enabled: open, retry: false },
  );
  const proposal = pending.data;

  async function act(operation: Operation) {
    setBusy(operation);
    setFailure(null);
    try {
      if (operation === "prepare") {
        const prepared = await run(Effect.flatMap(GitHub, (g) => g.resolveConflicts(prRef, {
          headSha: pull.head.sha,
          baseSha: pull.base.sha,
          baseUrl: ai.baseUrl,
          model: ai.model,
          timeoutSecs: ai.timeoutSecs || null,
        })));
        qc.setQueryData(key, prepared);
      } else if (proposal) {
        if (operation === "discard") {
          await run(Effect.flatMap(GitHub, (g) => g.discardConflictResolution(prRef, proposal.id)));
        } else {
          await run(Effect.flatMap(GitHub, (g) => g.commitConflictResolution(prRef, proposal.id, clone)));
        }
        qc.setQueryData(key, null);
        onOpenChange(false);
        if (operation === "push") {
          toast.done("Conflict resolution pushed");
          void onPushed().catch((error) => toast.fail("Couldn’t refresh the pull request", error));
        }
      }
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => {
      if (busy) return;
      setFailure(null);
      onOpenChange(next);
    }}>
      <AlertDialogPopup className={proposal ? "max-w-[860px] border-edge bg-popover" : "border-edge bg-popover"}>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-[15px] font-medium text-ink">
            {proposal ? "Review the proposed conflict resolution" : "Prepare a conflict resolution"}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-[12.5px] text-ink-3">
            {proposal ? (
              <>
                Committing will push a merge commit to{" "}
                <span className="mono text-ink-2">{proposal.head_repository}:{proposal.head_branch}</span>.
              </>
            ) : configured ? (
              <>
                Reviewly prepares a temporary merge with <span className="mono">{pull.base.ref}</span>.
                It sends the conflicting file versions to your configured model and shows the proposed
                diff and isolated build or test results for review.
              </>
            ) : (
              <>
                In Settings → AI review, select OpenAI-compatible and enter a Base URL and Model
                to prepare a proposal.
              </>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {pending.isLoading ? (
          <p role="status" className="px-6 pb-5 text-[12.5px] text-ink-3">Checking for a proposal…</p>
        ) : null}
        {proposal ? <ProposalDetails proposal={proposal} /> : null}
        {failure || pending.error ? (
          <p role="alert" className="px-6 pb-4 text-[12.5px] text-destructive">
            {failure ?? pending.error?.message}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose
            render={<Button variant="outline" size="sm" type="button" />}
            disabled={busy !== null}
          >
            {proposal ? "Review later" : "Cancel"}
          </AlertDialogClose>
          {proposal ? (
            <>
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={busy !== null || pending.isFetching}
                onClick={() => void act("discard")}
              >
                {busy === "discard" ? "Discarding…" : "Discard proposal"}
              </Button>
              <Button size="sm" type="button" disabled={busy !== null || pending.isFetching} onClick={() => void act("push")}>
                {busy === "push" ? "Pushing…" : "Commit and push"}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              type="button"
              disabled={!configured || pending.isFetching || busy !== null}
              onClick={() => void act("prepare")}
            >
              {busy === "prepare" ? "Preparing proposal…" : "Prepare proposal"}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function ProposalDetails({ proposal }: { proposal: S.ConflictResolution }) {
  const [againstBase, setAgainstBase] = useState(false);
  const diff = againstBase ? proposal.base_diff : proposal.head_diff;
  return (
    <div className="min-h-0 space-y-4 overflow-auto px-6 pb-5">
      <div>
        <p className="text-[12.5px] font-medium text-ink">Resolved files</p>
        <ul className="mono mt-1 space-y-1 break-all text-[11.5px] text-ink-3">
          {proposal.files.map((file) => <li key={file}>{file}</li>)}
        </ul>
      </div>
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-[12.5px] font-medium text-ink">Proposed diff</p>
          <label className="flex items-center gap-2 text-[12px] text-ink-3">
            Compare with
            <select
              className="rounded border border-edge bg-popover px-2 py-1 text-ink"
              value={againstBase ? "base" : "head"}
              onChange={(event) => setAgainstBase(event.target.value === "base")}
            >
              <option value="head">PR head</option>
              <option value="base">Base branch</option>
            </select>
          </label>
        </div>
        <pre className="mono max-h-60 overflow-auto rounded border border-edge p-3 text-[11px] text-ink-2">
          {diff || "No differences against this parent."}
        </pre>
      </div>
      <div>
        <p className="mb-2 text-[12.5px] font-medium text-ink">Validation results</p>
        {proposal.checks.map((check) => (
          <details key={check.command} className="rounded border border-edge p-2 text-[12px]">
            <summary className="cursor-pointer">
              <span className="mono">{check.command}</span> · {check.status}
            </summary>
            {check.output ? <pre className="mono mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-[11px]">{check.output}</pre> : null}
          </details>
        ))}
      </div>
    </div>
  );
}
