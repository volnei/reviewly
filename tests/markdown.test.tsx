import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "../src/features/pr/markdown";

describe("Markdown", () => {
  test("renders fenced code in PR descriptions without enabling diagram previews", () => {
    const source = "```mermaid\nflowchart TD\n  A --> B\n```";

    const html = renderToStaticMarkup(<Markdown>{source}</Markdown>);

    expect(html).toContain('<pre><code class="language-mermaid">');
    expect(html).toContain("A --&gt; B");
  });
});
