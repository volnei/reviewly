import { Check, ChevronsUpDown, GitBranch, Search } from "lucide-react";
import { useRef, useState } from "react";

import { Popover, PopoverPopup, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export function SearchableBranchPicker({
  branches,
  value,
  onChange,
  label,
  heading,
  searchLabel = "Search branches",
  displayBranch = (branch) => branch,
  branchDetails,
  unfetchedRefs,
  buttonText,
  disabled,
  className,
}: {
  branches: ReadonlyArray<string>;
  value: string;
  onChange: (branch: string) => void;
  label: string;
  heading: string;
  searchLabel?: string;
  displayBranch?: (branch: string) => string;
  branchDetails?: ReadonlyMap<string, ReadonlyArray<string>>;
  unfetchedRefs?: ReadonlySet<string>;
  buttonText?: string;
  disabled?: boolean;
  className?: string;
}) {
  const searchInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [branchQuery, setBranchQuery] = useState("");
  const query = branchQuery.trim().toLocaleLowerCase();
  const visibleBranches = branches.flatMap((branch) => {
    const name = displayBranch(branch);
    const details = branchDetails?.get(branch);
    const match = details?.find((detail) => detail.toLocaleLowerCase().includes(query));
    return name.toLocaleLowerCase().includes(query) || match
      ? [{ branch, name, detail: match ?? details?.[0] }]
      : [];
  });

  return (
    <Popover
      open={open}
      onOpenChange={(open) => {
        setOpen(open);
        if (!open) setBranchQuery("");
      }}
    >
      <PopoverTrigger
        disabled={disabled || branches.length === 0}
        aria-label={label}
        title={value ? displayBranch(value) : undefined}
        className={cn(
          "flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-transparent px-2 text-[12.5px] text-ink-2 outline-none transition-colors hover:border-edge hover:bg-raise focus-visible:border-edge focus-visible:bg-raise disabled:pointer-events-none disabled:opacity-60",
          className,
        )}
      >
        <GitBranch className="size-3.5 shrink-0 text-ink-3" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate text-left">
          {buttonText ?? (value ? displayBranch(value) : "No branch")}
        </span>
        <ChevronsUpDown className="size-3 shrink-0 text-ink-3" strokeWidth={1.75} />
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        initialFocus={searchInput}
        className="w-[360px] max-w-[calc(100vw-24px)] [--viewport-inline-padding:--spacing(3)]"
      >
        <div className="mb-2 px-0.5 text-[10px] font-medium uppercase tracking-[0.12em] text-ink-3">
          {heading}
        </div>
        <label className="flex items-center gap-2 rounded-md border border-edge bg-desk/60 px-2.5 py-2 focus-within:border-ink-3/60">
          <Search className="size-3.5 shrink-0 text-ink-3" strokeWidth={1.75} />
          <input
            ref={searchInput}
            aria-label={searchLabel}
            placeholder={`${searchLabel}…`}
            value={branchQuery}
            onChange={(event) => setBranchQuery(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-3"
          />
        </label>
        <div className="mt-2 max-h-64 overflow-y-auto overscroll-contain pr-1 scrollbar-thin">
          {visibleBranches.length ? (
            visibleBranches.map(({ branch, name, detail }) => (
              <button
                key={branch}
                type="button"
                title={detail ? `${name} · ${detail}` : name}
                className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12.5px] text-ink-2 hover:bg-raise hover:text-ink focus-visible:bg-raise focus-visible:text-ink focus-visible:outline-none"
                onClick={() => {
                  setOpen(false);
                  setBranchQuery("");
                  if (branch !== value) onChange(branch);
                }}
              >
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {branch === value ? (
                    <Check className="size-3.5 text-ok" strokeWidth={2} />
                  ) : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{name}</span>
                  {detail ? <span className="block truncate text-[11px] text-ink-3">{detail}</span> : null}
                </span>
                {unfetchedRefs?.has(branch) ? (
                  <span className="shrink-0 text-[11px] text-ink-3">Fetch on review</span>
                ) : null}
              </button>
            ))
          ) : (
            <p className="px-2 py-6 text-center text-[12px] text-ink-3">
              No branches match “{branchQuery.trim()}”.
            </p>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
