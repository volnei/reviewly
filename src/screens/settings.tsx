import { useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import {
  Bell,
  Check,
  FolderGit2,
  GitFork,
  GitPullRequest,
  Info,
  MessageSquareText,
  Palette,
  Plus,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { REVIEW_THEMES } from "@/app/appearance";
import { CreditsDialog } from "@/app/credits";
import { settingsCategoryStore, useSettingsCategory } from "@/app/settings-navigation";
import { type TeamsBillingAccount, useTeamsBilling, useTeamsPlan } from "@/app/teams-billing";
import { useTitleSlot } from "@/app/title-slot";
import { toast } from "@/app/toast";
import { checkForUpdates } from "@/app/updater";
import { openWhatsNew } from "@/app/whats-new";
import { parseRepository, workspaceStore } from "@/app/workspace";
import { ColorField } from "@/components/color-field";
import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "@/components/ui/autocomplete";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field as CossField, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { run, useEffectQuery } from "@/effect/runtime";
import type { TeamBilling, TeamsInbox } from "@/effect/schema";
import {
  Ai,
  MODEL_SUGGESTIONS,
  providerName,
  PROVIDERS,
} from "@/effect/services/Ai";
import { AppSettings } from "@/effect/services/AppSettings";
import { Auth, useAuth } from "@/effect/services/Auth";
import { GitHub } from "@/effect/services/GitHub";
import {
  type Prefs,
  prefsStore,
  readAheadDestination,
  readAheadEnabled,
  usePrefs,
} from "@/effect/services/Prefs";
import { Teams, useTeams } from "@/effect/services/Teams";
import { isNative } from "@/effect/Tauri";
import { StackHopperArcade } from "@/features/arcade/stack-hopper";
import { FastLaneSettings } from "@/features/fast-lane-settings";
import { isDemo, setDemo } from "@/lib/demo";
import { APP_STORE } from "@/lib/edition";
import { safeOpenUrl } from "@/lib/ui";
import { cn } from "@/lib/utils";

const CATEGORIES = [
  {
    id: "general",
    label: "General",
    description: "Startup, syncing and app behavior.",
    icon: SlidersHorizontal,
  },
  {
    id: "appearance",
    label: "Appearance",
    description: "Theme, interface scale and accessibility.",
    icon: Palette,
  },
  {
    id: "repositories",
    label: "Repositories",
    description: "Choose the repositories that belong in your workspace.",
    icon: FolderGit2,
  },
  {
    id: "review",
    label: "Reading & review",
    description: "Make the review experience work the way you do.",
    icon: GitPullRequest,
  },
  {
    id: "assistant",
    label: "AI assistant",
    description: "Your provider, model and review preferences.",
    icon: Sparkles,
  },
  {
    id: "notifications",
    label: "Notifications",
    description: "Choose when Reviewly should get your attention.",
    icon: Bell,
  },
  {
    id: "account",
    label: "Account",
    description: "Your GitHub connection and activity.",
    icon: UserRound,
  },
  {
    id: "teams",
    label: "Teams",
    description: "Shared review queues across your code hosting workspaces.",
    icon: UsersRound,
  },
  {
    id: "about",
    label: "About Reviewly",
    description: APP_STORE ? "Version and release notes." : "Version, updates and release notes.",
    icon: Info,
  },
] as const;

/** Categorized preferences, with Coss controls and immediate updates. */
export function SettingsScreen() {
  useTitleSlot(<span className="text-[13px] text-ink-2">Settings</span>, "page");
  return <SettingsContent />;
}

export function SettingsContent() {
  const category = useSettingsCategory();
  const qc = useQueryClient();
  const prefs = usePrefs();
  const auth = useAuth();
  const teamsPlan = useTeamsPlan();
  const set = <K extends keyof Prefs>(key: K, value: Prefs[K]) =>
    prefsStore.update((p) => ({ ...p, [key]: value }));
  const updateAi = (patch: Partial<Prefs["ai"]>) =>
    prefsStore.update((p) => {
      const ai = { ...p.ai, ...patch };
      if (readAheadDestination(ai) !== readAheadDestination(p.ai)) ai.prereadConsent = "";
      return { ...p, ai };
    });
  const codexModels = useEffectQuery(
    ["ai", "codex-models"],
    Effect.flatMap(Ai, (ai) => ai.codexModels),
    {
      enabled: category === "assistant" && prefs.ai.provider === "codex",
      staleTime: 60_000,
      retry: false,
    },
  );
  const readAheadProvider =
    prefs.ai.provider === "openai"
      ? prefs.ai.baseUrl.trim() || "the OpenAI-compatible endpoint you configure"
      : PROVIDERS.find(([id]) => id === prefs.ai.provider)?.[1] ?? prefs.ai.provider;

  return (
    <Tabs
      orientation="vertical"
      value={category}
      onValueChange={(value) => settingsCategoryStore.set(value as typeof category)}
      className="settings-v2 h-full gap-0 bg-page"
    >
      <aside className="settings-navigation">
        <div className="settings-nav-heading">
          <Settings2 size={15} />
          <span>Settings</span>
        </div>
        <TabsList
          variant="underline"
          aria-label="Settings categories"
          className="settings-nav-list"
        >
          {CATEGORIES.map(({ id, label, icon: Icon }) => (
            <TabsTab
              key={id}
              value={id}
              aria-label={label}
              title={label}
              className="settings-nav-item"
            >
              <Icon size={15} aria-hidden />
              <span>{label}</span>
            </TabsTab>
          ))}
        </TabsList>
        <p className="settings-nav-note">
          Your workspace.
          <br />
          Your way of reviewing.
        </p>
      </aside>
      <div className="settings-panels">
        <TabsPanel value="general" keepMounted className="settings-panel">
          <div className="settings-page">
            <header className="settings-page-header">
              <div className="settings-page-icon">
                <SlidersHorizontal size={18} />
              </div>
              <div>
                <p>Preferences</p>
                <h1>General</h1>
                <span>Startup, syncing and app behavior.</span>
              </div>
            </header>
            <Section title="Behaviour">
              <Toggle
                label="Restore previous session"
                hint="Reopen the last screen and return to where you were reading in a review."
                checked={prefs.restoreSession}
                onChange={(value) => set("restoreSession", value)}
              />
              <Field label="Open on" hint="The startup screen when there is no session to restore.">
                <Choice
                  inline
                  value={prefs.landing}
                  onChange={(v) => set("landing", v)}
                  options={[
                    { value: "inbox", label: "Inbox" },
                    { value: "home", label: "Home" },
                  ]}
                />
              </Field>
              <Field
                label="Look at GitHub every"
                hint="The poller runs in the background and tells the tray."
              >
                <Choice
                  inline
                  value={String(prefs.pollMinutes)}
                  onChange={(v) => {
                    set("pollMinutes", Number(v));
                    run(Effect.flatMap(AppSettings, (a) => a.setPollInterval(Number(v)))).catch(
                      (e) => toast.fail("Couldn’t change sync interval", e),
                    );
                  }}
                  options={[
                    { value: "1", label: "minute" },
                    { value: "2", label: "2 min" },
                    { value: "5", label: "5 min" },
                    { value: "15", label: "15 min" },
                  ]}
                />
              </Field>
              {APP_STORE ? null : (
                <Toggle
                  label="Launch at login"
                  checked={prefs.launchAtLogin}
                  onChange={(v) => {
                    set("launchAtLogin", v);
                    run(Effect.flatMap(AppSettings, (a) => a.setLaunchAtLogin(v))).catch((e) =>
                      toast.fail("Couldn’t change launch at login", e),
                    );
                  }}
                />
              )}
              <Toggle
                label="Start in the menu bar"
                hint="No window until you ask for one."
                checked={prefs.startInTray}
                onChange={(v) => {
                  set("startInTray", v);
                  run(Effect.flatMap(AppSettings, (a) => a.setStartInTray(v))).catch((e) =>
                    toast.fail("Couldn’t change startup behavior", e),
                  );
                }}
              />
            </Section>
            <p className="settings-autosave">
              <Check size={12} />
              Changes apply automatically.
            </p>
          </div>
        </TabsPanel>
        <TabsPanel value="appearance" keepMounted className="settings-panel">
          <div className="settings-page">
            <header className="settings-page-header">
              <div className="settings-page-icon">
                <Palette size={18} />
              </div>
              <div>
                <p>Preferences</p>
                <h1>Appearance</h1>
                <span>Theme, interface scale and accessibility.</span>
              </div>
            </header>
            <Section title="Appearance" blurb="Choose the atmosphere that fits your workspace.">
              <Field label="Theme">
                <Choice
                  inline
                  value={prefs.appearance}
                  onChange={(v) => set("appearance", v)}
                  options={[
                    { value: "dark", label: "Dark" },
                    ...REVIEW_THEMES,
                    { value: "system", label: "System" },
                    { value: "sunset", label: "Sunset" },
                    { value: "stellarium", label: "Stellarium" },
                    { value: "aurora", label: "Aurora" },
                    { value: "nature", label: "Nature" },
                    { value: "nebula", label: "Nebula" },
                    { value: "clouds", label: "Clouds" },
                    ...(teamsPlan === "teams"
                      ? [
                          {
                            value: "teams" as const,
                            label: "Obsidian · Teams",
                            hint: "Exclusive to active Reviewly Teams workspaces.",
                          },
                        ]
                      : []),
                  ]}
                />
              </Field>
              {isNative() && /Mac/.test(navigator.platform) ? (
                <Field label="Dock icon">
                  <Choice
                    inline
                    value={prefs.appIcon}
                    onChange={(v) => set("appIcon", v)}
                    options={[
                      { value: "white", label: "White" },
                      { value: "black", label: "Black" },
                    ]}
                  />
                </Field>
              ) : null}
              <Field label="Size" hint="⌘= and ⌘- on any screen, ⌘0 to come back.">
                <Choice
                  inline
                  value={String(prefs.zoom)}
                  onChange={(v) => set("zoom", Number(v))}
                  options={[
                    { value: "0.9", label: "90%" },
                    { value: "1", label: "100%" },
                    { value: "1.1", label: "110%" },
                    { value: "1.25", label: "125%" },
                  ]}
                />
              </Field>
              <Toggle
                label="Reduce motion"
                checked={prefs.reduceMotion}
                onChange={(v) => set("reduceMotion", v)}
              />
            </Section>
            <Section
              title="Diff colors"
              blurb="Choose how added and removed lines stand out. Status colors stay the same."
            >
              <Field label="Color palette">
                <Choice
                  inline
                  value={prefs.diffAppearance.mode}
                  onChange={(mode) => set("diffAppearance", { ...prefs.diffAppearance, mode })}
                  options={[
                    { value: "default", label: "Default" },
                    { value: "vivid", label: "Vivid" },
                    { value: "custom", label: "Custom" },
                  ]}
                />
              </Field>
              {prefs.diffAppearance.mode === "custom" ? (
                <div className="diff-color-fields">
                  {(
                    [
                      ["added", "Added lines"],
                      ["removed", "Removed lines"],
                    ] as const
                  ).map(([key, label]) => (
                    <ColorField
                      key={key}
                      label={label}
                      value={prefs.diffAppearance[key]}
                      onChange={(value) =>
                        set("diffAppearance", { ...prefs.diffAppearance, [key]: value })
                      }
                    />
                  ))}
                </div>
              ) : null}
            </Section>
            <p className="settings-autosave">
              <Check size={12} />
              Changes apply automatically.
            </p>
          </div>
        </TabsPanel>
        <TabsPanel value="repositories" keepMounted className="settings-panel">
          <div className="settings-page">
            <header className="settings-page-header">
              <div className="settings-page-icon">
                <FolderGit2 size={18} />
              </div>
              <div>
                <p>Preferences</p>
                <h1>Repositories</h1>
                <span>Choose the repositories that belong in your workspace.</span>
              </div>
            </header>
            <WatchedRepos
              repos={prefs.watchedRepos}
              onChange={async (repos) => {
                try {
                  await run(Effect.flatMap(AppSettings, (a) => a.setWatchedRepos(repos)));
                  set("watchedRepos", repos);
                  if (workspaceStore.get() && !repos.includes(workspaceStore.get() ?? ""))
                    workspaceStore.set(null);
                  void qc.invalidateQueries({ queryKey: ["inbox"] });
                  void qc.invalidateQueries({ queryKey: ["prs"] });
                } catch (e) {
                  toast.fail("Couldn’t update watched repositories", e);
                  throw e;
                }
              }}
            />
            <p className="settings-autosave">
              <Check size={12} />
              Changes apply automatically.
            </p>
          </div>
        </TabsPanel>
        <TabsPanel value="review" keepMounted className="settings-panel">
          <div className="settings-page">
            <header className="settings-page-header">
              <div className="settings-page-icon">
                <GitPullRequest size={18} />
              </div>
              <div>
                <p>Preferences</p>
                <h1>Reading & review</h1>
                <span>Make the review experience work the way you do.</span>
              </div>
            </header>
            <Section title="Reading" blurb="How a pull request opens.">
              <Toggle
                label="Split diff"
                hint="Old on the left, new on the right. ⌘B flips it on any PR."
                checked={prefs.splitDiff}
                onChange={(v) => set("splitDiff", v)}
              />
              <Toggle
                label="Comments beside the code"
                hint="Show comment threads beside the diff instead of below it."
                checked={prefs.threadsBeside}
                onChange={(v) => set("threadsBeside", v)}
              />
              <Toggle
                label="Mark files Viewed as you scroll"
                hint="Mark a file Viewed when you scroll through its diff."
                checked={prefs.autoMarkViewedOnScroll}
                onChange={(value) => set("autoMarkViewedOnScroll", value)}
              />
              <Toggle
                label="Hide whitespace-only changes"
                hint="A reindent reads as unchanged. The diff says so where it folded one."
                checked={prefs.hideWhitespace}
                onChange={(v) => set("hideWhitespace", v)}
              />
              <Toggle
                label="Wrap long lines"
                hint="Off, a long line scrolls sideways inside its file."
                checked={prefs.wrapLines}
                onChange={(v) => set("wrapLines", v)}
              />
              <Toggle
                label="Fold generated files and lockfiles"
                hint="They stay in the list, under their own heading, closed until you open one. Format-only and comment-only changes fold with them."
                checked={prefs.hideNoise}
                onChange={(v) => set("hideNoise", v)}
              />
              <Toggle
                label="Ask before a review goes up"
                hint="One more step between the button and GitHub."
                checked={prefs.confirmBeforeSubmit}
                onChange={(v) => set("confirmBeforeSubmit", v)}
              />
              <Toggle
                label="Enable check reruns"
                hint="Allows reruns from the Checks tab. A fine-grained token needs Actions write access for that repository."
                checked={prefs.actionsReruns}
                onChange={(v) => set("actionsReruns", v)}
              />
              <Toggle
                label="A review on a draft marks it ready"
                hint="Sending a review on a draft pull request takes it out of draft. The toast has a way back."
                checked={prefs.autoReadyOnReview}
                onChange={(v) => set("autoReadyOnReview", v)}
              />
              <Field label="Files, in this order">
                <Choice
                  value={prefs.filesOrder}
                  onChange={(v) => set("filesOrder", v)}
                  inline
                  options={[
                    { value: "path", label: "By path" },
                    { value: "layer", label: "By layer" },
                    { value: "guided", label: "Guided" },
                  ]}
                />
              </Field>
            </Section>

            <p className="settings-autosave">
              <Check size={12} />
              Changes apply automatically.
            </p>
          </div>
        </TabsPanel>
        <TabsPanel value="assistant" keepMounted className="settings-panel">
          <div className="settings-page">
            <header className="settings-page-header">
              <div className="settings-page-icon">
                <Sparkles size={18} />
              </div>
              <div>
                <p>Preferences</p>
                <h1>AI assistant</h1>
                <span>Your provider, model and review preferences.</span>
              </div>
            </header>
            <Section
              title="Review assistant"
              blurb={
                APP_STORE
                  ? "An OpenAI-compatible endpoint, used only when you ask on a PR. The prompt and the diff go to that endpoint; nothing else does."
                  : "A CLI on this machine or an OpenAI-compatible endpoint, used only when you ask on a PR. The prompt and the diff go to the provider you pick; nothing else does."
              }
            >
              <Field label="Provider">
                {APP_STORE ? null : (
                  <Choice
                    inline
                    value={prefs.ai.provider}
                    onChange={(provider) => updateAi({ provider })}
                    options={PROVIDERS.map(([value, label]) => ({ value, label }))}
                  />
                )}
                <ProviderStatus provider={prefs.ai.provider} ai={prefs.ai} />
              </Field>
              {prefs.ai.keyNeedsRotation ? (
                <div className="flex items-center gap-3 text-[12px] text-ink-2" role="status">
                  <p>
                    Your old AI API key was stored in plain text. Rotate it with your provider
                    and save the replacement in Reviewly.
                  </p>
                  <Button variant="ghost" size="sm" onClick={() => updateAi({ keyNeedsRotation: false })}>
                    Dismiss
                  </Button>
                </div>
              ) : null}
              <Field
                label="Model"
                hint={
                  prefs.ai.provider === "openai"
                    ? "The model id the endpoint expects."
                    : "Choose a suggestion or type a custom model ID. Leave empty for the CLI’s default."
                }
              >
                <Autocomplete
                  items={
                    prefs.ai.provider === "codex"
                      ? codexModels.data ?? MODEL_SUGGESTIONS.codex
                      : MODEL_SUGGESTIONS[prefs.ai.provider]
                  }
                  value={prefs.ai.model}
                  mode={prefs.ai.provider === "codex" ? "none" : "list"}
                  openOnInputClick={prefs.ai.provider === "codex" && !!codexModels.data?.length}
                  onValueChange={(model) => updateAi({ model })}
                >
                  <AutocompleteInput
                    size="sm"
                    showTrigger={prefs.ai.provider === "codex" && !!codexModels.data?.length}
                    placeholder={
                      prefs.ai.provider === "openai" ? "e.g. llama3.1" : "Provider default"
                    }
                    aria-label="AI model"
                  />
                  <AutocompletePopup>
                    <AutocompleteList>
                      {(model: string) => (
                        <AutocompleteItem key={model} value={model}>
                          {model}
                        </AutocompleteItem>
                      )}
                    </AutocompleteList>
                  </AutocompletePopup>
                </Autocomplete>
                {prefs.ai.provider === "codex" &&
                (codexModels.isError || codexModels.isSuccess) &&
                !codexModels.data?.length ? (
                  <p className="text-[12px] text-ink-3">Codex model suggestions are unavailable.</p>
                ) : null}
              </Field>
              {prefs.ai.provider === "openai" ? (
                <>
                  <Field label="Quick setup" hint="Fills the URL, and the model when it is empty.">
                    <div className="flex flex-wrap gap-1.5">
                      {OPENAI_PRESETS.map((p) => (
                        <Button
                          key={p.label}
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            updateAi({
                              baseUrl: p.baseUrl,
                              model: prefs.ai.model || p.model,
                            })
                          }
                        >
                          {p.label}
                        </Button>
                      ))}
                    </div>
                  </Field>
                  <Field
                    label="Base URL"
                    hint="Ollama, LM Studio, OpenRouter, Groq — anything that speaks the OpenAI API."
                  >
                    <Input
                      size="sm"
                      value={prefs.ai.baseUrl}
                      onChange={(e) => updateAi({ baseUrl: e.target.value })}
                      placeholder="http://localhost:11434/v1"
                    />
                  </Field>
                  <AiKeyField />
                </>
              ) : null}
              <Field
                label="Stop after no activity"
                hint={
                  APP_STORE
                    ? "Streaming runs keep going while the endpoint answers. Auto allows 3 minutes of silence."
                    : "Streaming Claude and Codex runs keep going while they report progress. Auto allows 3 minutes of silence, or 15 while reading a local repository."
                }
              >
                <Choice
                  inline
                  value={String(prefs.ai.timeoutSecs)}
                  onChange={(v) => updateAi({ timeoutSecs: Number(v) })}
                  options={[
                    { value: "0", label: "auto" },
                    { value: "120", label: "2 min" },
                    { value: "300", label: "5 min" },
                    { value: "600", label: "10 min" },
                  ]}
                />
              </Field>
              <Toggle
                label="Start the tour when a pull request opens"
                hint={
                  APP_STORE
                    ? "Once per pull request."
                    : "Once per pull request, when the provider answers from this machine."
                }
                checked={prefs.ai.autoTour}
                onChange={(autoTour) => updateAi({ autoTour })}
              />
              <Toggle
                label="Read ahead"
                hint={`Opening the Inbox can send pull request descriptions and diff excerpts to ${readAheadProvider} for background summaries.${prefs.ai.provider === "openai" ? "" : " The CLI can forward this content to its configured service."}`}
                checked={readAheadEnabled(prefs.ai)}
                disabled={!readAheadDestination(prefs.ai)}
                onChange={(enabled) =>
                  updateAi({
                    prereadConsent: enabled ? readAheadDestination(prefs.ai) : "",
                    prereadNeedsConsent: false,
                  })
                }
              />
              {prefs.ai.prereadNeedsConsent ? (
                <p className="text-[12px] text-ink-3">
                  Read ahead was enabled under the old default. Turn it on to allow background
                  summaries with this provider.
                </p>
              ) : null}
              <CossField className="settings-instructions">
                <div className="settings-instructions-heading">
                  <div>
                    <FieldLabel>Review instructions</FieldLabel>
                    <FieldDescription>
                      The standards the assistant should follow in every review.
                    </FieldDescription>
                  </div>
                  <span>Markdown supported</span>
                </div>
                <Textarea
                  value={prefs.ai.instructions}
                  onChange={(e) => updateAi({ instructions: e.target.value })}
                  rows={5}
                  placeholder={
                    "- Migrations must be reversible.\n- Document public API changes.\n- Flag missing tests for critical paths."
                  }
                  className="settings-instructions-editor"
                  onKeyDown={(e) => e.stopPropagation()}
                />
                <div className="settings-instructions-meta">
                  <span>Added once to every AI review</span>
                  <span>
                    {prefs.ai.instructions.trim()
                      ? `${prefs.ai.instructions.length} characters`
                      : "No custom instructions"}
                  </span>
                </div>
              </CossField>
            </Section>
            <p className="settings-autosave">
              <Check size={12} />
              Changes apply automatically.
            </p>
          </div>
        </TabsPanel>
        <TabsPanel value="notifications" keepMounted className="settings-panel">
          <div className="settings-page">
            <header className="settings-page-header">
              <div className="settings-page-icon">
                <Bell size={18} />
              </div>
              <div>
                <p>Preferences</p>
                <h1>Notifications</h1>
                <span>Choose when Reviewly should get your attention.</span>
              </div>
            </header>
            <Section title="Notifications">
              <Toggle
                label="Notify me"
                hint="A system notification when something new needs you."
                checked={prefs.notifications.enabled}
                onChange={(v) => {
                  set("notifications", { ...prefs.notifications, enabled: v });
                  run(Effect.flatMap(AppSettings, (a) => a.setNotificationsEnabled(v))).catch((e) =>
                    toast.fail("Couldn’t update notifications", e),
                  );
                }}
              />
              {prefs.notifications.enabled ? (
                <div className="mt-2 grid gap-2">
                  {[
                    ["review_requested", "A review is requested"],
                    ["mention", "Someone mentions me"],
                    ["comment", "A new comment where I took part"],
                    ["ci_activity", "Checks finish on my pull request"],
                  ].map(([reason, label]) => {
                    const on = prefs.notifications.reasons.includes(reason);
                    return (
                      <Label
                        key={reason}
                        className="flex items-center gap-2 text-[13px] text-ink-2"
                      >
                        <Checkbox
                          checked={on}
                          onCheckedChange={(checked) => {
                            const reasons = checked
                              ? [...prefs.notifications.reasons, reason]
                              : prefs.notifications.reasons.filter((r) => r !== reason);
                            set("notifications", { ...prefs.notifications, reasons });
                            run(
                              Effect.flatMap(AppSettings, (a) => a.setNotificationReasons(reasons)),
                            ).catch((e) => toast.fail("Couldn’t update notification reasons", e));
                          }}
                        />
                        {label}
                      </Label>
                    );
                  })}
                </div>
              ) : null}
            </Section>
            <p className="settings-autosave">
              <Check size={12} />
              Changes apply automatically.
            </p>
          </div>
        </TabsPanel>
        <TabsPanel value="account" keepMounted className="settings-panel">
          <div className="settings-page">
            <header className="settings-page-header">
              <div className="settings-page-icon">
                <UserRound size={18} />
              </div>
              <div>
                <p>Preferences</p>
                <h1>Account</h1>
                <span>Your GitHub connection and activity.</span>
              </div>
            </header>
            <Section
              title="Account"
              blurb="Reviewly reads GitHub as you. Nothing is stored anywhere but this machine."
            >
              {auth.viewer ? (
                <div className="flex items-center gap-3">
                  <img
                    src={auth.viewer.avatar_url}
                    alt=""
                    className="size-8 rounded-full bg-raise"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] text-ink">{auth.viewer.name ?? auth.viewer.login}</p>
                    <p className="text-[12.5px] text-ink-3">
                      @{auth.viewer.login}
                      <ActivityChips login={auth.viewer.login} />
                    </p>
                    <p className="mt-0.5 font-mono text-[11.5px] text-ink-3">
                      {isDemo() ? "sample data · not connected to GitHub" : auth.host}
                    </p>
                  </div>
                  {isDemo() ? (
                    <Button variant="outline" size="sm" onClick={() => setDemo(false)}>
                      Exit sample data
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        run(Effect.flatMap(Auth, (a) => a.signOut)).catch((e) =>
                          toast.fail("Couldn’t sign out", e),
                        )
                      }
                    >
                      Sign out
                    </Button>
                  )}
                </div>
              ) : null}
            </Section>
            <p className="settings-autosave">
              <Check size={12} />
              Changes apply automatically.
            </p>
          </div>
        </TabsPanel>
        <TabsPanel value="teams" keepMounted className="settings-panel">
          <div className="settings-page">
            <header className="settings-page-header">
              <div className="settings-page-icon">
                <UsersRound size={18} />
              </div>
              <div>
                <p>Workspace</p>
                <h1>Reviewly Teams</h1>
                <span>Shared review queues across every connected source provider.</span>
              </div>
            </header>
            <TeamsSettings />
          </div>
        </TabsPanel>
        <TabsPanel value="about" keepMounted className="settings-panel">
          <div className="settings-page">
            <header className="settings-page-header">
              <div className="settings-page-icon">
                <Info size={18} />
              </div>
              <div>
                <p>Preferences</p>
                <h1>About Reviewly</h1>
                <span>Version, updates and release notes.</span>
              </div>
            </header>
            <Section title="About">
              <About />
            </Section>
            <Section title="Arcade" blurb="A small offline break, hidden in plain sight.">
              <StackHopperArcade />
            </Section>
            <p className="settings-autosave">
              <Check size={12} />
              Changes apply automatically.
            </p>
          </div>
        </TabsPanel>
      </div>
    </Tabs>
  );
}

/** The version, the source, the updater, and the release notes. */
function About() {
  const [version, setVersion] = useState<string | null>(null);
  const [creditsOpen, setCreditsOpen] = useState(false);
  useEffect(() => {
    if (!isNative()) return;
    void import("@tauri-apps/api/app")
      .then(({ getVersion }) => getVersion())
      .then(setVersion)
      .catch(() => {});
  }, []);
  return (
    <div className="grid gap-3 text-[13px]">
      <p className="text-ink-2">
        Reviewly{version ? <span className="tnum"> {version}</span> : null}. A desk for reviewing
        pull requests, with the model you choose and nothing leaving the machine unless you say so.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {APP_STORE ? null : (
          <Button variant="outline" size="sm" onClick={() => void checkForUpdates()}>
            Check for updates
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={openWhatsNew}>
          What’s new
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setCreditsOpen(true)}>
          Credits
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => safeOpenUrl("https://github.com/volnei/reviewly")}
        >
          Source on GitHub
        </Button>
      </div>
      <CreditsDialog open={creditsOpen} onOpenChange={setCreditsOpen} />
    </div>
  );
}

type TeamsWorkspace = {
  readonly organization: TeamsBillingAccount["organization"];
  readonly billing: TeamBilling;
  readonly inbox: TeamsInbox | null;
};

function billingStatusLabel(billing: TeamBilling): string {
  if (!billing.configured) return "Unavailable";
  if (billing.complimentary) return "Complimentary";
  if (billing.cancelAtPeriodEnd) return "Cancels at period end";
  switch (billing.status) {
    case "active":
      return "Active";
    case "trialing":
      return "Trial";
    case "past_due":
      return "Payment due";
    case "canceled":
      return "Canceled";
    default:
      return "Not subscribed";
  }
}

function TeamsSettings() {
  const teams = useTeams();
  const [connecting, setConnecting] = useState(false);
  const [deviceCode, setDeviceCode] = useState<string | null>(null);
  const connectingRef = useRef(false);
  const [addingWorkspace, setAddingWorkspace] = useState(false);
  const [billingAction, setBillingAction] = useState<string | null>(null);
  const [integrationAction, setIntegrationAction] = useState<string | null>(null);
  const [integrationOrganizationId, setIntegrationOrganizationId] = useState("");
  const billingAccounts = useTeamsBilling();
  const paidAccounts = useMemo(
    () => billingAccounts.data?.filter((account) => account.billing.access) ?? [],
    [billingAccounts.data],
  );
  const inboxes = useEffectQuery(
    ["teams", "inboxes", paidAccounts.map((account) => account.organization.id).join(",")],
    Effect.flatMap(Teams, (service) =>
      Effect.forEach(
        paidAccounts,
        ({ organization }) =>
          service
            .inbox(organization.id)
            .pipe(Effect.map((inbox) => ({ organizationId: organization.id, inbox }))),
        { concurrency: 3 },
      ),
    ),
    { enabled: paidAccounts.length > 0 },
  );
  const inboxByOrganization = new Map(
    inboxes.data?.map(({ organizationId, inbox }) => [organizationId, inbox] as const) ?? [],
  );
  const workspaces: ReadonlyArray<TeamsWorkspace> | undefined = billingAccounts.data?.map(
    ({ organization, billing }) => ({
      organization,
      billing,
      inbox: billing.access ? (inboxByOrganization.get(organization.id) ?? null) : null,
    }),
  );
  const sharedQueuesPending =
    billingAccounts.isPending || (paidAccounts.length > 0 && inboxes.isPending);
  const sharedQueuesError = billingAccounts.isError || inboxes.isError;
  useEffect(() => {
    if (!paidAccounts.some(({ organization }) => organization.id === integrationOrganizationId)) {
      setIntegrationOrganizationId(paidAccounts[0]?.organization.id ?? "");
    }
  }, [integrationOrganizationId, paidAccounts]);
  const integrationOrganization = paidAccounts.find(
    ({ organization }) => organization.id === integrationOrganizationId,
  )?.organization;
  const integrations = useEffectQuery(
    ["teams", "integrations", integrationOrganizationId],
    Effect.flatMap(Teams, (service) => service.integrations(integrationOrganizationId)),
    { enabled: teams.signedIn && !!integrationOrganization, staleTime: 10_000 },
  );
  useEffect(() => {
    const refresh = () => void integrations.refetch();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [integrations.refetch]);

  useEffect(() => {
    if (!teams.signedIn) return;
    const refresh = () => {
      void run(Effect.flatMap(Teams, (service) => service.bootstrap)).catch(() => {});
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [teams.signedIn]);

  const openBilling = async (workspace: TeamsBillingAccount) => {
    if (billingAction) return;
    const { organization, billing } = workspace;
    if (billing.complimentary) return;
    setBillingAction(organization.id);
    try {
      const answer = await run(
        Effect.flatMap(Teams, (service) =>
          billing.access
            ? service.billingPortal(organization.id)
            : service.checkout(organization.id),
        ),
      );
      safeOpenUrl(answer.url);
    } catch (error) {
      toast.fail("Couldn’t open billing", error);
    } finally {
      setBillingAction(null);
    }
  };

  const connect = async () => {
    if (connectingRef.current) return;
    connectingRef.current = true;
    setConnecting(true);
    try {
      const link = await run(Effect.flatMap(Teams, (service) => service.linkStart));
      setDeviceCode(link.user_code);
      safeOpenUrl(link.authorize_url);
      const deadline = Date.now() + link.expires_in * 1000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, link.interval * 1000));
        const answer = await run(
          Effect.flatMap(Teams, (service) => service.linkPoll(link.link_id, link.device_code)),
        );
        if (answer.status === "authorized") {
          toast.done("Reviewly Teams connected");
          return;
        }
      }
      throw new Error("The sign-in window expired. Try again.");
    } catch (error) {
      toast.fail("Couldn’t connect Reviewly Teams", error);
    } finally {
      setDeviceCode(null);
      connectingRef.current = false;
      setConnecting(false);
    }
  };

  const connectIntegration = async (provider: "gitlab" | "slack") => {
    if (!integrationOrganizationId || integrationAction) return;
    setIntegrationAction(provider);
    try {
      const answer = await run(
        Effect.flatMap(Teams, (service) =>
          service.integrationStart(integrationOrganizationId, provider),
        ),
      );
      safeOpenUrl(answer.url);
    } catch (error) {
      toast.fail(`Couldn’t connect ${provider === "gitlab" ? "GitLab" : "Slack"}`, error);
    } finally {
      setIntegrationAction(null);
    }
  };

  const addWorkspace = async () => {
    if (addingWorkspace) return;
    setAddingWorkspace(true);
    try {
      const url = await run(Effect.flatMap(Teams, (service) => service.installUrl));
      safeOpenUrl(url);
    } catch (error) {
      toast.fail("Couldn’t add a Teams workspace", error);
    } finally {
      setAddingWorkspace(false);
    }
  };

  return (
    <>
      <Section
        title="Teams connection"
        blurb="Your GitHub credential stays on this Mac. Teams receives a separate, revocable Reviewly session."
      >
        {teams.loading ? (
          <div className="teams-connection-state" aria-live="polite">
            <span className="teams-status-dot" />
            <div>
              <p>Checking the connection…</p>
              <span>Your local GitHub workflow remains available.</span>
            </div>
          </div>
        ) : teams.signedIn ? (
          <div className="teams-connection-state">
            <span className="teams-status-dot is-connected" />
            <div className="min-w-0 flex-1">
              <p>Connected</p>
              <span>
                {teams.organizations.length
                  ? `${teams.organizations.length} Teams ${teams.organizations.length === 1 ? "workspace" : "workspaces"} connected`
                  : "Add a workspace to create its shared queue."}
              </span>
            </div>
            <div className="teams-connection-actions">
              <Button
                variant="outline"
                size="sm"
                disabled={addingWorkspace}
                onClick={() => void addWorkspace()}
              >
                <Plus aria-hidden />
                {addingWorkspace ? "Opening…" : "Add workspace"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  run(Effect.flatMap(Teams, (service) => service.signOut)).catch((error) =>
                    toast.fail("Couldn’t disconnect Teams", error),
                  )
                }
              >
                Disconnect
              </Button>
            </div>
          </div>
        ) : (
          <div className="teams-connect-prompt">
            <div>
              <p>Bring your team’s review queue into Reviewly.</p>
              <span>
                Sign in in your browser, then return here. The desktop app never receives your
                GitHub OAuth token.
              </span>
            </div>
            <div className="flex items-center gap-3">
              {deviceCode ? (
                <code className="rounded-lg border border-border bg-muted px-3 py-2 font-mono text-sm font-semibold tracking-[.14em]">
                  {deviceCode}
                </code>
              ) : null}
              <Button size="sm" disabled={connecting} onClick={() => void connect()}>
                {connecting ? "Enter this code in your browser" : "Connect Teams"}
              </Button>
            </div>
          </div>
        )}
      </Section>

      {teams.signedIn ? (
        <Section
          title="Integrations"
          blurb="Connect the places where code changes happen and where reviewers coordinate."
        >
          {paidAccounts.length > 1 ? (
            <div className="teams-integration-scope">
              <span>Workspace</span>
              <Select
                value={integrationOrganizationId}
                onValueChange={(value) => value && setIntegrationOrganizationId(value)}
              >
                <SelectTrigger aria-label="Integration workspace">
                  <SelectValue>
                    {integrationOrganization?.displayName ?? integrationOrganization?.login}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {paidAccounts.map(({ organization }) => (
                    <SelectItem key={organization.id} value={organization.id}>
                      {organization.displayName ?? organization.login}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
          {billingAccounts.isPending ? (
            <p className="teams-inline-state">Checking plan access…</p>
          ) : paidAccounts.length === 0 ? (
            <p className="teams-inline-state">
              Integrations are available after Teams is enabled for a workspace.
            </p>
          ) : integrations.isPending ? (
            <p className="teams-inline-state">Loading integrations…</p>
          ) : integrations.isError ? (
            <div className="teams-inline-error">
              <p>Couldn’t load integrations.</p>
              <Button variant="ghost" size="sm" onClick={() => void integrations.refetch()}>
                Retry
              </Button>
            </div>
          ) : (
            <div className="teams-integration-list">
              <IntegrationRow
                icon={GitFork}
                name="GitLab"
                description="Merge requests, discussions and approvals from GitLab.com."
                integration={integrations.data?.integrations.find(
                  (integration) => integration.provider === "gitlab",
                )}
                busy={integrationAction === "gitlab"}
                onConnect={() => void connectIntegration("gitlab")}
              />
              <IntegrationRow
                icon={MessageSquareText}
                name="Slack"
                description="Assignments, reminders and review actions in your team workspace."
                integration={integrations.data?.integrations.find(
                  (integration) => integration.provider === "slack",
                )}
                busy={integrationAction === "slack"}
                onConnect={() => void connectIntegration("slack")}
              />
            </div>
          )}
        </Section>
      ) : null}

      {teams.signedIn ? (
        <Section
          title="Plan and billing"
          blurb="Reviewly Teams is $8 per member each month. Billing is managed securely by Stripe."
        >
          {billingAccounts.isPending ? (
            <p className="teams-inline-state">Loading billing…</p>
          ) : billingAccounts.isError ? (
            <div className="teams-inline-error">
              <p>Couldn’t load billing.</p>
              <Button variant="ghost" size="sm" onClick={() => void billingAccounts.refetch()}>
                Retry
              </Button>
            </div>
          ) : billingAccounts.data?.length ? (
            <div className="teams-billing-list">
              {billingAccounts.data.map((workspace) => {
                const { organization, billing } = workspace;
                const total = billing.complimentary
                  ? 0
                  : (billing.memberCount * billing.price.unitAmount) / 100;
                const busy = billingAction === organization.id;
                return (
                  <div className="teams-billing-row" key={organization.id}>
                    <div className="min-w-0 flex-1">
                      <div className="teams-billing-title">
                        <p>{organization.displayName ?? organization.login}</p>
                        <span className={cn(billing.access && "is-active")}>
                          {billingStatusLabel(billing)}
                        </span>
                      </div>
                      <span>
                        {billing.memberCount} {billing.memberCount === 1 ? "member" : "members"} ·{" "}
                        {billing.complimentary
                          ? "Free Teams access"
                          : `$${total.toFixed(0)} / month`}
                      </span>
                    </div>
                    <div
                      className="teams-billing-price"
                      aria-label="Eight dollars per user monthly"
                    >
                      <strong>{billing.complimentary ? "$0" : "$8"}</strong>
                      <span>{billing.complimentary ? "complimentary" : "user / month"}</span>
                    </div>
                    {APP_STORE ? (
                      <span className="teams-inline-state">
                        {billing.access
                          ? "Managed by your organization"
                          : "Organization plan required"}
                      </span>
                    ) : billing.complimentary ? (
                      <span className="teams-inline-state">Included for you</span>
                    ) : billing.canManage ? (
                      <Button
                        variant={billing.access ? "outline" : "default"}
                        size="sm"
                        disabled={!billing.configured || busy}
                        onClick={() => void openBilling(workspace)}
                      >
                        {!billing.configured
                          ? "Payments unavailable"
                          : busy
                            ? "Opening…"
                            : billing.access
                              ? "Manage billing"
                              : "Subscribe"}
                      </Button>
                    ) : (
                      <span className="teams-inline-state">Admin only</span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="teams-inline-state">Connect a GitHub organization to start a plan.</p>
          )}
        </Section>
      ) : null}

      {teams.signedIn ? (
        <Section
          title="Shared queues"
          blurb="A live read-only snapshot from the repositories selected in the GitHub App."
        >
          {sharedQueuesPending ? (
            <p className="teams-inline-state">Loading shared queues…</p>
          ) : sharedQueuesError ? (
            <div className="teams-inline-error">
              <p>Couldn’t load the shared queues.</p>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void billingAccounts.refetch();
                  if (paidAccounts.length > 0) void inboxes.refetch();
                }}
              >
                Retry
              </Button>
            </div>
          ) : workspaces?.length ? (
            <div className="teams-org-list">
              {workspaces.map(({ organization, billing, inbox }) => {
                if (!inbox) {
                  return (
                    <div className="teams-org-row" key={organization.id}>
                      <div className="teams-org-mark" aria-hidden>
                        {organization.login.slice(0, 1).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p>{organization.displayName ?? organization.login}</p>
                        <span>@{organization.login} · subscription required</span>
                      </div>
                      <div className="teams-org-counts">
                        <strong>—</strong>
                        <span>{billingStatusLabel(billing)}</span>
                      </div>
                    </div>
                  );
                }
                const open = inbox.pulls.filter((pull) => pull.state === "open").length;
                const needsAttention = inbox.pulls.filter(
                  (pull) =>
                    pull.state === "open" &&
                    (pull.ciState === "failure" ||
                      pull.reviewDecision === "CHANGES_REQUESTED" ||
                      pull.mergeableState === "dirty"),
                ).length;
                return (
                  <div className="teams-org-row" key={organization.id}>
                    <div className="teams-org-mark" aria-hidden>
                      {organization.login.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p>{organization.displayName ?? organization.login}</p>
                      <span>
                        @{organization.login} · {organization.role}
                      </span>
                    </div>
                    <div className="teams-org-counts">
                      <strong>{open}</strong>
                      <span>{open === 1 ? "open PR" : "open PRs"}</span>
                    </div>
                    <div
                      className={cn("teams-org-counts", needsAttention > 0 && "needs-attention")}
                    >
                      <strong>{needsAttention}</strong>
                      <span>need attention</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="teams-inline-state">
              No GitHub account is connected yet. Install the Reviewly Teams GitHub App, then sign
              in again to attach it.
            </p>
          )}
        </Section>
      ) : null}

      {teams.signedIn ? <FastLaneSettings /> : null}
    </>
  );
}

function IntegrationRow({
  icon: Icon,
  name,
  description,
  integration,
  busy,
  onConnect,
}: {
  icon: typeof GitFork;
  name: string;
  description: string;
  integration: import("@/effect/schema").TeamIntegration | undefined;
  busy: boolean;
  onConnect: () => void;
}) {
  const connected = integration?.connection?.status === "active";
  const configured = integration?.configured !== false;
  const status = connected ? "Connected" : configured ? "Not connected" : "Setup required";
  return (
    <div className="teams-integration-row">
      <Icon size={17} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="teams-integration-title">
          <p>{name}</p>
          <span className={cn(connected && "is-connected")}>{status}</span>
        </div>
        <span>
          {connected
            ? (integration.connection?.displayName ?? description)
            : !configured
              ? `${name} OAuth is not configured on the Reviewly Teams server yet.`
              : description}
        </span>
      </div>
      <Button
        variant={connected ? "ghost" : "outline"}
        size="sm"
        disabled={busy || !configured}
        onClick={onConnect}
      >
        {busy
          ? "Opening…"
          : connected
            ? "Reconnect"
            : configured
              ? `Connect ${name}`
              : "Server setup"}
      </Button>
    </div>
  );
}

function Section({
  title,
  blurb,
  children,
}: {
  title: string;
  blurb?: string;
  children: ReactNode;
}) {
  return (
    <Card className="settings-card">
      <div className="settings-card-heading">
        <h2>{title}</h2>
        {blurb ? <p>{blurb}</p> : null}
      </div>
      <div className="settings-card-body">{children}</div>
    </Card>
  );
}
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <CossField className="settings-field">
      <div className="settings-field-copy">
        <FieldLabel>{label}</FieldLabel>
        {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      </div>
      <div className="settings-field-control">{children}</div>
    </CossField>
  );
}
function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <CossField className="settings-toggle">
      <div className="settings-field-copy">
        <FieldLabel>{label}</FieldLabel>
        {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      </div>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={label} />
    </CossField>
  );
}
function Choice<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: ReadonlyArray<{ value: T; label: string; hint?: string }>;
  inline?: boolean;
}) {
  const selected = options.find((o) => o.value === value);
  return (
    <div className="settings-choice">
      <Select
        value={value}
        onValueChange={(v) => {
          if (v !== null) onChange(v);
        }}
      >
        <SelectTrigger size="sm">
          <SelectValue>{selected?.label ?? value}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {selected?.hint ? <p className="settings-choice-hint">{selected.hint}</p> : null}
    </div>
  );
}

function WatchedRepos({
  repos,
  onChange,
}: {
  repos: ReadonlyArray<string>;
  onChange: (r: string[]) => Promise<void>;
}) {
  const all = useEffectQuery(
    ["repos"],
    Effect.flatMap(GitHub, (g) => g.repos),
  );
  const [draft, setDraft] = useState("");
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const candidates = (all.data ?? []).filter(
    (r) => !repos.some((watched) => watched.toLowerCase() === r.toLowerCase()),
  );
  const slug = parseRepository(draft);
  const duplicate = !!slug && repos.some((r) => r.toLowerCase() === slug.toLowerCase());
  const change = async (next: string[], clear = false) => {
    if (busy) return;
    setBusy(true);
    try {
      await onChange(next);
      if (clear) setDraft("");
    } catch {
      /* The parent reports the failed backend update. */
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section
      title="Watched repositories"
      blurb="Pull requests from these repositories appear in your workspace."
    >
      <div className="settings-repo-list">
        {repos.map((repo) => (
          <div key={repo} className="settings-repo-row">
            <FolderGit2 size={16} className="text-ink-3" />
            <div>
              <span>{repo.split("/").pop()}</span>
              <small>{repo}</small>
            </div>
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={busy}
              aria-label={`Stop watching ${repo}`}
              onClick={() => void change(repos.filter((r) => r !== repo))}
            >
              <X size={13} />
            </Button>
          </div>
        ))}
        {!repos.length ? (
          <p className="text-[12px] text-ink-3">No repositories watched yet. Add one below.</p>
        ) : null}
      </div>
      <form
        className="settings-repo-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (slug && !duplicate) void change([...repos, slug], true);
        }}
      >
        <Input
          size="sm"
          aria-label="Repository name or URL"
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="owner/repository or GitHub URL"
          className="min-w-0 flex-1"
        />
        <Button variant="outline" size="sm" type="submit" disabled={busy || !slug || duplicate}>
          {busy ? "Updating…" : "Add repository"}
        </Button>
        {duplicate ? (
          <p className="w-full text-[11px] text-ink-3">This repository is already watched.</p>
        ) : null}
      </form>
      {candidates.length ? (
        <div>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setMore((m) => !m)}>
            {more ? "Hide suggestions" : `Browse ${candidates.length} available repositories`}
          </Button>
          {more ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {candidates.map((repo) => (
                <Button
                  key={repo}
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void change([...repos, repo])}
                >
                  {repo}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {all.isError ? (
        <p className="text-[11px] text-ink-3">
          Repository suggestions are unavailable. You can still add a repository by name.
        </p>
      ) : null}
    </Section>
  );
}

const OPENAI_PRESETS = [
  { label: "Ollama", baseUrl: "http://localhost:11434/v1", model: "qwen2.5-coder" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-chat" },
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
];

function AiKeyField() {
  const qc = useQueryClient();
  const queryKey = ["ai", "key-status"] as const;
  const status = useEffectQuery(queryKey, Effect.flatMap(Ai, (ai) => ai.keyStatus), { retry: false });
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (key?: string) => {
    setBusy(true);
    try {
      await run(Effect.flatMap(Ai, (ai) => key === undefined ? ai.clearKey : ai.setKey(key)));
      setDraft("");
      qc.setQueryData(queryKey, key !== undefined);
    } catch (error) {
      toast.fail(key === undefined ? "Could not clear the AI API key" : "Could not save the AI API key", error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Field label="API key" hint="Stored in your OS credential store. Local servers may work without a key.">
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim() && !busy && !status.isFetching) void save(draft.trim());
        }}
      >
        <Input
          size="sm"
          type="password"
          aria-label="AI API key"
          placeholder={status.data ? "Enter replacement key" : "Enter API key"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          autoComplete="off"
          disabled={busy}
        />
        <Button size="sm" variant="outline" type="submit" disabled={busy || status.isFetching || !draft.trim()}>
          {status.data ? "Replace key" : "Save key"}
        </Button>
        {status.data || status.isError ? (
          <Button
            size="sm"
            variant="outline"
            type="button"
            disabled={busy || status.isFetching}
            onClick={() => void save()}
          >
            Clear key
          </Button>
        ) : null}
        {status.isError ? (
          <p role="alert" className="w-full text-[12px] text-del">
            {status.error.message}{" "}
            <button type="button" className="underline" onClick={() => void status.refetch()}>
              Retry
            </button>
          </p>
        ) : (
          <p role="status" className="w-full text-[12px] text-ink-3">
            {status.isPending ? "Checking the credential store…" : status.data ? "Key saved." : "No key saved."}
          </p>
        )}
      </form>
    </Field>
  );
}

const INSTALL: Record<string, string> = {
  cursor: "curl https://cursor.com/install -fsS | bash && cursor-agent login",
  claude: "npm i -g @anthropic-ai/claude-code",
  codex: "npm i -g @openai/codex",
  agy: "antigravity.google/download (macOS, Windows, Linux)",
  gemini: "npm i -g @google/gemini-cli",
};

/** Whether the provider answers from this machine, asked when it is picked. */
function ProviderStatus({ provider, ai }: { provider: string; ai: Prefs["ai"] }) {
  const [ok, setOk] = useState<boolean | null>(null);
  useEffect(() => {
    if (provider === "openai") return;
    let on = true;
    setOk(null);
    run(Effect.flatMap(Ai, (a) => a.available(provider)))
      .then((v) => on && setOk(v))
      .catch(() => on && setOk(false));
    return () => {
      on = false;
    };
  }, [provider]);
  if (provider === "openai")
    return (
      <p className="mt-2 text-[12px] text-ink-3">
        {ai.baseUrl && ai.model
          ? `Configured: ${ai.model} at ${ai.baseUrl}.`
          : "Needs a base URL and a model."}
      </p>
    );
  return (
    <p className="mt-2 flex items-center gap-2 text-[12px] text-ink-3">
      <span
        className={cn(
          "size-1.5 rounded-full",
          ok === null ? "animate-pulse bg-ink-3" : ok ? "bg-add" : "bg-del",
        )}
        aria-hidden
      />
      {ok === null
        ? "Checking…"
        : ok
          ? `${providerName(provider)} answers from this machine.`
          : "Not found on this machine. Install it: "}
      {ok === false ? (
        <code className="mono selectable text-ink-2">{INSTALL[provider]}</code>
      ) : null}
    </p>
  );
}

/** Your year on GitHub in two numbers. */
function ActivityChips({ login }: { login: string }) {
  const activity = useEffectQuery(
    ["activity", login],
    Effect.flatMap(GitHub, (g) => g.activity(login)),
    { staleTime: 3_600_000 },
  );
  if (!activity.data) return null;
  return (
    <span className="tnum ml-2 text-ink-3">
      · <span className="text-ink-2">{activity.data.commits}</span> commits ·{" "}
      <span className="text-ink-2">{activity.data.mergedPrs}</span> merged this year
    </span>
  );
}
