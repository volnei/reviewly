import { describe, expect, test } from "bun:test";

import { CONTRIBUTORS } from "@/app/credits";

describe("Credits", () => {
  test("credits every contributor with a unique GitHub profile", () => {
    expect(CONTRIBUTORS.map((contributor) => contributor.handle)).toEqual([
      "@volnei",
      "@L0GYKAL",
      "@sean-brydon",
      "@Praashh",
      "@juanstiza",
    ]);
    expect(new Set(CONTRIBUTORS.map((contributor) => contributor.profile)).size).toBe(
      CONTRIBUTORS.length,
    );
    expect(
      CONTRIBUTORS.every((contributor) => contributor.profile.startsWith("https://github.com/")),
    ).toBe(true);
  });
});
