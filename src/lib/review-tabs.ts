import { fromLocalId } from "./local-id";

export interface ReviewTab {
  readonly key: string;
  readonly href: string;
  readonly label: string;
  readonly title: string;
  readonly localId?: string;
}

/** Only a PR or a branch comparison with both refs can be an open review. */
export function reviewTabFromHref(value: unknown): ReviewTab | null {
  if (typeof value !== "string" || !value.startsWith("/") || /^[/][\\/]/.test(value)) return null;
  const url = new URL(value, "https://reviewly.invalid");
  const branch = /^\/local\/([\w-]+)\/review\/?$/.exec(url.pathname);
  if (branch) {
    const head = url.searchParams.get("head");
    const base = url.searchParams.get("base");
    const branchRef = (ref: string | null): ref is string =>
      !!ref && /^refs\/(heads|remotes)\/.+/.test(ref);
    if (!branchRef(head) || !branchRef(base) || head === base) return null;
    const display = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, "");
    const label = `${display(head)} → ${display(base)}`;
    return {
      key: JSON.stringify([branch[1], head, base]),
      href: value,
      label,
      title: `${label} · ${fromLocalId(branch[1])}`,
      localId: branch[1],
    };
  }
  const pull = /^\/pr\/([\w.-]+)\/([\w.-]+)\/([1-9]\d*)\/?$/.exec(url.pathname);
  if (!pull) return null;
  const label = `${pull[1]}/${pull[2]} #${pull[3]}`;
  return { key: pull[0].replace(/\/$/, "").toLowerCase(), href: value, label, title: label };
}

export function rememberReviewTab(tabs: ReadonlyArray<ReviewTab>, next: ReviewTab): ReadonlyArray<ReviewTab> {
  const existing = tabs.find((tab) => tab.key === next.key);
  if (!existing) return [...tabs, next];
  if (existing.href === next.href) return tabs;
  return tabs.map((tab) => tab === existing ? next : tab);
}
