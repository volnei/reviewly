import { expect, test } from "bun:test";
import { orderByPath } from "../src/features/pr/file-order";

test("review order follows alphabetical folders first at every level", () => {
  const paths = [
    "README.md",
    "tests/a.ts",
    "src/z.ts",
    "scripts/deploy.sh",
    "src/lib/inner.ts",
    "docs/guide.md",
    "src/deps/one.ts",
    "scripts/check.sh",
    "src/A.ts",
    "package.json",
  ];
  const files = paths.map((filename) => ({ filename }));

  expect(orderByPath(files).map((file) => file.filename)).toEqual([
    "docs/guide.md",
    "scripts/check.sh",
    "scripts/deploy.sh",
    "src/deps/one.ts",
    "src/lib/inner.ts",
    "src/A.ts",
    "src/z.ts",
    "tests/a.ts",
    "package.json",
    "README.md",
  ]);
  expect(files.map((file) => file.filename)).toEqual(paths);
});

test("keeps differently cased directories separate", () => {
  const files = ["src/z.ts", "Src/b.ts", "src/a.ts", "Src/c.ts"].map((filename) => ({ filename }));
  expect(orderByPath(files).map((file) => file.filename)).toEqual([
    "Src/b.ts",
    "Src/c.ts",
    "src/a.ts",
    "src/z.ts",
  ]);
});
