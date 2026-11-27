import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { Effect, Layer, Schema } from "effect";
import { TauriError } from "../src/effect/errors";
import { Ai, AiLive } from "../src/effect/services/Ai";
import {
  decodePrefs,
  finishLegacyAiKeyMigration,
  legacyAiKey,
  PrefsLive,
  prefsStore,
  readAheadDestination,
  readAheadEnabled,
} from "../src/effect/services/Prefs";
import { Tauri, type TauriShape } from "../src/effect/Tauri";
import { queuePrereads } from "../src/features/list/preread";

const prefsKey = "reviewly.v2.prefs";

async function withStoredPrefs(raw: object, fn: (stored: () => string) => void | Promise<void>) {
  let serialized = JSON.stringify(raw);
  const before = prefsStore.get();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => (key === prefsKey ? serialized : null),
      setItem: (key: string, value: string) => {
        if (key === prefsKey) serialized = value;
      },
    },
  });
  try {
    await fn(() => serialized);
  } finally {
    prefsStore.set(before);
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

test("an inherited read-ahead default does not queue any Inbox work", () => {
  const before = prefsStore.get();
  const qc = new QueryClient();
  try {
    prefsStore.set(decodePrefs({ ai: { provider: "claude", preread: true } }));
    queuePrereads(qc, ["octo/private#1"]);
    expect(readAheadEnabled(prefsStore.get().ai)).toBe(false);
    expect(prefsStore.get().ai.prereadNeedsConsent).toBe(true);
    expect(qc.getQueryCache().getAll()).toEqual([]);
  } finally {
    prefsStore.set(before);
    qc.clear();
  }
});

test("changing the read-ahead destination requires consent again", () => {
  const prefs = decodePrefs({ ai: { provider: "openai", baseUrl: "https://one.example/v1" } });
  const optedIn = { ...prefs.ai, prereadConsent: readAheadDestination(prefs.ai) };
  expect(readAheadEnabled(optedIn)).toBe(true);
  expect(readAheadEnabled({ ...optedIn, baseUrl: "https://two.example/v1" })).toBe(false);
  expect(readAheadEnabled({ ...optedIn, provider: "codex" })).toBe(false);
});

test("preferences retain an old key across writes until keychain migration succeeds", async () => {
  const raw = { ai: { provider: "openai", apiKey: "legacy-test-key", model: "local-model" } };
  await withStoredPrefs(raw, (stored) => {
    prefsStore.set(decodePrefs(raw));
    expect(prefsStore.get().ai).not.toHaveProperty("apiKey");
    expect(legacyAiKey()).toBe("legacy-test-key");
    prefsStore.update((p) => ({ ...p, zoom: 1.2 }));
    expect(legacyAiKey()).toBe("legacy-test-key");
    finishLegacyAiKeyMigration("legacy-test-key");
    expect(JSON.parse(stored())).toMatchObject({ ai: { model: "local-model", keyNeedsRotation: true }, zoom: 1.2 });
    expect(stored()).not.toContain("legacy-test-key");
    expect(JSON.parse(stored()).ai).not.toHaveProperty("apiKey");
    prefsStore.update((p) => ({ ...p, zoom: 1.3 }));
    expect(JSON.parse(stored()).ai).not.toHaveProperty("apiKey");
  });
});

test("AI key migration retries after a credential-store failure, then replacement and clear stay out of preferences", async () => {
  let storedKey: string | undefined;
  let migrationBlocked = true;
  const backend = Layer.succeed(Tauri, {
    native: true,
    invoke: <A>(cmd: string, args: Record<string, unknown>, schema: Schema.Codec<A, unknown>) => {
      if (cmd === "ai_key_migrate" && migrationBlocked)
        return Effect.fail(new TauriError({ cmd, message: "Test credential store is locked." }));
      return Effect.sync(() => {
        switch (cmd) {
          case "ai_key_migrate":
            storedKey ??= String(args.key);
            return null;
          case "ai_key_set":
            storedKey = String(args.key);
            return null;
          case "ai_key_clear":
            storedKey = undefined;
            return null;
          case "ai_key_status":
            return storedKey !== undefined;
          default:
            throw new Error(`Unexpected test command: ${cmd}`);
        }
      }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(schema)), Effect.orDie);
    },
    events: () => { throw new Error("Unexpected event subscription"); },
    listen: () => { throw new Error("Unexpected event listener"); },
  } satisfies TauriShape);
  const services = AiLive.pipe(Layer.provide(Layer.mergeAll(backend, PrefsLive)));
  const run = <A, E>(effect: Effect.Effect<A, E, Ai>) =>
    Effect.runPromise(effect.pipe(Effect.provide(services)));
  const original = { ai: { provider: "openai", apiKey: "original-key" } };
  await withStoredPrefs(original, async (stored) => {
    prefsStore.set(decodePrefs(original));
    await expect(run(Effect.flatMap(Ai, (ai) => ai.migrateLegacyKey))).rejects.toThrow("locked");
    prefsStore.update((p) => ({ ...p, zoom: 1.4 }));
    expect(legacyAiKey()).toBe("original-key");

    migrationBlocked = false;
    expect(await run(Effect.flatMap(Ai, (ai) => ai.keyStatus))).toBe(true);
    expect(storedKey).toBe("original-key");
    expect(prefsStore.get().ai.keyNeedsRotation).toBe(true);
    expect(JSON.parse(stored()).ai).not.toHaveProperty("apiKey");

    await run(Effect.flatMap(Ai, (ai) => ai.setKey("replacement-key")));
    prefsStore.update((p) => ({ ...p, zoom: 1.5 }));
    expect(storedKey).toBe("replacement-key");
    expect(stored()).not.toContain("replacement-key");
    expect(JSON.parse(stored()).ai).not.toHaveProperty("apiKey");

    await run(Effect.flatMap(Ai, (ai) => ai.clearKey));
    expect(await run(Effect.flatMap(Ai, (ai) => ai.keyStatus))).toBe(false);
    expect(JSON.parse(stored()).ai).not.toHaveProperty("apiKey");

    await run(Effect.flatMap(Ai, (ai) => ai.setKey("new-key")));
    prefsStore.update((p) => ({ ...p, zoom: 1.6 }));
    expect(storedKey).toBe("new-key");
    expect(stored()).not.toContain("new-key");
    expect(JSON.parse(stored()).ai).not.toHaveProperty("apiKey");
  });
});
