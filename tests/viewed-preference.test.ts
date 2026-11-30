import { expect, test } from "bun:test";

import { decodePrefs } from "../src/effect/services/Prefs";

test("automatic Viewed requires a fresh opt-in", () => {
  expect(decodePrefs({}).autoMarkViewedOnScroll).toBe(false);
  expect(decodePrefs({ autoMarkRead: true }).autoMarkViewedOnScroll).toBe(false);
  expect(decodePrefs({ autoMarkViewedOnScroll: true }).autoMarkViewedOnScroll).toBe(true);
});
