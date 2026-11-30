import { useState } from "react";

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
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ReviewEvent } from "@/effect/services/GitHub";
import { cn } from "@/lib/utils";

import { Composer, type Draft } from "./thread";

const EVENTS: ReadonlyArray<{ value: ReviewEvent; label: string; verb: string }> = [
  { value: "COMMENT", label: "Comment", verb: "Comment" },
  { value: "REQUEST_CHANGES", label: "Request changes", verb: "Request changes" },
  { value: "APPROVE", label: "Approve", verb: "Approve" },
];

/** Opens the review composer; the verdict belongs inside that dialog, beside its consequences. */
export function SubmitReviewButton({ onOpen, drafts, local }: { onOpen: () => void; drafts: number; local?: boolean }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      onClick={onOpen}
      className="pr-header-action pr-submit-review"
    >
      {local ? "Review drafts" : "Submit review"}
      {drafts ? (
        <span className="pr-submit-review-count tnum" aria-label={`${drafts} draft comments`}>
          {drafts}
        </span>
      ) : null}
    </Button>
  );
}

/**
 * The review goes up as one thing: the decision, a summary, and every draft.
 * Nothing leaves until the one button at the bottom.
 */
export function SubmitDialog({
  open,
  event,
  drafts,
  busy,
  onOpenChange,
  onEvent,
  onSubmit,
  onDiscardDraft,
  onJumpDraft,
  onEditDraft,
  onPlaceDraft,
  onCopyDrafts,
  local = false,
  confirm,
  body,
  onBodyChange,
}: {
  open: boolean;
  /** The summary, kept per PR so a closed dialog loses nothing. */
  body: string;
  onBodyChange: (body: string) => void;
  event: ReviewEvent;
  drafts: ReadonlyArray<Draft>;
  busy: boolean;
  onOpenChange: (o: boolean) => void;
  onEvent: (e: ReviewEvent) => void;
  onSubmit: (body: string, selected: ReadonlySet<string>) => void;
  onDiscardDraft: (key: string) => void;
  onEditDraft?: (key: string, body: string) => void;
  onPlaceDraft?: (key: string) => void;
  onCopyDrafts?: () => void;
  local?: boolean;
  /** A draft in the list, clicked: the read scrolls to its line. */
  onJumpDraft?: (d: Draft) => void;
  /** Settings: one more step before anything goes up. */
  confirm?: boolean;
}) {
  const verb = EVENTS.find((e) => e.value === event)?.verb ?? "Send";
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const selected = new Set(drafts.filter((draft) => !draft.needsPlacement && !excluded.has(draft.key)).map((draft) => draft.key));
  const canSend = !local && (event !== "COMMENT" || body.trim().length > 0 || selected.size > 0);
  const [asking, setAsking] = useState(false);
  const send = () => {
    if (!canSend || busy) return;
    if (confirm) setAsking(true);
    else onSubmit(body.trim(), selected);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-[560px] rounded-xl border-edge bg-popover">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-medium text-ink">Your review</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {local
              ? "Your summary and inline comments are saved on this device."
              : selected.size
                ? `${selected.size} selected draft comment${selected.size === 1 ? "" : "s"} will be sent with your review.`
                : "No inline comments selected."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="grid gap-3 px-6">
          <div role="radiogroup" aria-label="Decision" className="flex gap-1.5">
            {EVENTS.map((e) => (
              <Button
                variant="ghost"
                size="sm"
                key={e.value}
                type="button"
                role="radio"
                aria-checked={event === e.value}
                onClick={() => onEvent(e.value)}
                className={cn(
                  "h-7 rounded-md border px-2.5 text-[12.5px]",
                  event === e.value
                    ? "border-edge bg-raise text-ink"
                    : "border-transparent text-ink-2 hover:bg-raise/60",
                )}
              >
                {e.label}
              </Button>
            ))}
          </div>
          <textarea
            value={body}
            aria-label="Review summary"
            onChange={(e) => onBodyChange(e.target.value)}
            autoFocus
            rows={5}
            placeholder={
              event === "APPROVE"
                ? "Optional — what you checked, in a line."
                : event === "REQUEST_CHANGES"
                  ? "What has to change before it merges."
                  : "What you saw."
            }
            className="selectable w-full resize-y rounded-md border border-input bg-sink px-2.5 py-1.5 font-sans text-[13px] leading-[1.5] text-ink outline-none placeholder:text-ink-3 focus:border-edge"
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canSend && !busy) {
                e.preventDefault();
                send();
              }
              e.stopPropagation();
            }}
          />
          {drafts.length ? (
            <ul className="grid max-h-60 gap-1.5 overflow-y-auto scrollbar-thin">
              {drafts.map((d) => (
                <li key={d.key} className="grid gap-1.5 rounded-md bg-sink px-2.5 py-2 text-[12.5px]">
                  <div className="flex flex-wrap items-center gap-2">
                    {!local && !d.needsPlacement ? (
                      <input
                        type="checkbox"
                        aria-label={`Include comment on ${d.path}:${d.line}`}
                        checked={selected.has(d.key)}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setExcluded((current) => {
                            const next = new Set(current);
                            if (checked) next.delete(d.key);
                            else next.add(d.key);
                            return next;
                          });
                        }}
                      />
                    ) : null}
                    <span className="mono text-[11.5px] text-ink-3">
                      {d.path}:{d.startLine != null ? `${d.startLine}–${d.line}` : d.line} · {d.side === "L" ? "old" : "new"} side
                    </span>
                    {d.needsPlacement ? <span className="font-medium text-del">Needs placement</span> : null}
                  </div>
                  {editing === d.key && onEditDraft ? (
                    <Composer
                      initial={d.body}
                      placeholder="Draft comment"
                      submitLabel="Save edit"
                      onSubmit={(body) => { onEditDraft(d.key, body); setEditing(null); }}
                      onCancel={() => setEditing(null)}
                    />
                  ) : (
                    <>
                      <p className="selectable break-words whitespace-pre-wrap text-ink-2">{d.body}</p>
                      <div className="flex flex-wrap gap-1">
                        {d.needsPlacement && onPlaceDraft ? (
                          <Button type="button" variant="ghost" size="sm" onClick={() => onPlaceDraft(d.key)}>
                            Place on diff
                          </Button>
                        ) : !d.needsPlacement && onJumpDraft ? (
                          <Button type="button" variant="ghost" size="sm" onClick={() => onJumpDraft(d)}>
                            Go to line
                          </Button>
                        ) : null}
                        {onEditDraft ? (
                          <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(d.key)}>
                            Edit
                          </Button>
                        ) : null}
                        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onDiscardDraft(d.key)}>
                          Discard
                        </Button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </DialogPanel>
        <DialogFooter className="px-6 pb-5">
          {local && drafts.length && onCopyDrafts ? (
            <Button type="button" variant="ghost" size="sm" onClick={onCopyDrafts}>Copy inline comments</Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => onOpenChange(false)}
            className="h-8 rounded-md px-3 text-[12.5px] text-ink-2 hover:bg-raise"
          >
            {local ? "Done" : "Not yet"}
          </Button>
          {!local ? <Button
            variant="default"
            size="sm"
            type="button"
            disabled={!canSend || busy}
            onClick={send}
            aria-keyshortcuts="Meta+Enter Control+Enter"
            title={`${verb} review (Command or Control + Enter)`}
            className="h-8 rounded-md px-3.5 text-[12.5px]"
          >
            {busy ? "Sending…" : verb}
          </Button> : null}
        </DialogFooter>
      </DialogPopup>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogPopup className="max-w-[420px] rounded-xl border-edge bg-popover">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[15px] font-medium text-ink">
              {verb}?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[12.5px] text-ink-3">
              {selected.size
                ? `${selected.size} inline comment${selected.size === 1 ? "" : "s"} and your summary go up as one review.`
                : "Your summary goes up as a review."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="px-6 pb-5">
            <AlertDialogClose className="h-8 rounded-md px-3 text-[12.5px] text-ink-2 hover:bg-raise">
              Not yet
            </AlertDialogClose>
            <Button
              variant="default"
              size="sm"
              type="button"
              disabled={!canSend || busy}
              onClick={() => {
                setAsking(false);
                if (canSend && !busy) onSubmit(body.trim(), selected);
              }}
              className="h-8 rounded-md px-3.5 text-[12.5px]"
            >
              {verb}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </Dialog>
  );
}
