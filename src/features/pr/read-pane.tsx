import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Effect } from "effect";
import { BookOpen, Check, ChevronRight, Copy, ExternalLink, Link2 } from "lucide-react";
import {
  memo,
  type MutableRefObject,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { toast } from "@/app/toast";
import { IconButton } from "@/components/icon-button";
import { TabsPanel } from "@/components/ui/tabs";
import { type FileFold, getReview, type ReviewScroll, type ReviewView, updateReview } from "@/features/pr/review-state";
import { useEffectQuery } from "@/effect/runtime";
import type * as S from "@/effect/schema";
import { githubWebUrl } from "@/effect/services/Auth";
import { Git } from "@/effect/services/Git";
import { GitHub, type PrRef } from "@/effect/services/GitHub";
import { age } from "@/features/list/row";
import { copyPlainText } from "@/lib/clipboard";
import { linesText } from "@/lib/diff";
import { classify, type HIDE_LABEL } from "@/lib/focus";
import type { GuidedStep } from "@/lib/guided";
import { detectLanguage } from "@/lib/lang";
import type { PullFile } from "@/lib/tauri";
import { safeOpenUrl } from "@/lib/ui";
import { cn } from "@/lib/utils";

import { type BriefingReach, ReviewBriefing } from "./briefing";
import { ChecksSection } from "./checks";
import { Diff, lineId } from "./diff";
import { EditableBody } from "./editable";
import { FindBar } from "./find";
import { type Guided, GuidedBanner, type StepActions, StepCard, TourCard } from "./guided";
import { BlameLine, Definitions } from "./intel";
import { Markdown } from "./markdown";
import { type MapMark, Minimap } from "./minimap";
import type { Thread } from "./model";
import { Reactions } from "./reactions";
import {
  Byline,
  type CommentOps,
  CommentView,
  Composer,
  type Draft,
  DraftView,
  ThreadView,
} from "./thread";
import {
  type DiffHit,
  estimateFileHeight,
  hunkStarts,
  lineFraction,
  shouldFoldLargeDiff,
} from "./virtual-diff";

/** Where a comment is being written: one line, or a range ending at `line`. */
export interface Composing {
  readonly path: string;
  readonly side: "L" | "R";
  readonly line: number;
  readonly startLine?: number;
}

/** What moved under you since the last visit. */
export interface Since {
  readonly commits: ReadonlyArray<S.Commit>;
  readonly forced: boolean;
  readonly seenAt: string | null;
}

/**
 * ONE continuous scroll: description → the conversation → commits (folded) →
 * checks (one line, folded) → every file's diff with its threads under the
 * lines they are about. Nothing sits beside the code unless asked.
 */
export type PrView = ReviewView;
const scrollPositionsInSession = new Map<string, ReviewScroll>();
const markdownPreviewsInSession = new Map<string, ReadonlySet<string>>();

export interface ReadNavigation {
  jumpToFile: (path: string, align?: "start" | "center") => void;
  jumpToLine: (path: string, side: "L" | "R", line: number, onReveal?: () => void) => void;
  positionOf: (path: string, side?: "L" | "R", line?: number) => number | null;
  stepHunk: (direction: number) => void;
  toggleViewed: (path: string) => void;
}

export function ReadPane({
  header,
  view,
  reviewKey,
  localBranch = false,
  localBaseSha,
  onShowFiles,
  pull,
  files,
  issueComments,
  reviews,
  commits,
  checks,
  checksError,
  checksRefreshing,
  onRetryChecks,
  threads,
  drafts,
  split,
  viewer,
  composing,
  setComposing,
  onDraft,
  onDraftChange,
  onDraftDiscard,
  onReply,
  onResolve,
  onComment,
  onClosePull,
  fileFolds,
  onFileStateChange,
  autoMarkViewedOnScroll,
  viewed,
  scrollRef,
  restoreSession,
  reviewReady,
  guided,
  showGuided,
  provider,
  onStepJump,
  stepActions,
  onDraftTour,
  since,
  prRef,
  ops,
  canEdit,
  onEditBody,
  wrap,
  hideWhitespace,
  hideNoise,
  findOpen,
  onFindClose,
  headingFor,
  tourOn,
  onLeaveTour,
  sinceReview,
  replies,
  clone,
  onOpenFile,
  onCommitPr,
  briefingReach,
  onOpenBriefing,
  onJumpFile,
  onFinishReview,
  navigationRef,
  onCurrentFile,
}: {
  header: ReactNode;
  view: PrView;
  reviewKey?: string;
  localBranch?: boolean;
  localBaseSha?: string;
  onShowFiles: () => void;
  pull: S.PullDetail;
  files: ReadonlyArray<S.PullFile>;
  issueComments: ReadonlyArray<S.IssueComment>;
  /** The reviews sent so far: a decision, often with words. */
  reviews: ReadonlyArray<S.Review>;
  commits: ReadonlyArray<S.Commit>;
  checks: S.CheckRuns | undefined;
  checksError?: unknown;
  checksRefreshing?: boolean;
  onRetryChecks?: () => void;
  threads: ReadonlyArray<Thread>;
  drafts: ReadonlyArray<Draft>;
  split: boolean;
  viewer: S.Viewer | null;
  composing: Composing | null;
  setComposing: (c: Composing | null) => void;
  onDraft: (d: Omit<Draft, "key">) => void;
  onDraftChange: (key: string, body: string) => void;
  onDraftDiscard: (key: string) => void;
  onReply: (thread: Thread, body: string) => Promise<void>;
  onResolve: (thread: Thread, resolve: boolean) => Promise<void>;
  onComment: (body: string) => Promise<void>;
  onClosePull?: () => void | Promise<void>;
  fileFolds?: Readonly<Record<string, FileFold>>;
  onFileStateChange: (path: string, open: boolean, viewed: boolean) => void;
  autoMarkViewedOnScroll: boolean;
  viewed: ReadonlySet<string>;
  scrollRef: React.RefObject<HTMLDivElement>;
  restoreSession: boolean;
  reviewReady: boolean;
  guided: Guided;
  /** The banner shows in Guided order, and whenever a plan already exists. */
  showGuided: boolean;
  provider: string;
  onStepJump: (i: number) => void;
  /** What a stop can do with its comment: into your review, or straight to GitHub. */
  stepActions: StepActions;
  /** Every stop's comment into the review at once. */
  onDraftTour?: () => void;
  since: Since | null;
  prRef: PrRef;
  ops: CommentOps;
  /** The author can edit the title and the description in place. */
  canEdit: boolean;
  onEditBody: (body: string) => Promise<void>;
  wrap: boolean;
  hideWhitespace: boolean;
  /** Generated files and lockfiles stay closed until opened. */
  hideNoise: boolean;
  findOpen: boolean;
  onFindClose: () => void;
  /** In layer order: the heading that opens a layer, above its first file. */
  headingFor?: (path: string) => ReactNode;
  /** Guided order with a plan: the tour card floats at the bottom right. */
  tourOn: boolean;
  onLeaveTour: () => void;
  /** The review you sent and what moved since: the read can show only that. */
  sinceReview: {
    sha: string;
    commits: number;
    files: number | null;
    onlyChanged: boolean;
    setOnlyChanged: (v: boolean) => void;
  } | null;
  /** Threads you were in whose last word isn't yours. */
  replies: ReadonlyArray<Thread>;
  /** The local clone, for definitions and blame. */
  clone: string | null;
  onOpenFile: (file: string) => void;
  onCommitPr?: (number: number) => void;
  briefingReach: BriefingReach | null;
  onOpenBriefing: () => void;
  onJumpFile: (path: string) => void;
  onFinishReview?: () => void;
  navigationRef: MutableRefObject<ReadNavigation | null>;
  onCurrentFile: (path: string | null) => void;
}) {
  const comparisonKey = reviewKey ?? `${prRef.owner}/${prRef.repo}#${pull.number}`;
  const scrollKey = `${comparisonKey}:${view}`;
  const viewportKey = localBranch ? `${scrollKey}:${pull.head.sha}:${pull.base.sha}` : scrollKey;
  const restoredKey = useRef<string | null>(null);
  const captureFrame = useRef<number>();
  const storedPosition = () => {
    const remembered = scrollPositionsInSession.get(scrollKey);
    if (remembered || !restoreSession) return remembered;
    const review = getReview(comparisonKey);
    return review.scrollPositions?.[view] ??
      ((view === "files" || view === "guided") && review.scrollTop != null
        ? { top: review.scrollTop } : undefined);
  };
  const restoring = restoredKey.current !== viewportKey ? storedPosition() : undefined;
  const pendingWrite = useRef<{ key: string; view: PrView; position: ReviewScroll } | null>(null);
  const writeTimer = useRef<ReturnType<typeof setTimeout>>();
  const flushPosition = useCallback(() => {
    clearTimeout(writeTimer.current);
    writeTimer.current = undefined;
    const pending = pendingWrite.current;
    pendingWrite.current = null;
    if (!pending) return;
    const { key, view, position } = pending;
    updateReview(key, (review) => {
      const previous = review.scrollPositions?.[view];
      if (previous?.top === position.top && previous.file === position.file &&
          previous.offset === position.offset) return review;
      return { ...review, scrollPositions: { ...review.scrollPositions, [view]: position } };
    });
  }, []);
  useEffect(() => {
    window.addEventListener("pagehide", flushPosition);
    return () => {
      window.removeEventListener("pagehide", flushPosition);
      if (captureFrame.current != null) cancelAnimationFrame(captureFrame.current);
      flushPosition();
    };
  }, [flushPosition]);
  useEffect(() => {
    if (restoreSession) return;
    clearTimeout(writeTimer.current);
    writeTimer.current = undefined;
    pendingWrite.current = null;
  }, [restoreSession]);
  const steps = useMemo(() => guided.plan?.steps ?? [], [guided.plan]);
  const headerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [listOffset, setListOffset] = useState(0);
  const [ribbonPath, setRibbonPath] = useState<string | null>(null);
  const [markdownPreviews, setMarkdownPreviews] = useState<ReadonlySet<string>>(() =>
    markdownPreviewsInSession.get(comparisonKey) ?? new Set(),
  );
  const [viewportWidth, setViewportWidth] = useState(0);
  // The gutters, sign and file padding all take space away from the code columns.
  const columns = wrap && viewportWidth > 0
    ? Math.max(16, Math.floor((viewportWidth - 190) / (split ? 14.4 : 7.2)))
    : undefined;
  const fileIndex = useMemo(
    () => new Map(files.map((file, index) => [file.filename, index])),
    [files],
  );
  const restoreIndex = restoring?.file == null ? undefined : fileIndex.get(restoring.file);
  const ribbonIndex = ribbonPath == null ? undefined : fileIndex.get(ribbonPath);
  const reasons = useMemo(
    () => files.map((file) => (hideNoise ? classify(file as unknown as PullFile) : null)),
    [files, hideNoise],
  );
  const measuredSizes = useRef(new Map<string, number>());
  const isFileOpen = useCallback(
    (index: number) => {
      const file = files[index];
      const deleted = file.status === "removed";
      if (deleted && !file.patch) return false;
      const isViewed = viewed.has(file.filename);
      const override = fileFolds?.[file.filename];
      if (override?.viewed === isViewed) return override.open;
      return !deleted && !isViewed && !reasons[index] && !shouldFoldLargeDiff(file);
    },
    [fileFolds, files, reasons, viewed],
  );
  const setFileOpen = useCallback((path: string, open: boolean, isViewed = viewed.has(path)) => {
    measuredSizes.current.delete(path);
    onFileStateChange(path, open, isViewed);
  }, [onFileStateChange, viewed]);
  const setMarkdownPreview = useCallback((path: string, enabled: boolean) => {
    const current = markdownPreviewsInSession.get(comparisonKey) ?? markdownPreviews;
    if (current.has(path) !== enabled) {
      const next = new Set(current);
      if (enabled) next.add(path);
      else next.delete(path);
      markdownPreviewsInSession.set(comparisonKey, next);
      setMarkdownPreviews(next);
    }
    const index = fileIndex.get(path);
    if (enabled && index != null && !isFileOpen(index)) setFileOpen(path, true);
  }, [comparisonKey, fileIndex, isFileOpen, markdownPreviews, setFileOpen]);

  const [target, setTarget] = useState<{
    path: string;
    line: { side: "L" | "R"; line: number } | null;
  } | null>(null);
  const pinned = useMemo(() => {
    const indices = new Set<number>();
    if (composing) {
      const index = fileIndex.get(composing.path);
      if (index != null) indices.add(index);
    }
    if (view === "guided" && guided.plan?.steps[guided.step]) {
      const index = fileIndex.get(guided.plan.steps[guided.step].path);
      if (index != null) indices.add(index);
    }
    if (target) {
      const index = fileIndex.get(target.path);
      if (index != null) indices.add(index);
    }
    return indices;
  }, [composing, fileIndex, guided.plan, guided.step, target, view]);
  const virtualizer = useVirtualizer({
    count: files.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      return estimateFileHeight(files[index], !isFileOpen(index), columns) + 32;
    },
    getItemKey: (index) => files[index]?.filename ?? index,
    overscan: 2,
    scrollMargin: listOffset,
    rangeExtractor: (range) =>
      [...new Set([
        ...defaultRangeExtractor(range),
        ...pinned,
        ...(restoreIndex == null ? [] : [restoreIndex]),
      ])].sort((a, b) => a - b),
    enabled: view === "files" || view === "guided",
  });
  const virtualItems = virtualizer.getVirtualItems();
  const fileView = view === "files" || view === "guided";
  const top = virtualizer.scrollOffset ?? 0;
  const currentItem = virtualItems.find((item) => item.end > top);
  const currentIndex = currentItem?.index ?? (top <= listOffset ? 0 : files.length - 1);
  const currentPath = files[currentIndex]?.filename ?? null;
  for (const item of virtualItems) {
    const file = files[item.index];
    if (file) measuredSizes.current.set(file.filename, item.size);
  }
  let geometryStart = listOffset;
  const fileGeometry = files.map((file, index) => {
    const size = measuredSizes.current.get(file.filename) ?? estimateFileHeight(file, !isFileOpen(index), columns) + 32;
    const geometry = { start: geometryStart, size, end: geometryStart + size };
    geometryStart += size;
    return geometry;
  });

  useLayoutEffect(() => {
    const list = listRef.current;
    const root = scrollRef.current;
    if (!list || !root || (view !== "files" && view !== "guided")) return;
    const measure = () => {
      const rr = root.getBoundingClientRect();
      setViewportWidth(root.clientWidth);
      setListOffset(list.getBoundingClientRect().top - rr.top + root.scrollTop);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    if (headerRef.current) observer.observe(headerRef.current);
    if (list.parentElement) observer.observe(list.parentElement);
    return () => observer.disconnect();
  }, [scrollRef, view, files.length]);
  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root || !reviewReady || restoredKey.current === viewportKey) return;
    if (restoreIndex != null && !listOffset) return;
    const frame = requestAnimationFrame(() => {
      const file = restoreIndex == null ? null :
        listRef.current?.querySelector<HTMLElement>(`[data-index="${restoreIndex}"]`);
      restoredKey.current = viewportKey;
      if (!file) {
        root.scrollTop = restoring?.top ?? 0;
        return;
      }
      const fileBounds = file.getBoundingClientRect();
      const offset = Math.max(0, Math.min(restoring?.offset ?? 0, fileBounds.height - 1));
      root.scrollTop += fileBounds.top - root.getBoundingClientRect().top + offset;
    });
    return () => cancelAnimationFrame(frame);
  }, [listOffset, restoreIndex, restoring?.offset, restoring?.top, reviewReady, scrollRef, viewportKey]);

  const readViewport = useCallback((root: HTMLDivElement): ReviewScroll | null => {
    const top = root.getBoundingClientRect().top;
    let position: ReviewScroll = { top: root.scrollTop };
    let ribbon: string | null = null;
    const list = listRef.current;
    if (fileView && list) {
      for (const item of list.children) {
        const bounds = item.getBoundingClientRect();
        if (bounds.top > top || bounds.bottom <= top) continue;
        const file = files[Number((item as HTMLElement).dataset.index)];
        if (!file) continue;
        position = { ...position, file: file.filename, offset: top - bounds.top };
        const section = item.querySelector("[data-file]");
        const heading = section?.firstElementChild;
        if (section && heading && heading.getBoundingClientRect().bottom <= top &&
            section.getBoundingClientRect().bottom > top) ribbon = file.filename;
        break;
      }
    }
    setRibbonPath(ribbon);
    // A scroll can happen before the virtual list renders its new range.
    // Keep the last file anchor rather than replacing it with an estimate.
    if (fileView && list && !position.file) {
      const bounds = list.getBoundingClientRect();
      if (bounds.top <= top && top < bounds.bottom) return null;
    }
    return position;
  }, [fileView, files]);

  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const frame = requestAnimationFrame(() => readViewport(root));
    return () => cancelAnimationFrame(frame);
  }, [currentPath, fileFolds, listOffset, readViewport, scrollRef, viewportKey, viewportWidth]);

  const rememberPosition = (root: HTMLDivElement) => {
    const position = readViewport(root);
    if (restoredKey.current !== viewportKey || !position) return;
    scrollPositionsInSession.set(scrollKey, position);
    if (!restoreSession) return;
    if (pendingWrite.current && (pendingWrite.current.key !== comparisonKey ||
        pendingWrite.current.view !== view)) flushPosition();
    pendingWrite.current = { key: comparisonKey, view, position };
    writeTimer.current ??= setTimeout(flushPosition, 150);
  };
  // Comments and reviews in one order, the one they happened in. A review
  // that only wrapped inline comments (no words, no decision) says nothing here.
  const timeline = useMemo(() => {
    const items: Array<
      | { kind: "comment"; at: string; c: S.IssueComment }
      | { kind: "review"; at: string; r: S.Review }
    > = [];
    for (const c of issueComments)
      if (hasWords(c.body)) items.push({ kind: "comment", at: c.created_at, c });
    for (const r of reviews)
      if (r.state !== "COMMENTED" || hasWords(r.body))
        items.push({ kind: "review", at: r.submitted_at ?? "", r });
    return items.sort((a, b) => a.at.localeCompare(b.at));
  }, [issueComments, reviews]);
  const threadsByPath = useMemo(() => groupByPath(threads), [threads]);
  const draftsByPath = useMemo(() => groupByPath(drafts), [drafts]);
  const stepsByPath = useMemo(() => {
    const grouped = new Map<string, Array<{ step: GuidedStep; index: number }>>();
    steps.forEach((step, index) => {
      const here = grouped.get(step.path) ?? [];
      here.push({ step, index });
      grouped.set(step.path, here);
    });
    return grouped;
  }, [steps]);
  const ctx: FileCtx = useMemo(() => ({
    prRef,
    headSha: pull.head.sha,
    baseSha: localBaseSha ?? pull.base.sha,
    localBranch,
    clone,
    onCommitPr,
    split,
    wrap,
    hideWhitespace,
    steps,
    threadsByPath,
    draftsByPath,
    stepsByPath,
    showGuided,
    provider,
    composing,
    setComposing,
    onDraft,
    onDraftChange,
    onDraftDiscard,
    onReply,
    onResolve,
    onStepJump,
    guided,
    stepActions,
    viewer,
    ops,
    viewed,
  }), [
    prRef, pull.head.sha, localBaseSha, pull.base.sha, localBranch, clone, onCommitPr,
    split, wrap, hideWhitespace, steps, threadsByPath, draftsByPath, stepsByPath,
    showGuided, provider, composing, setComposing, onDraft, onDraftChange, onDraftDiscard,
    onReply, onResolve, onStepJump, guided, stepActions, viewer, ops, viewed,
  ]);
  const marks: MapMark[] = useMemo(
    () => [
      ...threads
        .filter((t) => !t.resolved && t.line != null)
        .map((t) => ({
          id: lineId(fileAnchor(t.path), t.side?.[0] === "L" ? "L" : "R", t.line as number),
          path: t.path,
          side: (t.side?.[0] === "L" ? "L" : "R") as "L" | "R",
          line: t.line as number,
          kind: "thread" as const,
        })),
      ...drafts.map((d) => ({
        id: lineId(fileAnchor(d.path), d.side, d.line),
        path: d.path,
        side: d.side,
        line: d.line,
        kind: "draft" as const,
      })),
    ],
    [drafts, threads],
  );
  const positionOf = useCallback(
    (path: string, side?: "L" | "R", line?: number) => {
      const index = fileIndex.get(path);
      if (index == null) return null;
      const measurement = fileGeometry[index];
      if (!measurement) return null;
      if (side == null || line == null) return measurement.start;
      return measurement.start + measurement.size * lineFraction(files[index], side, line);
    },
    [fileGeometry, fileIndex, files],
  );
  const reveal = useCallback(
    (
      path: string,
      side?: "L" | "R",
      line?: number,
      align: "start" | "center" = "start",
      onReveal?: () => void,
    ) => {
      const index = fileIndex.get(path);
      if (index == null) return;
      const request = { path, line: side != null && line != null ? { side, line } : null };
      setTarget(request);
      const clearTarget = () => setTarget((current) => current === request ? null : current);
      if (side != null && line != null) {
        setMarkdownPreview(path, false);
        if (!isFileOpen(index)) setFileOpen(path, true);
      }
      virtualizer.scrollToIndex(index, { align });
      let attempts = 0;
      const finish = () => {
        const id =
          side != null && line != null ? lineId(fileAnchor(path), side, line) : fileAnchor(path);
        const element = document.getElementById(id);
        if (element) {
          element.scrollIntoView({ block: align });
          onReveal?.();
          requestAnimationFrame(clearTarget);
          return;
        }
        if (attempts++ < 12) requestAnimationFrame(finish);
        else clearTarget();
      };
      requestAnimationFrame(finish);
    },
    [fileIndex, isFileOpen, setFileOpen, setMarkdownPreview, virtualizer],
  );
  const toggleViewed = useCallback((path: string) => {
    const index = fileIndex.get(path);
    if (index == null) return;
    const mark = !viewed.has(path);
    if (mark && composing?.path === path) return;
    setFileOpen(path, !mark && files[index].status !== "removed", mark);
    if (mark) {
      const next = files.find((file, i) => i > index && !viewed.has(file.filename));
      requestAnimationFrame(() => reveal(next?.filename ?? path));
    }
  }, [composing?.path, fileIndex, files, reveal, setFileOpen, viewed]);

  const stepVirtualHunk = useCallback(
    (direction: number) => {
      const root = scrollRef.current;
      if (!root) return;
      const at = root.scrollTop + 44;
      const hunks = files.flatMap((file) =>
        hunkStarts(file).map((hit) => ({
          hit,
          top: positionOf(hit.path, hit.side, hit.line) ?? 0,
        })),
      );
      const target =
        direction > 0
          ? hunks.find((hunk) => hunk.top > at + 4)
          : [...hunks].reverse().find((hunk) => hunk.top < at - 4);
      if (target) reveal(target.hit.path, target.hit.side, target.hit.line, "start");
    },
    [files, positionOf, reveal, scrollRef],
  );
  useLayoutEffect(() => {
    navigationRef.current = {
      jumpToFile: (path, align = "start") => reveal(path, undefined, undefined, align),
      jumpToLine: (path, side, line, onReveal) => reveal(path, side, line, "center", onReveal),
      positionOf,
      stepHunk: stepVirtualHunk,
      toggleViewed,
    };
    return () => {
      navigationRef.current = null;
    };
  }, [navigationRef, positionOf, reveal, stepVirtualHunk, toggleViewed]);

  useEffect(() => {
    if (fileView) onCurrentFile(currentPath);
  }, [currentPath, fileView, onCurrentFile]);

  const jumpToSide = (path: string, side: "L" | "R", line: number) => {
    onShowFiles();
    requestAnimationFrame(() => reveal(path, side, line, "center"));
  };
  const jumpToLine = (path: string, line: number) => jumpToSide(path, "R", line);

  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !fileView || !autoMarkViewedOnScroll) return;

    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const top = root.scrollTop + 8;
        const bottom = top + root.clientHeight;
        for (const item of virtualizer.getVirtualItems()) {
          const path = files[item.index]?.filename;
          if (path && item.start < top && item.end <= bottom &&
              !viewed.has(path) && composing?.path !== path && isFileOpen(item.index)) {
            // Preserve the open diff when marking it through scrolling.
            setFileOpen(path, true, true);
          }
        }
      });
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [autoMarkViewedOnScroll, composing?.path, fileView, files, isFileOpen,
      scrollRef, setFileOpen, viewed, virtualizer]);

  const jumpToHit = useCallback(
    (hit: DiffHit) => reveal(hit.path, hit.side, hit.line, "center"),
    [reveal],
  );
  const mapBlocks = fileGeometry.map((item, index) => ({
    path: files[index]?.filename ?? "",
    top: item.start,
    height: item.size,
  }));
  return (
    <TabsPanel value={view} keepMounted className="relative flex h-full min-w-0 flex-1 flex-col">
      {(view === "files" || view === "guided") && findOpen ? (
        <FindBar scrollRef={scrollRef} files={files} onJump={jumpToHit} onClose={onFindClose} />
      ) : null}
      <Definitions clone={clone} root={scrollRef} onOpenFile={onOpenFile} />
      {view === "guided" && tourOn ? (
        <TourCard
          g={guided}
          onPrev={() => {
            const i = guided.nextIndex(guided.step, -1);
            if (i != null) onStepJump(i);
          }}
          onNext={() => {
            const i = guided.nextIndex(guided.step, 1);
            if (i != null) onStepJump(i);
          }}
          onLeave={onLeaveTour}
        />
      ) : null}
      {view === "files" || view === "guided" ? (
        <Minimap
          scrollRef={scrollRef}
          paths={files.map((f) => f.filename)}
          viewed={viewed}
          marks={marks}
          blocks={mapBlocks}
          positionOf={positionOf}
        />
      ) : null}
      {fileView && ribbonPath && ribbonIndex != null ? (
        <header
          aria-label="Current file"
          className="flex h-9 shrink-0 items-center gap-3 border-b border-hair bg-desk px-4"
        >
          {files[ribbonIndex].status !== "removed" || files[ribbonIndex].patch ? (
            <FileCollapseToggle
              open={isFileOpen(ribbonIndex)}
              disabled={composing?.path === ribbonPath}
              onToggle={() => {
                const open = !isFileOpen(ribbonIndex);
                setFileOpen(ribbonPath, open);
                if (!open) requestAnimationFrame(() => reveal(ribbonPath));
              }}
            />
          ) : null}
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <span className="mono min-w-0 truncate text-[12.5px] text-ink" title={ribbonPath}>
              {ribbonPath}
            </span>
            <CopyFilePathButton path={ribbonPath} />
          </div>
          {canPreviewMarkdown(files[ribbonIndex]) ? (
            <MarkdownPreviewToggle
              active={isFileOpen(ribbonIndex) && markdownPreviews.has(ribbonPath)}
              disabled={composing?.path === ribbonPath}
              onToggle={() => {
                setMarkdownPreview(ribbonPath, !(isFileOpen(ribbonIndex) && markdownPreviews.has(ribbonPath)));
                requestAnimationFrame(() => reveal(ribbonPath));
              }}
            />
          ) : null}
          <ViewedToggle
            viewed={viewed.has(ribbonPath)}
            disabled={!viewed.has(ribbonPath) && composing?.path === ribbonPath}
            onToggle={() => toggleViewed(ribbonPath)}
          />
        </header>
      ) : null}
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const root = event.currentTarget;
          if (captureFrame.current != null) cancelAnimationFrame(captureFrame.current);
          captureFrame.current = requestAnimationFrame(() => {
            captureFrame.current = undefined;
            rememberPosition(root);
          });
        }}
        data-review-scroll
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-page scrollbar-thin"
      >
        <div ref={headerRef}>{header}</div>
        <div
          className={cn(
            "mx-auto px-8 pt-6 pb-24",
            (view === "files" || view === "guided") && "min-h-full",
            view === "files" || view === "guided" || view === "discussion" || view === "commits"
              ? "max-w-none"
              : view === "overview"
                ? "max-w-none"
                : "max-w-[820px]",
          )}
        >
          <div hidden={view !== "overview" && view !== "files" && view !== "guided"}>
            {sinceReview ? (
              <div className="mb-5 rounded-lg bg-sink px-4 py-3 text-[13px]">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink">
                  <span>
                    Since your review at{" "}
                    <span className="mono text-ink-2">{sinceReview.sha.slice(0, 7)}</span>
                    <span className="tnum text-ink-3">
                      {" "}
                      · {sinceReview.commits} commit{sinceReview.commits === 1 ? "" : "s"}
                      {sinceReview.files != null
                        ? ` · ${sinceReview.files} file${sinceReview.files === 1 ? "" : "s"} changed`
                        : ""}
                    </span>
                  </span>
                  <span
                    role="radiogroup"
                    aria-label="What to read"
                    className="ml-auto flex gap-0.5"
                  >
                    {(
                      [
                        [true, "Only what changed"],
                        [false, "Everything"],
                      ] as const
                    ).map(([v, label]) => (
                      <button
                        key={label}
                        type="button"
                        role="radio"
                        aria-checked={sinceReview.onlyChanged === v}
                        onClick={() => sinceReview.setOnlyChanged(v)}
                        className={cn(
                          "h-6 rounded-md px-2 text-[12px]",
                          sinceReview.onlyChanged === v
                            ? "bg-raise text-ink"
                            : "text-ink-3 hover:bg-raise/50 hover:text-ink-2",
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </span>
                </p>
              </div>
            ) : null}
            {replies.length ? (
              <div className="mb-5 rounded-lg bg-sink px-4 py-3 text-[13px]">
                <p className="text-ink">
                  {replies.length === 1
                    ? "A reply is waiting for you"
                    : `${replies.length} replies are waiting for you`}
                </p>
                <ul className="mt-1.5 grid gap-1">
                  {replies.map((t) => {
                    const last = t.comments[t.comments.length - 1];
                    const side: "L" | "R" = t.side?.[0] === "L" ? "L" : "R";
                    return (
                      <li key={t.key}>
                        <button
                          type="button"
                          onClick={() => jumpToSide(t.path, side, t.line as number)}
                          className="text-left text-[12.5px] text-ink-2 hover:text-ink"
                        >
                          <span className="font-medium text-ink">{last.user.login}</span> in{" "}
                          <span className="mono">
                            {t.path.split("/").pop()}:{t.line}
                          </span>
                          <span className="text-ink-3"> · {last.body.slice(0, 90)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
            {since ? (
              <div className="mb-5 rounded-lg bg-sink px-4 py-3 text-[13px]">
                <p className="text-ink">
                  {since.forced
                    ? "Force-pushed since you last looked"
                    : `${since.commits.length} commit${since.commits.length === 1 ? "" : "s"} since you last looked`}
                  {since.seenAt ? <span className="text-ink-3"> · {ago(since.seenAt)}</span> : null}
                  <span className="text-ink-3"> · read marks reset</span>
                </p>
                {!since.forced && since.commits.length ? (
                  <ol className="mt-1.5 grid gap-0.5">
                    {since.commits.map((c) => (
                      <li
                        key={c.sha}
                        className="grid grid-cols-[64px_minmax(0,1fr)] gap-3 text-[12.5px]"
                      >
                        <span className="mono text-ink-3">{c.sha.slice(0, 7)}</span>
                        <span className="truncate text-ink-2">
                          {c.commit.message.split("\n")[0]}
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </div>
            ) : null}
            {view === "guided" && showGuided ? (
              <GuidedBanner
                g={guided}
                provider={provider}
                onJump={onStepJump}
                onDraftAll={onDraftTour}
              />
            ) : null}
          </div>
          <div hidden={view !== "overview"}>
            <ReviewBriefing
              pull={pull}
              files={files}
              plan={guided.plan}
              planRunning={guided.running}
              reach={briefingReach}
              reviews={reviews}
              viewerLogin={viewer?.login ?? null}
              viewed={viewed}
              threads={threads}
              drafts={drafts}
              checks={checks}
              onGenerate={onOpenBriefing}
              onJumpStep={onStepJump}
              onJumpFile={onJumpFile}
              onFinish={onFinishReview}
            />
            {!localBranch ? <>
            <h2 className="mt-9 mb-5 text-[15px] font-medium">About this change</h2>
            <EditableBody body={pull.body} canEdit={canEdit} onSave={onEditBody}>
              <Markdown>{pull.body}</Markdown>
            </EditableBody>
            <div className="mt-1.5 max-w-[760px]">
              <Reactions
                target="issue"
                owner={prRef.owner}
                repo={prRef.repo}
                id={pull.number}
                me={ops.me}
              />
            </div>
            </> : null}
          </div>
          <div hidden={view !== "discussion"}>
            <div className="grid w-full gap-4">
              {timeline.map((t) =>
                t.kind === "comment" ? (
                  <CommentView key={`c${t.c.id}`} kind="issue" comment={t.c} ops={ops} />
                ) : (
                  <ReviewCard key={`r${t.r.id}`} review={t.r} />
                ),
              )}
              <div className="pl-7">
                <Composer
                  placeholder="Say something to the whole pull request…"
                  submitLabel="Comment"
                  onSubmit={onComment}
                  secondaryLabel="Close pull request"
                  onSecondary={onClosePull}
                  autoFocus={false}
                />
              </div>
            </div>
          </div>
          <div hidden={view !== "commits"}>
            <CommitList commits={commits} />
          </div>
          <div hidden={view !== "checks"}>
            <ChecksSection
              prRef={prRef}
              runs={checks?.check_runs}
              error={checksError}
              refreshing={checksRefreshing}
              onRetry={onRetryChecks}
              onJump={jumpToLine}
              expanded
            />
          </div>

          <div hidden={view !== "files" && view !== "guided"}>
            <div
              ref={listRef}
              className="relative min-w-0"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualItems.map((item) => {
                const f = files[item.index];
                const reason = reasons[item.index];
                const open = isFileOpen(item.index);
                return (
                  <div
                    key={item.key}
                    data-index={item.index}
                    ref={virtualizer.measureElement}
                    className="absolute top-0 left-0 w-full pb-8"
                    style={{ transform: `translateY(${item.start - listOffset}px)` }}
                  >
                    {headingFor?.(f.filename)}
                    <FileSection
                      f={f}
                      reason={reason}
                      ctx={ctx}
                      open={open}
                      onOpenChange={setFileOpen}
                      onToggleViewed={toggleViewed}
                      markdown={markdownPreviews.has(f.filename)}
                      onMarkdownChange={setMarkdownPreview}
                      scrollRef={scrollRef}
                      targetLine={target?.path === f.filename ? target.line : null}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </TabsPanel>
  );
}

const ago = (iso: string) => {
  const a = age(iso);
  return a === "now" ? "just now" : `${a} ago`;
};

/** A body with something to read once HTML comments (a bot's markers) are gone. */
const hasWords = (body: string | null | undefined) =>
  !!body && body.replace(/<!--[\s\S]*?-->/g, "").trim().length > 0;

function groupByPath<T extends { readonly path: string }>(items: ReadonlyArray<T>) {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    const here = grouped.get(item.path) ?? [];
    here.push(item);
    grouped.set(item.path, here);
  }
  return grouped;
}

const REVIEW_WORD: Record<string, string> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "requested changes",
  COMMENTED: "commented",
  DISMISSED: "review dismissed",
  PENDING: "pending",
};

/** One review in the conversation: who decided what, and the words that came with it. */
function ReviewCard({ review }: { review: S.Review }) {
  const word = REVIEW_WORD[review.state] ?? review.state.toLowerCase();
  return (
    <div className="grid gap-1.5">
      <Byline user={review.user} when={review.submitted_at ?? ""}>
        <span
          className={cn(
            "rounded-[3px] px-1.5 py-px text-[11px]",
            review.state === "APPROVED"
              ? "bg-add/15 text-add"
              : review.state === "CHANGES_REQUESTED"
                ? "bg-del/15 text-del"
                : "bg-raise text-ink-2",
          )}
        >
          {word}
        </span>
      </Byline>
      {hasWords(review.body) ? (
        <div className="pl-7">
          <Markdown>{review.body}</Markdown>
        </div>
      ) : null}
    </div>
  );
}

function CommitList({ commits }: { commits: ReadonlyArray<S.Commit> }) {
  return (
    <section className="mt-6 border-t border-hair pt-5">
      <header>
        <h2 className="text-[15px] font-medium text-ink">
          {commits.length} commit{commits.length === 1 ? "" : "s"}
        </h2>
        <p className="mt-1 text-[12.5px] text-ink-3">The history this pull request adds.</p>
      </header>
      <ol className="mt-5 divide-y divide-hair border-y border-hair">
        {commits.map((c) => {
          const [subject, ...body] = c.commit.message.split("\n");
          const author = c.author?.login ?? c.commit.author?.name ?? "Unknown author";
          return (
            <li key={c.sha} className="group grid grid-cols-[24px_minmax(0,1fr)_auto] gap-3 py-3">
              {c.author?.avatar_url ? (
                <img
                  src={c.author.avatar_url}
                  alt=""
                  className="mt-0.5 size-6 rounded-full bg-raise"
                  draggable={false}
                />
              ) : (
                <span className="mt-0.5 grid size-6 place-items-center rounded-full bg-raise text-[10px] text-ink-3">
                  {author.slice(0, 1).toUpperCase()}
                </span>
              )}
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-ink">{subject}</p>
                {body.join("\n").trim() ? (
                  <p className="mt-1 line-clamp-2 whitespace-pre-line text-[12px] leading-[1.45] text-ink-3">
                    {body.join("\n").trim()}
                  </p>
                ) : null}
                <p className="mt-1 text-[11.5px] text-ink-3">
                  <span className="text-ink-2">{author}</span>
                  {c.commit.author?.date ? (
                    <span className="tnum"> · {age(c.commit.author.date)}</span>
                  ) : null}
                </p>
              </div>
              <div className="flex items-start gap-1">
                <button
                  type="button"
                  onClick={() =>
                    navigator.clipboard
                      .writeText(c.sha)
                      .then(() => toast.say("Commit SHA copied", c.sha))
                      .catch(() => toast.fail("Couldn’t copy it"))
                  }
                  className="mono h-7 rounded-md px-2 text-[11.5px] text-ink-3 hover:bg-raise hover:text-ink"
                  title="Copy the full SHA"
                >
                  {c.sha.slice(0, 7)}
                </button>
                {c.html_url ? (
                  <button
                    type="button"
                    onClick={() => safeOpenUrl(c.html_url as string)}
                    className="grid size-7 place-items-center rounded-md text-ink-3 opacity-0 hover:bg-raise hover:text-ink group-hover:opacity-100 focus-visible:opacity-100"
                    aria-label={`Open commit ${c.sha.slice(0, 7)} on GitHub`}
                  >
                    <ExternalLink className="size-3.5" strokeWidth={1.75} />
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export const fileAnchor = (path: string) => `f-${path.replace(/[^a-z0-9]+/gi, "-")}`;

interface FileCtx {
  readonly prRef: PrRef;
  readonly localBranch: boolean;
  readonly headSha: string;
  readonly baseSha: string;
  readonly clone: string | null;
  readonly onCommitPr?: (number: number) => void;
  readonly split: boolean;
  readonly wrap: boolean;
  readonly hideWhitespace: boolean;
  readonly steps: ReadonlyArray<GuidedStep>;
  readonly threadsByPath: ReadonlyMap<string, ReadonlyArray<Thread>>;
  readonly draftsByPath: ReadonlyMap<string, ReadonlyArray<Draft>>;
  readonly stepsByPath: ReadonlyMap<string, ReadonlyArray<{ step: GuidedStep; index: number }>>;
  readonly showGuided: boolean;
  readonly provider: string;
  readonly composing: Composing | null;
  readonly setComposing: (c: Composing | null) => void;
  readonly onDraft: (d: Omit<Draft, "key">) => void;
  readonly onDraftChange: (key: string, body: string) => void;
  readonly onDraftDiscard: (key: string) => void;
  readonly onReply: (thread: Thread, body: string) => Promise<void>;
  readonly onResolve: (thread: Thread, resolve: boolean) => Promise<void>;
  readonly onStepJump: (i: number) => void;
  readonly guided: Guided;
  readonly stepActions: StepActions;
  readonly viewer: S.Viewer | null;
  readonly ops: CommentOps;
  readonly viewed: ReadonlySet<string>;
}

/**
 * One file in the read: its header, its diff, and under each line whatever is
 * about that line. Generated files start folded; the whole file at the head
 * is fetched only once someone unfolds a gap.
 */
const FileSection = memo(function FileSection({
  f,
  reason,
  ctx,
  open,
  onOpenChange,
  onToggleViewed,
  markdown,
  onMarkdownChange,
  scrollRef,
  targetLine,
}: {
  f: S.PullFile;
  reason: ReturnType<typeof classify>;
  ctx: FileCtx;
  open: boolean;
  onOpenChange: (path: string, open: boolean) => void;
  onToggleViewed: (path: string) => void;
  markdown: boolean;
  onMarkdownChange: (path: string, enabled: boolean) => void;
  scrollRef: React.RefObject<HTMLDivElement>;
  targetLine: { side: "L" | "R"; line: number } | null;
}) {
  const deleted = f.status === "removed";
  const showMarkdown = open && markdown && canPreviewMarkdown(f);
  const repo = `${ctx.prRef.owner}/${ctx.prRef.repo}`;
  const encodedPath = f.filename.split("/").map(encodeURIComponent).join("/");
  const permalink = githubWebUrl(
    `${repo}/blob/${deleted ? ctx.baseSha : ctx.headSha}/${encodedPath}`,
  );
  const rawUrl = githubWebUrl(`${repo}/raw/${ctx.headSha}/${encodedPath}`);
  const [wantFull, setWantFull] = useState(false);
  const [seed, setSeed] = useState<string | null>(null);
  const full = useEffectQuery(
    ["file-content", ctx.localBranch ? ctx.clone : `${ctx.prRef.owner}/${ctx.prRef.repo}`, ctx.headSha, f.filename],
    ctx.localBranch
      ? Effect.flatMap(Git, (g) => g.branchReviewFile(ctx.clone ?? "", ctx.headSha, f.filename))
      : Effect.flatMap(GitHub, (g) => g.fileContent(ctx.prRef.owner, ctx.prRef.repo, f.filename, ctx.headSha)),
    { enabled: wantFull || showMarkdown, staleTime: Number.POSITIVE_INFINITY, retry: false },
  );
  const fullText = !wantFull ? undefined : full.isError ? null : full.data;
  const ts = ctx.threadsByPath.get(f.filename) ?? [];
  const ds = ctx.draftsByPath.get(f.filename) ?? [];
  const stepsHere = ctx.showGuided ? (ctx.stepsByPath.get(f.filename) ?? []) : [];
  const read = ctx.viewed.has(f.filename);
  const under = (side: "L" | "R", line: number): ReactNode => {
    const here = ts.filter((t) => t.line === line && (t.side ? t.side[0] === side : side === "R"));
    const dh = ds.filter((d) => d.line === line && d.side === side);
    const stepHere = side === "R" ? stepsHere.find(({ step }) => step.line === line) : undefined;
    const stepIdx = stepHere?.index ?? -1;
    const step = stepIdx >= 0 && !ctx.guided.isDismissed(stepIdx) ? (stepHere?.step ?? null) : null;
    const c = ctx.composing;
    const isComposing = c && c.path === f.filename && c.side === side && c.line === line;
    if (!here.length && !dh.length && !isComposing && !step) return null;
    return (
      <div className="grid max-w-[760px] grid-cols-1 gap-2">
        {step ? (
          <StepCard
            g={ctx.guided}
            step={step}
            index={stepIdx}
            total={ctx.steps.length}
            actions={ctx.stepActions}
          />
        ) : null}
        {here.map((t) => (
          <ThreadView
            key={t.key}
            thread={t}
            ops={ctx.ops}
            onReply={(b) => ctx.onReply(t, b)}
            onResolve={(r) => ctx.onResolve(t, r)}
          />
        ))}
        {dh.map((d) => (
          <DraftView
            key={d.key}
            draft={d}
            me={ctx.viewer}
            onChange={(b) => ctx.onDraftChange(d.key, b)}
            onDiscard={() => ctx.onDraftDiscard(d.key)}
          />
        ))}
        {isComposing ? (
          <div className="rounded-lg border border-edge bg-card p-3">
            <p className="mb-1.5 text-[11.5px] text-ink-3">
              {c.startLine != null ? (
                <>
                  Lines{" "}
                  <span className="tnum text-ink-2">
                    {c.startLine}–{line}
                  </span>
                </>
              ) : (
                <>
                  Line <span className="tnum text-ink-2">{line}</span>
                </>
              )}{" "}
              · drag a + for a range, ⇧-click a + to stretch it
              {side === "R" ? (
                <>
                  {" · "}
                  <button
                    type="button"
                    onClick={() => {
                      const text = linesText(f.patch, "R", c.startLine ?? line, line);
                      if (text != null) setSeed(`\`\`\`suggestion\n${text}\n\`\`\`\n`);
                    }}
                    className="text-ink-2 underline decoration-ink-3 underline-offset-2 hover:text-ink"
                  >
                    suggest a change
                  </button>
                </>
              ) : null}
            </p>
            <Composer
              key={seed ?? "plain"}
              initial={seed ?? ""}
              placeholder={ctx.localBranch ? "Write an inline draft." : "Say it plainly. It goes up with your review."}
              submitLabel="Add to review"
              onSubmit={(b) => {
                ctx.onDraft({ path: f.filename, side, line, startLine: c.startLine, body: b });
                ctx.setComposing(null);
                setSeed(null);
              }}
              onCancel={() => {
                ctx.setComposing(null);
                setSeed(null);
              }}
            />
          </div>
        ) : null}
      </div>
    );
  };
  return (
    <section
      id={fileAnchor(f.filename)}
      data-file={f.filename}
      className="min-w-0 border-t border-hair pt-1"
    >
      <header className="group/file flex h-9 items-center gap-3 bg-page px-1">
        {!deleted || f.patch ? (
          <FileCollapseToggle
            open={open}
            disabled={ctx.composing?.path === f.filename}
            onToggle={() => onOpenChange(f.filename, !open)}
          />
        ) : null}
        <span className="mono min-w-0 flex-1 truncate text-[12.5px] text-ink">{f.filename}</span>
        {f.previous_filename ? (
          <span className="mono truncate text-[11px] text-ink-3">was {f.previous_filename}</span>
        ) : null}
        <span className="flex items-center gap-0.5 opacity-0 focus-within:opacity-100 group-hover/file:opacity-100">
          <CopyFilePathButton path={f.filename} />
          {!ctx.localBranch ? <>
          <IconButton
            size={6}
            label="Copy a permalink at this commit"
            onClick={() => copyFileDetail(permalink, "Permalink copied")}
          >
            <Link2 className="size-3.5" strokeWidth={1.75} />
          </IconButton>
          <IconButton size={6} label="Open on GitHub" onClick={() => safeOpenUrl(permalink)}>
            <ExternalLink className="size-3.5" strokeWidth={1.75} />
          </IconButton>
          </> : null}
        </span>
        <span className="tnum text-[11px]">
          {f.additions ? <span className="text-add">+{f.additions}</span> : null}{" "}
          {f.deletions ? <span className="text-del">−{f.deletions}</span> : null}
        </span>
        {canPreviewMarkdown(f) ? (
          <MarkdownPreviewToggle
            active={showMarkdown}
            disabled={ctx.composing?.path === f.filename}
            onToggle={() => onMarkdownChange(f.filename, !showMarkdown)}
          />
        ) : null}
        <ViewedToggle viewed={read} disabled={!read && ctx.composing?.path === f.filename} onToggle={() => onToggleViewed(f.filename)} />
      </header>
      {deleted && (!open || !f.patch) ? (
        <p className="px-3 py-2 text-[12.5px] text-ink-3">This file was deleted.</p>
      ) : showMarkdown ? (
        <div aria-label="Rendered Markdown" role="region" className="border-y border-hair px-6 py-5">
          {full.isError ? (
            <div className="flex items-center gap-3 text-[13px] text-ink-2">
              <span>Couldn’t load this Markdown file.</span>
              <button type="button" className="underline" onClick={() => void full.refetch()}>Retry</button>
            </div>
          ) : full.data == null ? (
            <p role="status" className="text-[13px] text-ink-2">Loading Markdown…</p>
          ) : full.data.trim() ? (
            <Markdown renderMermaid className="mx-auto max-w-[920px]" resolveUrl={ctx.prRef.owner === "local" ? undefined : (url, key) => {
              if (!url || /^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
              try {
                return new URL(url, key === "src" ? rawUrl : permalink).href;
              } catch {
                return "";
              }
            }}>
              {full.data}
            </Markdown>
          ) : (
            <p className="text-[13px] text-ink-2">This Markdown file is empty.</p>
          )}
        </div>
      ) : open ? (
        <Diff
          filename={f.filename}
          patch={f.patch}
          split={ctx.split}
          wrap={ctx.wrap}
          hideWhitespace={ctx.hideWhitespace}
          under={under}
          idPrefix={fileAnchor(f.filename)}
          selection={
            ctx.composing && ctx.composing.path === f.filename
              ? {
                  side: ctx.composing.side,
                  start: ctx.composing.startLine ?? ctx.composing.line,
                  end: ctx.composing.line,
                }
              : null
          }
          onComment={(side, line, o) => {
            const c = ctx.composing;
            if (o?.extend && c && c.path === f.filename && c.side === side) {
              const a = Math.min(c.startLine ?? c.line, line);
              const b = Math.max(c.startLine ?? c.line, line);
              ctx.setComposing({
                path: f.filename,
                side,
                line: b,
                startLine: a !== b ? a : undefined,
              });
              return;
            }
            ctx.setComposing({ path: f.filename, side, line, startLine: o?.start });
          }}
          fullText={fullText}
          scrollRef={scrollRef}
          targetLine={targetLine}
          onNeedFullText={deleted ? undefined : () => setWantFull(true)}
          aside={
            ctx.clone
              ? (hunk) => (
                  <BlameLine
                    clone={ctx.clone as string}
                    file={f.previous_filename ?? f.filename}
                    hunk={hunk}
                    rev={ctx.baseSha}
                    onCommit={ctx.onCommitPr}
                  />
                )
              : undefined
          }
        />
      ) : read ? null : (
        <button
          type="button"
          onClick={() => onOpenChange(f.filename, true)}
          className="flex h-9 w-full items-center gap-2 px-3 text-left text-[12.5px] text-ink-3 hover:text-ink"
        >
          {reason ? FOLD_WHY[reason] : "Folded"} — {f.changes} line{f.changes === 1 ? "" : "s"}{" "}
          changed.
          <span className="text-ink-2">Show diff</span>
        </button>
      )}
    </section>
  );
});

function canPreviewMarkdown(file: S.PullFile): boolean {
  return file.status !== "removed" && detectLanguage(file.filename) === "markdown";
}

function copyFileDetail(text: string, message: string) {
  void copyPlainText(text)
    .then(() => toast.say(message))
    .catch((error) => toast.fail("Couldn’t copy it", error));
}

function CopyFilePathButton({ path }: { path: string }) {
  return (
    <IconButton
      size={6}
      label="Copy the path"
      className="shrink-0"
      onClick={() => copyFileDetail(path, "Path copied")}
    >
      <Copy className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
    </IconButton>
  );
}

function MarkdownPreviewToggle({ active, disabled, onToggle }: {
  active: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <IconButton
      label={active ? "Show source diff" : "Show rendered Markdown"}
      pressed={active}
      disabled={disabled}
      onClick={onToggle}
    >
      <BookOpen className="size-3.5" aria-hidden="true" />
    </IconButton>
  );
}

function FileCollapseToggle({
  open,
  disabled,
  onToggle,
}: {
  open: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const label = open ? "Collapse file" : "Expand file";
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={open}
      disabled={disabled}
      title={disabled ? "Finish the open comment before collapsing this file" : label}
      onClick={onToggle}
      className="grid size-6 shrink-0 place-items-center rounded-md text-ink-2 hover:bg-raise hover:text-ink disabled:opacity-50"
    >
      <ChevronRight className={cn("size-4", open && "rotate-90")} aria-hidden="true" />
    </button>
  );
}

function ViewedToggle({
  viewed,
  disabled,
  onToggle,
}: {
  viewed: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={viewed ? "Viewed: mark as not viewed" : "Mark file as viewed"}
      aria-pressed={viewed}
      disabled={disabled}
      title={disabled ? "Finish the open comment before marking this file viewed" : undefined}
      onClick={onToggle}
      className="file-viewed-toggle shrink-0 disabled:opacity-50"
    >
      <Check className="size-3.5" strokeWidth={2} />
      {viewed ? "Viewed" : "Mark viewed"}
    </button>
  );
}

/** Why a file starts folded, in a few words. */
const FOLD_WHY: Record<keyof typeof HIDE_LABEL, string> = {
  lockfile: "A lockfile",
  generated: "Generated code",
  snapshot: "A snapshot",
  rename: "A rename, nothing inside changed",
  "format-only": "Only formatting changed",
  "comment-only": "Only comments changed",
  empty: "Nothing changed inside",
};
