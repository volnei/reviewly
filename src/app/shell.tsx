import { useQueryClient } from "@tanstack/react-query";
import { Outlet, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { Effect, Fiber, Schema, Stream } from "effect";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useAppearance, zoomBy, zoomReset } from "@/app/appearance";
import { useClipboardSniff } from "@/app/clipboard-sniff";
import { useDockInboxBadge } from "@/app/dock-badge";
import { chord, dispatchScopes, isTyping } from "@/app/keys";
import { KeysDialog } from "@/app/keys-dialog";
import { onboarding } from "@/app/onboarding";
import { overlays, useOverlays } from "@/app/overlays";
import { Palette } from "@/app/palette";
import { usePrSync } from "@/app/pr-sync";
import { Rail } from "@/app/rail";
import { ReviewTabs } from "@/app/review-tabs";
import { isChatWindow, VIEW_PATHS } from "@/app/router";
import { settingsCategoryStore } from "@/app/settings-navigation";
import { useTeamsPlan } from "@/app/teams-billing";
import { TitleBar } from "@/app/title-bar";
import { toast } from "@/app/toast";
import { useUpdater } from "@/app/updater";
import { useWhatsNew, WhatsNewDialog } from "@/app/whats-new";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { run, runtime } from "@/effect/runtime";
import { DependabotDone, Viewer } from "@/effect/schema";
import { Ai } from "@/effect/services/Ai";
import { AppSettings } from "@/effect/services/AppSettings";
import { Auth, authStore, useAuth } from "@/effect/services/Auth";
import { prefsStore, usePrefs } from "@/effect/services/Prefs";
import { Teams } from "@/effect/services/Teams";
import { Tauri } from "@/effect/Tauri";
import { clearHomeCache } from "@/features/home/cache";
import { clearInboxCache } from "@/features/inbox/cache";
import { recordFix } from "@/features/list/fixes";
import { APP_STORE } from "@/lib/edition";
import { toLocalId } from "@/lib/local-id";
import { syncPrs } from "@/lib/pr-sync";
import { safeOpenUrl } from "@/lib/ui";

import { refreshInboxFromWatcher } from "./workspace";

/**
 * The window: one title bar across the top, the rail below it on the left,
 * the screen to its right. Nothing else is permanent.
 */
export function Shell() {
  if (isChatWindow) return <ChatShell />;
  return <MainShell />;
}

/** The detached Ask window: the screen alone, with toasts and tooltips. */
function ChatShell() {
  useAppearance();
  useTeamsThemeEntitlement();
  return (
    <TooltipProvider delay={300}>
      <ToastProvider position="bottom-right" limit={2}>
        <div className="h-full bg-desk text-ink">
          <Outlet />
        </div>
      </ToastProvider>
    </TooltipProvider>
  );
}

/** A Teams-only atmosphere cannot survive a billing downgrade in persisted prefs. */
function useTeamsThemeEntitlement() {
  const teamsPlan = useTeamsPlan();
  const appearance = usePrefs((prefs) => prefs.appearance);
  useEffect(() => {
    if (teamsPlan !== "hobby" || appearance !== "teams") return;
    prefsStore.update((prefs) => ({ ...prefs, appearance: "dark" }));
  }, [appearance, teamsPlan]);
}

const SettingsContent = lazy(() =>
  import("@/screens/settings").then(({ SettingsContent }) => ({ default: SettingsContent })),
);

function MainShell() {
  const navigate = useNavigate();
  const router = useRouter();
  const { href, pathname } = useRouterState({ select: (s) => s.location });
  const firstRun = pathname === "/first-run";
  const [settingsOrigin, setSettingsOrigin] = useState<string | null>(null);
  const settingsOverlay = settingsOrigin === href && !firstRun;
  const settingsActive = settingsOverlay || pathname === "/settings";
  const workspaceContent = useRef<HTMLDivElement>(null);
  const settingsContent = useRef<HTMLElement>(null);

  const toggleSettings = useCallback(() => {
    if (firstRun) return;
    if (pathname === "/settings") {
      if (router.history.canGoBack()) router.history.back();
      else void navigate({ to: prefsStore.get().landing === "home" ? "/" : "/inbox", replace: true });
      return;
    }
    setSettingsOrigin((origin) => origin === href ? null : href);
  }, [firstRun, href, navigate, pathname, router.history]);

  useEffect(() => {
    setSettingsOrigin((origin) => origin === href ? origin : null);
  }, [href]);

  useLayoutEffect(() => {
    if (workspaceContent.current) workspaceContent.current.inert = settingsOverlay;
    if (settingsOverlay) settingsContent.current?.focus({ preventScroll: true });
  }, [settingsOverlay]);
  useEffect(() => {
    let mounted = true;
    void run(Effect.flatMap(Ai, (ai) => ai.migrateLegacyKey))
      .then(() => {
        if (mounted && prefsStore.get().ai.keyNeedsRotation) {
          toast.act(
            "Rotate your old AI API key",
            "Open Settings",
            () => {
              settingsCategoryStore.set("assistant");
              void navigate({ to: "/settings" });
            },
            "The old key was stored in plain text. Rotate it with your provider.",
          );
        }
      })
      .catch((error) => {
        if (mounted) toast.fail("Could not move the old AI API key", error);
      });
    return () => {
      mounted = false;
    };
  }, [navigate]);
  useAuthBootstrap();
  useBackendSettingsSync();
  usePrSync();
  useDockInboxBadge();
  useBackendEvents();
  useClipboardSniff();
  useNativeChrome();
  useAppearance();
  useTeamsThemeEntitlement();
  useUpdater();
  useWhatsNew();
  useGlobalKeys(settingsOverlay);
  useDocumentTitle(settingsActive ? "/settings" : pathname);
  const mainNavigationHidden = usePrefs((prefs) => prefs.mainNavigationHidden);
  const over = useOverlays();
  return (
    <TooltipProvider delay={300}>
      <ToastProvider position="bottom-right" limit={3}>
        <div className="flex h-full flex-col bg-void text-ink">
          <a className="skip-link" href="#stage">
            Skip to content
          </a>
          <TitleBar
            mainNavigationHidden={mainNavigationHidden}
            settingsActive={settingsActive}
            onToggleSettings={firstRun ? undefined : toggleSettings}
            onToggleMainNavigation={
              firstRun
                ? undefined
                : () => prefsStore.update((prefs) => ({
                    ...prefs,
                    mainNavigationHidden: !prefs.mainNavigationHidden,
                  }))
            }
          />
          {!firstRun ? <ReviewTabs href={href} onSelect={() => setSettingsOrigin(null)} /> : null}
          <GitHubConnectionNotice />
          <div className="app-workspace flex min-h-0 flex-1">
            {!firstRun && !mainNavigationHidden ? <Rail /> : null}
            <main
              id="stage"
              className="app-stage relative min-w-0 flex-1 overflow-hidden"
              tabIndex={-1}
            >
              <div ref={workspaceContent} className="h-full">
                <Outlet />
              </div>
              {settingsOverlay ? (
                <section
                  ref={settingsContent}
                  aria-label="Settings"
                  tabIndex={-1}
                  className="absolute inset-0 z-10 bg-page outline-none"
                >
                  <Suspense fallback={null}>
                    <SettingsContent />
                  </Suspense>
                </section>
              ) : null}
            </main>
          </div>
        </div>
        <Palette open={over.palette} onOpenChange={(palette) => overlays.set({ palette })} />
        <KeysDialog open={over.keys} onOpenChange={(keys) => overlays.set({ keys })} />
        <WhatsNewDialog />
      </ToastProvider>
    </TooltipProvider>
  );
}

const SCREEN_TITLES: Record<string, string> = {
  "/": "Home",
  "/inbox": "Inbox",
  "/fast-lane": "Fast lane",
  "/prs": "Pull requests",
  "/team": "Team queue",
  "/mentions": "Mentions",
  "/health": "Health",
  "/turbo": "Living architecture",
  "/spec-lens": "Spec Lens",
  "/merge-lab": "Merge Lab",
  "/history": "History",
  "/environments": "Environments",
  "/local": "Local repositories",
  "/settings": "Settings",
};

function useDocumentTitle(pathname: string) {
  useEffect(() => {
    const exact = SCREEN_TITLES[pathname];
    const section = pathname.startsWith("/pr/")
      ? "Pull request"
      : pathname.startsWith("/local/")
        ? "Repository"
        : undefined;
    document.title = `${exact ?? section ?? "Reviewly"} · Reviewly`;
  }, [pathname]);
}

/** Keep the native watcher configured after every launch, not only after visiting Settings. */
function useBackendSettingsSync() {
  const watched = usePrefs((p) => p.watchedRepos);
  const pollMinutes = usePrefs((p) => p.pollMinutes);
  const notificationsEnabled = usePrefs((p) => p.notifications.enabled);
  const notificationReasons = usePrefs((p) => p.notifications.reasons);

  useEffect(() => {
    void run(Effect.flatMap(AppSettings, (a) => a.setWatchedRepos(watched))).catch(() => {});
  }, [watched]);
  useEffect(() => {
    void run(Effect.flatMap(AppSettings, (a) => a.setPollInterval(pollMinutes))).catch(() => {});
  }, [pollMinutes]);
  useEffect(() => {
    void run(
      Effect.flatMap(AppSettings, (a) => a.setNotificationsEnabled(notificationsEnabled)),
    ).catch(() => {});
  }, [notificationsEnabled]);
  useEffect(() => {
    void run(
      Effect.flatMap(AppSettings, (a) => a.setNotificationReasons(notificationReasons)),
    ).catch(() => {});
  }, [notificationReasons]);
}

/** Ask the backend who is signed in; the first run takes over until someone is. */
function useAuthBootstrap() {
  const auth = useAuth();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    void run(Effect.flatMap(Auth, (a) => a.bootstrap));
    void run(Effect.flatMap(Teams, (teams) => teams.bootstrap));
  }, []);
  useEffect(() => {
    if (auth.loading) return;
    if (!auth.signedIn && !auth.connectionUnavailable && pathname !== "/first-run")
      void navigate({ to: "/first-run" });
    if (auth.signedIn && pathname === "/first-run" && !onboarding.get())
      void navigate({ to: "/inbox" });
  }, [auth.connectionUnavailable, auth.loading, auth.signedIn, pathname, navigate]);
}

function GitHubConnectionNotice() {
  const auth = useAuth();
  const qc = useQueryClient();
  const [retrying, setRetrying] = useState(false);
  if (!auth.connectionUnavailable) return null;

  const retry = async () => {
    setRetrying(true);
    try {
      const status = await run(Effect.flatMap(Auth, (a) => a.bootstrap));
      if (status.signedIn && !status.connectionUnavailable) void qc.invalidateQueries();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-hair bg-desk px-4 py-1 text-sm">
      <span role="status">Can’t reach GitHub</span>
      <button
        type="button"
        className="rounded-md px-2 py-1 text-ink-2 underline disabled:opacity-60"
        onClick={() => void retry()}
        disabled={retrying}
      >
        {retrying ? "Retrying…" : "Retry"}
      </button>
    </div>
  );
}

/** The Rust workers talk; the cache listens. One subscription per event, for the window's life. */
/** Where the tray's quick menu points, in this app's own map. */
const TRAY_ROUTES: Record<string, string> = {
  "/": "/",
  "/inbox": "/inbox",
  "/prs": "/prs",
  "/mentions": "/mentions",
  "/health": "/health",
  // Accept events from older native builds while the app is being upgraded.
  "/notifications": "/mentions",
  "/dependabot": "/health",
  "/repos": APP_STORE ? "/inbox" : "/local",
  "/history": "/history",
  "/environments": "/environments",
  "/settings": "/settings",
};

function useBackendEvents() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const watched = usePrefs((prefs) => prefs.watchedRepos);
  useEffect(() => {
    const program = Effect.gen(function* () {
      const t = yield* Tauri;
      const refresh = (keys: ReadonlyArray<ReadonlyArray<string>>) =>
        Effect.sync(() => {
          for (const k of keys) void qc.invalidateQueries({ queryKey: k });
        });
      const syncPullMirror = Effect.promise(() => syncPrs(qc, watched));
      yield* Effect.all(
        [
          Stream.runForEach(t.events("pr:changed", Schema.Unknown), () =>
            Effect.all([refresh([["pull"], ["stacks"], ["stack"]]), syncPullMirror]),
          ),
          Stream.runForEach(t.events("pr:new", Schema.Array(Schema.String)), (ids) =>
            Effect.all([
              syncPullMirror,
              Effect.sync(() => {
                void qc.invalidateQueries({ queryKey: ["notifications"] });
                // "owner/repo#123": a new request while you work gets one toast each, three at most.
                for (const id of ids.slice(0, 3)) {
                  const m = id.match(/^([^/]+)\/([^#]+)#(\d+)$/);
                  if (!m) continue;
                  const [, owner, repo, number] = m;
                  toast.act(`${repo} #${number} asks for your review`, "Open", () =>
                    navigate({
                      to: "/pr/$owner/$repo/$number",
                      params: { owner, repo, number },
                    }),
                  );
                }
              }),
            ]),
          ),
          Stream.runForEach(t.events("repos:changed", Schema.Array(Schema.String)), (repos) =>
            Effect.promise(() => syncPrs(qc, repos)),
          ),
          Stream.runForEach(t.events("auth:ready", Viewer), (viewer) =>
            Effect.sync(() => {
              authStore.set({ ...authStore.get(), loading: false, signedIn: true, viewer, connectionUnavailable: false });
              void qc.invalidateQueries();
            }),
          ),
          Stream.runForEach(t.events("auth:signed_out", Schema.Unknown), () =>
            Effect.sync(() => {
              authStore.set({ ...authStore.get(), loading: false, signedIn: false, viewer: null, connectionUnavailable: false });
              qc.clear();
              clearHomeCache();
              clearInboxCache();
            }),
          ),
          // The poller counts what waits for you; the tray shows the number.
          Stream.runForEach(t.events("pr:tick", Schema.Number), (n) =>
            Effect.flatMap(AppSettings, (a) => a.setTrayTitle(n > 0 ? String(n) : "")).pipe(
              Effect.orElseSucceed(() => undefined),
            ),
          ),
          Stream.runForEach(t.events("tray:navigate", Schema.String), (route) =>
            Effect.sync(() => void navigate({ to: TRAY_ROUTES[route] ?? "/inbox" })),
          ),
          // The app menu's "About Reviewly": the version and the updater live in Settings.
          Stream.runForEach(t.events("menu:about", Schema.Unknown), () =>
            Effect.sync(() => void navigate({ to: "/settings" })),
          ),
          Stream.runForEach(t.events("dependabot:done", DependabotDone), (d) =>
            Effect.sync(() => {
              void refreshInboxFromWatcher(qc);
              recordFix(d.key, { ok: d.ok, url: d.url ?? undefined, error: d.error ?? undefined });
              if (d.ok && d.url) {
                const url = d.url;
                toast.act("The fix is up as a pull request", "Open it", () => safeOpenUrl(url));
              } else if (d.ok) toast.done("The fix is in your clone");
              else if (d.path && d.error?.includes("uncommitted changes"))
                toast.act(
                  "Review local changes first",
                  "Open changes",
                  () =>
                    void navigate({
                      to: "/local/$id",
                      params: { id: toLocalId(d.path ?? "") },
                    }),
                  "The AI fix did not touch your files.",
                );
              else toast.fail("The fix didn’t land", d.error ?? undefined);
            }),
          ),
        ],
        { concurrency: "unbounded" },
      );
    });
    const fiber = runtime.runFork(program);
    return () => {
      void runtime.runPromise(Fiber.interrupt(fiber));
    };
  }, [qc, navigate, watched]);
}

/** The webview's own context menu stays only where text is typed; everywhere else it is noise. */
function useNativeChrome() {
  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
    };
    document.addEventListener("contextmenu", onMenu);
    return () => document.removeEventListener("contextmenu", onMenu);
  }, []);
}

/** ⌘1–6 views, ⌘, settings; the rest goes to the screen's scope. */
function useGlobalKeys(settingsOverlay: boolean) {
  const navigate = useNavigate();
  const teamsPlan = useTeamsPlan();
  useEffect(() => {
    // The App Store edition has no Local repositories (⌘6), Turborepo or Spec Lens.
    const views = APP_STORE
      ? (["home", "inbox", "prs", "mentions", "health"] as const)
      : (["home", "inbox", "prs", "mentions", "health", "local"] as const);
    // `g` then a letter: the view by its name. Half a chord dies after a second.
    const GO: Record<string, string> = {
      h: "/",
      i: "/inbox",
      f: "/fast-lane",
      p: "/prs",
      q: "/team",
      m: "/mentions",
      a: "/health",
      t: "/turbo",
      v: "/spec-lens",
      x: "/merge-lab",
      l: "/local",
      y: "/history",
      e: "/environments",
      s: "/settings",
    };
    if (APP_STORE) for (const k of ["t", "v", "l"]) delete GO[k];
    if (teamsPlan !== "teams") delete GO.f;
    let pendingG = 0;
    const onKey = (e: KeyboardEvent) => {
      const c = chord(e);
      if (/^mod\+[1-6]$/.test(c)) {
        const view = views[Number(c.slice(-1)) - 1];
        if (!view) return;
        e.preventDefault();
        void navigate({ to: VIEW_PATHS[view] });
        return;
      }
      if (c === "mod+=" || c === "mod++" || c === "mod+-" || c === "mod+0") {
        e.preventDefault();
        if (c === "mod+0") zoomReset();
        else zoomBy(c === "mod+-" ? -1 : 1);
        return;
      }
      if (c === "mod+,") {
        e.preventDefault();
        void navigate({ to: "/settings" });
        return;
      }
      if (c === "mod+k") {
        e.preventDefault();
        overlays.set({ palette: !overlays.get().palette, keys: false });
        return;
      }
      if (isTyping(e.target) && e.key !== "Escape") return;
      if (e.key === "?" && !overlays.get().palette) {
        e.preventDefault();
        overlays.set({ keys: !overlays.get().keys });
        return;
      }
      if (overlays.get().palette || overlays.get().keys) return;
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (pendingG && Date.now() - pendingG < 1000 && GO[e.key]) {
          pendingG = 0;
          e.preventDefault();
          void navigate({ to: GO[e.key] });
          return;
        }
        if (e.key === "g") {
          pendingG = Date.now();
          return;
        }
        pendingG = 0;
      }
      if (!settingsOverlay && dispatchScopes(e)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, settingsOverlay, teamsPlan]);
}
