import { run } from "@/effect/runtime";
import type * as S from "@/effect/schema";
import { AppSettings } from "@/effect/services/AppSettings";
import { prefsStore, readAheadEnabled, usePrefs } from "@/effect/services/Prefs";
import type { Ranked } from "@/effect/services/Triage";
import { prContext, startBackground, summaryPrompt } from "@/features/pr/ai";
import { prefetchPull, pullKey } from "@/features/pr/model";
import { getSummary, saveSummary } from "@/features/pr/plans-store";
import { reviewInstructions, selectReviewSkills } from "@/lib/review-skills";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import { useEffect } from "react";

/**
 * The app reads ahead of you: the first pull requests of the queue get their
 * detail and files into the cache, and the model writes one paragraph about
 * each, one at a time, so a peek or an open finds it already there.
 */
const queue: Array<{ id: string; manual: boolean }> = [];
let busy = false;
let active: string | null = null;
const MAX_QUEUE = 20;

function enqueue(id: string, manual = false) {
  if (active === id) return;
  const index = queue.findIndex((item) => item.id === id);
  if (index >= 0) {
    if (!manual) return;
    queue.splice(index, 1);
  }
  if (manual) queue.unshift({ id, manual });
  else queue.push({ id, manual });
  if (queue.length > MAX_QUEUE) queue.pop();
}

async function next(qc: QueryClient) {
  if (busy) return;
  const item = queue.shift();
  if (!item) return;
  const { id, manual } = item;
  active = id;
  busy = true;
  try {
    if (!manual && !readAheadEnabled(prefsStore.get().ai)) return;
    const m = id.match(/^([^/]+)\/([^#]+)#(\d+)$/);
    if (!m) return;
    const ref = { owner: m[1], repo: m[2], number: Number(m[3]) };
    await prefetchPull(qc, ref);
    const pull = qc.getQueryData<S.PullDetail>(pullKey(ref, "detail"));
    const files = qc.getQueryData<ReadonlyArray<S.PullFile>>(pullKey(ref, "files"));
    const prefs = prefsStore.get();
    if (!pull || !files || (!manual && !readAheadEnabled(prefs.ai))) return;
    const key = `${ref.owner}/${ref.repo}#${ref.number}`;
    if (getSummary(key)?.headSha === pull.head.sha) return;
    if (!manual) {
      const available = await run(
        Effect.flatMap(AppSettings, (a) => a.aiAvailable(prefs.ai.provider)),
      ).catch(() => false);
      const current = prefsStore.get().ai;
      if (
        !available ||
        !readAheadEnabled(current) ||
        current.prereadConsent !== prefs.ai.prereadConsent
      )
        return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve();
      };
      // Release the queue if a provider never sends a final event.
      const timeout = setTimeout(finish, 4 * 60_000);
      startBackground(
        `summary:${key}`,
        summaryPrompt(prContext(pull, files, ref), {
          instructions: reviewInstructions(
            prefs.ai.instructions,
            selectReviewSkills(
              prefs.reviewSkills,
              `${ref.owner}/${ref.repo}`,
              files.map(({ filename }) => filename),
            ),
          ),
          hasClone: false,
        }),
        null,
        manual ? "Summarizing pull request" : "Reading ahead",
        (text) => {
          if (text.trim()) saveSummary(key, text.trim(), pull.head.sha);
        },
        undefined,
        manual ? undefined : prefs.ai.prereadConsent,
      ).then(finish, finish);
    });
  } finally {
    active = null;
    busy = false;
    void next(qc);
  }
}

export function queuePrereads(qc: QueryClient, ids: ReadonlyArray<string>) {
  if (!readAheadEnabled(prefsStore.get().ai)) return;
  for (const id of ids) enqueue(id);
  void next(qc);
}

/** Queue the first few pull requests of a list. Harmless to call again: nothing is read twice. */
export function usePreread(items: ReadonlyArray<Ranked>, count = 3) {
  const qc = useQueryClient();
  const consent = usePrefs((p) => (readAheadEnabled(p.ai) ? p.ai.prereadConsent : ""));
  const ids = items
    .filter((i) => i.kind === "pr" && i.owner && i.repoName && i.number)
    .slice(0, count)
    .map((i) => `${i.owner}/${i.repoName}#${i.number}`)
    .join(",");
  useEffect(() => {
    if (consent && ids) queuePrereads(qc, ids.split(","));
  }, [ids, consent, qc]);
}

/** Read one pull request now, ahead of the queue. */
export function prereadNow(qc: QueryClient, id: string) {
  enqueue(id, true);
  void next(qc);
}
