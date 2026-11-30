import { ExternalLink } from "lucide-react";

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
import { safeOpenUrl } from "@/lib/ui";

export const CONTRIBUTORS = [
  {
    name: "Volnei Munhoz",
    handle: "@volnei",
    profile: "https://github.com/volnei",
    contribution: "Creator and maintainer",
  },
  {
    name: "L0GYKAL",
    handle: "@L0GYKAL",
    profile: "https://github.com/L0GYKAL",
    contribution: "Security, local branch reviews and the review workspace",
  },
  {
    name: "Sean Brydon",
    handle: "@sean-brydon",
    profile: "https://github.com/sean-brydon",
    contribution: "Review navigation, saved views and dashboard workflows",
  },
  {
    name: "Prashant Varma",
    handle: "@Praashh",
    profile: "https://github.com/Praashh",
    contribution: "Antigravity and Gemini AI provider support",
  },
  {
    name: "Juan Stiza",
    handle: "@juanstiza",
    profile: "https://github.com/juanstiza",
    contribution: "Diff insights, workspace display settings and stack handling",
  },
] as const;

export function CreditsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-[560px] rounded-xl border-edge bg-popover">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-medium text-ink">Credits</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            Reviewly is built and improved by these contributors.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="max-h-[60vh] px-6">
          <ul className="divide-y divide-edge" aria-label="Reviewly contributors">
            {CONTRIBUTORS.map((contributor) => (
              <li
                key={contributor.handle}
                className="flex items-center justify-between gap-4 py-3 first:pt-1 last:pb-1"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-[13px] font-medium text-ink">{contributor.name}</span>
                    <span className="text-[11.5px] text-ink-3">{contributor.handle}</span>
                  </div>
                  <p className="mt-0.5 text-[12.5px] text-ink-2">{contributor.contribution}</p>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Open ${contributor.name} on GitHub`}
                  onClick={() => safeOpenUrl(contributor.profile)}
                >
                  <ExternalLink size={14} />
                </Button>
              </li>
            ))}
          </ul>
        </DialogPanel>
        <DialogFooter className="px-6 pb-5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => safeOpenUrl("https://github.com/volnei/reviewly/graphs/contributors")}
          >
            All contributors on GitHub
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
