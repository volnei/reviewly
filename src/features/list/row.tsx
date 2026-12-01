import {
  Check,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock3,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  Layers,
  Link2,
  MessageSquare,
  MessageSquareX,
  Moon,
  MoreHorizontal,
} from "lucide-react";
import { useState } from "react";

import { toast } from "@/app/toast";
import { IconButton } from "@/components/icon-button";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { useAuth } from "@/effect/services/Auth";
import { usePrefs } from "@/effect/services/Prefs";
import type { Ranked } from "@/effect/services/Triage";
import { pullReviewKey, useReview } from "@/features/pr/review-state";
import { copyPlainText } from "@/lib/clipboard";
import { safeOpenUrl } from "@/lib/ui";
import { cn } from "@/lib/utils";

import { estimateReviewMinutes, reviewTimeLabel } from "./review-time";
import { SNOOZE_LABEL, type SnoozeWhen } from "./snooze";

/** "2d", "5h", "just now" — the age the list shows, two characters when it can. */
export function age(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  const m = Math.round(ms / 60_000);
  if (m < 2) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d`;
  return `${Math.round(d / 30)}mo`;
}

function Ci({ ci }: { ci?: string }) {
  if (!ci || ci === "none") return null;
  const Icon = ci === "success" ? CircleCheck : ci === "failure" ? CircleX : CircleDashed;
  const label =
    ci === "success" ? "checks green" : ci === "failure" ? "CI failing" : "checks running";
  return (
    <Icon
      aria-label={label}
      className={cn(
        "size-3.5 shrink-0 opacity-100",
        ci === "success" ? "text-add" : ci === "failure" ? "text-del" : "text-ink-3",
      )}
      strokeWidth={1.75}
    />
  );
}

/** Where it is and who it is from, in one quiet line. */
function Where({ item, inStack = false }: { item: Ranked; inStack?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-ink-3">
      {item.avatar ? (
        <img
          src={item.avatar}
          alt=""
          className="size-4 shrink-0 rounded-full bg-raise"
          draggable={false}
        />
      ) : (
        <span className="grid size-4 shrink-0 place-items-center rounded-full bg-raise text-[9px] text-ink-2">
          {item.kind === "finding" ? "!" : item.kind === "local" ? "~" : "·"}
        </span>
      )}
      <span className="truncate">
        {inStack ? `#${item.number ?? ""}` : item.repo}
        {!inStack && item.number ? ` #${item.number}` : ""}
      </span>
      {item.kind === "mention" ? (
        <MessageSquare aria-label="a mention" className="size-3.5 shrink-0" strokeWidth={2} />
      ) : null}
      <Ci ci={item.ci} />
      {item.draft ? <span className="shrink-0">draft</span> : null}
      {item.stack && !inStack ? (
        <span
          className="tnum flex shrink-0 items-center gap-0.5"
          title={`layer ${item.stack.position} of ${item.stack.size} in a stack onto ${item.stack.base}`}
        >
          <Layers className="size-3.5" strokeWidth={1.75} aria-hidden />
          {item.stack.position}/{item.stack.size}
        </span>
      ) : null}
      <span className="tnum shrink-0">{age(item.createdAt ?? item.updatedAt)}</span>
    </span>
  );
}

export function Row({
  item,
  selected,
  inStack = false,
  stackGapBefore = false,
  onSelect,
  onOpen,
  onDone,
  onSnooze,
  onSnoozeFor,
  onUnsnooze,
}: {
  item: Ranked;
  selected: boolean;
  inStack?: boolean;
  /** This visible layer is not consecutive with the previous visible layer. */
  stackGapBefore?: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onDone?: () => void;
  onSnooze?: () => void;
  onSnoozeFor?: (when: SnoozeWhen) => void;
  onUnsnooze?: () => void;
}) {
  const auth = useAuth();
  const [actionsOpen, setActionsOpen] = useState(false);
  const review = useReview(item.number ? pullReviewKey(auth.loading ? "" : auth.host, item.repo, item.number) : "");
  const pending = review.drafts.length;
  const snoozedUntil = usePrefs((p) => p.snoozed[item.id]);
  const isSnoozed = !!snoozedUntil && Date.parse(snoozedUntil) > Date.now();
  if (item.kind === "pr") {
    const url = item.url;
    const selectAction = (action: () => void) => {
      setActionsOpen(false);
      action();
    };
    const reviewMinutes = estimateReviewMinutes(item);
    const openThreads = item.unresolved ?? 0;
    const primaryStatus = item.conflicting
      ? "Conflicts"
      : item.ci === "failure"
        ? "CI failing"
        : item.reviewDecision === "CHANGES_REQUESTED"
          ? "Changes requested"
          : item.verdict === "mergeable"
            ? "Ready to merge"
            : item.draft
              ? "Draft"
              : null;
    const PrimaryStatusIcon =
      primaryStatus === "Conflicts"
        ? GitMerge
        : primaryStatus === "CI failing"
          ? CircleX
          : primaryStatus === "Changes requested"
            ? MessageSquareX
            : primaryStatus === "Ready to merge"
              ? CircleCheck
              : primaryStatus === "Draft"
                ? GitPullRequestDraft
                : null;
    const primaryTone =
      primaryStatus === "Ready to merge"
        ? "text-add"
        : primaryStatus === "Draft"
          ? "text-ink-3"
          : "text-del";
    const threadLabel = `${openThreads} unresolved review thread${openThreads === 1 ? "" : "s"}`;
    return (
      <div
        role="option"
        aria-selected={selected}
        id={item.id}
        data-id={item.id}
        data-in-stack={inStack || undefined}
        data-stack-gap-before={stackGapBefore || undefined}
        tabIndex={-1}
        onClick={onOpen}
        onFocus={onSelect}
        className="pr-list-row"
      >
        <span
          className="pr-list-gutter"
          aria-label={inStack ? `Layer ${item.stack?.position} of ${item.stack?.size}` : undefined}
        >
          {inStack ? (
            <span>
              {item.stack?.position}/{item.stack?.size}
            </span>
          ) : (
            <GitPullRequest className="size-3.5" aria-hidden />
          )}
        </span>
        <div className="pr-list-main">
          <span className="pr-list-title" title={item.title}>
            {item.title}
          </span>
          <span className="pr-list-meta">
            {item.avatar ? <img src={item.avatar} alt="" draggable={false} /> : null}
            <span>{item.repo}</span>
            <span>#{item.number}</span>
            {item.author ? <span>{item.author}</span> : null}
            <span>{age(item.createdAt ?? item.updatedAt)}</span>
            {reviewMinutes !== null ? (
              <Tooltip>
                <TooltipTrigger
                  render={<span className="inline-flex shrink-0 items-center gap-1 tabular-nums" />}
                >
                  <Clock3 className="size-3" aria-hidden />
                  <span aria-label={`Estimated review time: ${reviewTimeLabel(reviewMinutes)}`}>
                    {reviewTimeLabel(reviewMinutes)}
                  </span>
                </TooltipTrigger>
                <TooltipPopup>
                  Approximate review time based on {item.additions} added lines, {item.deletions}{" "}
                  removed lines and {item.changedFiles} files. Excludes running tests and
                  discussion; generated files may inflate the estimate.
                </TooltipPopup>
              </Tooltip>
            ) : null}
            {pending ? (
              <span>
                {pending} draft comment{pending === 1 ? "" : "s"}
              </span>
            ) : null}
          </span>
        </div>
        <span className="pr-list-status-slot">
          {PrimaryStatusIcon ? (
            <span
              className={cn("inline-flex items-center gap-1", primaryTone)}
              aria-label={primaryStatus ?? undefined}
              title={primaryStatus ?? undefined}
            >
              <PrimaryStatusIcon className="size-3.5 opacity-100" strokeWidth={1.75} aria-hidden />
              {primaryStatus === "Changes requested" && openThreads ? (
                <span className="tnum text-[11px]">{openThreads}</span>
              ) : null}
            </span>
          ) : null}
          {openThreads && primaryStatus !== "Changes requested" ? (
            <span
              className="inline-flex items-center gap-1 text-del"
              aria-label={threadLabel}
              title={threadLabel}
            >
              <MessageSquare className="size-3.5 opacity-100" strokeWidth={1.75} aria-hidden />
              <span className="tnum text-[11px]">{openThreads}</span>
            </span>
          ) : null}
          {!PrimaryStatusIcon && !openThreads ? <Ci ci={item.ci} /> : null}
        </span>
        <Menu open={actionsOpen} onOpenChange={setActionsOpen}>
          <MenuTrigger
            aria-label={`Actions for pull request ${item.number}`}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="shrink-0"
            render={<Button variant="ghost" size="icon-xs" />}
          >
            <MoreHorizontal className="size-3.5" />
          </MenuTrigger>
          <MenuPopup
            align="end"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {onDone ? (
              <MenuItem onClick={() => selectAction(onDone)}>
                <Check className="size-3.5" />
                Mark done
              </MenuItem>
            ) : null}
            {onSnoozeFor ? (
              (["later", "tomorrow", "week"] as const).map((when) => (
                <MenuItem key={when} onClick={() => selectAction(() => onSnoozeFor(when))}>
                  <Moon className="size-3.5" />
                  {SNOOZE_LABEL[when]}
                </MenuItem>
              ))
            ) : onSnooze ? (
              <MenuItem onClick={() => selectAction(onSnooze)}>Snooze until tomorrow</MenuItem>
            ) : null}
            {isSnoozed && onUnsnooze ? (
              <MenuItem onClick={() => selectAction(onUnsnooze)}>Move back to Inbox</MenuItem>
            ) : null}
            {url ? (
              <>
                <MenuSeparator />
                <MenuItem
                  onClick={() => selectAction(() => {
                    void copyPlainText(url)
                      .then(() => toast.say("PR URL copied"))
                      .catch((error) => toast.fail("Couldn’t copy the PR URL", error));
                  })}
                >
                  <Link2 className="size-3.5" aria-hidden="true" />
                  Copy PR URL
                </MenuItem>
                <MenuItem onClick={() => selectAction(() => safeOpenUrl(url))}>
                  <ExternalLink className="size-3.5" />
                  Open on GitHub
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    );
  }
  return (
    <div
      role="option"
      aria-selected={selected}
      id={item.id}
      data-id={item.id}
      data-hide-verdict
      tabIndex={-1}
      onClick={onOpen}
      onFocus={onSelect}
      className={cn(
        "review-row group relative grid h-10 w-full cursor-default items-center gap-5 border-b border-hair px-5 text-left transition-colors",
        "grid-cols-[minmax(220px,1.1fr)_minmax(200px,300px)_minmax(0,1.3fr)]",
        selected ? "bg-raise" : "hover:bg-raise/50",
      )}
    >
      <span className={cn("truncate text-[13px]", selected ? "font-medium text-ink" : "text-ink")}>
        {item.title}
      </span>
      <Where item={item} inStack={inStack} />
      <span className="truncate text-[12.5px] text-ink-2">
        {pending ? (
          <span className="tnum mr-2 rounded-[3px] bg-raise px-1 text-[11px] text-ink-2">
            {pending} draft{pending > 1 ? "s" : ""}
          </span>
        ) : null}
        {item.why}
      </span>
      {onDone || onSnooze || item.url ? (
        <span className="absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-0.5 rounded-md bg-raise px-0.5 opacity-0 shadow-[0_1px_2px_rgba(0,0,0,.3)] focus-within:opacity-100 group-hover:opacity-100">
          {onDone ? (
            <IconButton size={6} label="Done (e)" onClick={onDone}>
              <Check className="size-3.5" strokeWidth={2} />
            </IconButton>
          ) : null}
          {onSnooze && onSnoozeFor ? (
            <Menu>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <MenuTrigger
                      aria-label="Snooze (s: until tomorrow)"
                      onClick={(e) => e.stopPropagation()}
                      className="grid size-6 place-items-center rounded-md text-ink-2 hover:bg-raise hover:text-ink data-[popup-open]:bg-raise data-[popup-open]:text-ink"
                    />
                  }
                >
                  <Moon className="size-3.5" strokeWidth={1.75} />
                </TooltipTrigger>
                <TooltipPopup>Snooze (s: until tomorrow)</TooltipPopup>
              </Tooltip>
              <MenuPopup
                align="end"
                className="min-w-44 border-edge bg-popover text-[13px]"
                onClick={(e) => e.stopPropagation()}
              >
                {(["later", "tomorrow", "week"] as const).map((w) => (
                  <MenuItem key={w} onClick={() => onSnoozeFor(w)}>
                    {SNOOZE_LABEL[w]}
                    {w === "tomorrow" ? (
                      <kbd className="ml-auto text-[11px] text-ink-3">s</kbd>
                    ) : null}
                  </MenuItem>
                ))}
                {isSnoozed && onUnsnooze ? (
                  <>
                    <MenuSeparator />
                    <MenuItem onClick={onUnsnooze}>Back in the Inbox now</MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : onSnooze ? (
            <IconButton size={6} label="Snooze until tomorrow (s)" onClick={onSnooze}>
              <Moon className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          ) : null}
          {item.url ? (
            <IconButton
              size={6}
              label="Open on GitHub"
              onClick={() => item.url && safeOpenUrl(item.url)}
            >
              <ExternalLink className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
