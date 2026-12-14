import { useEffect, useState } from "react";

const htmlDataPrefix = "data:text/html;charset=UTF-8;base64,";
const secureConfig = [
  "secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "maxEdges",
  "htmlLabels", "theme", "themeCSS", "themeVariables", "fontFamily",
];

let nextId = 0;
let renderQueue: Promise<unknown> = Promise.resolve();

function extractSvg(rendered: string) {
  const template = document.createElement("template");
  template.innerHTML = rendered;
  const frameSource = template.content.querySelector("iframe")?.getAttribute("src");
  if (!frameSource?.startsWith(htmlDataPrefix)) throw new Error("Missing Mermaid frame");

  const bytes = Uint8Array.from(atob(frameSource.slice(htmlDataPrefix.length)), (char) => char.charCodeAt(0));
  template.innerHTML = new TextDecoder().decode(bytes);
  const svg = template.content.querySelector("svg");
  if (!svg) throw new Error("Missing Mermaid diagram");
  return new XMLSerializer().serializeToString(svg);
}

function renderDiagram(source: string, dark: boolean, isCurrent: () => boolean) {
  // Mermaid owns global configuration. Complete each render before changing it.
  const render = renderQueue.then(async () => {
    if (!isCurrent()) return;
    const { default: mermaid } = await import("mermaid");
    if (!isCurrent()) return;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "sandbox",
      htmlLabels: false,
      suppressErrorRendering: true,
      theme: dark ? "dark" : "default",
      secure: secureConfig,
    });
    const { svg } = await mermaid.render(`reviewly-mermaid-${++nextId}`, source);
    // Display an SVG image so the rendered diagram cannot run scripts or handle clicks.
    return new Blob([extractSvg(svg)], { type: "image/svg+xml" });
  });
  renderQueue = render.catch(() => undefined);
  return render;
}

function isDarkTheme() {
  return document.documentElement.classList.contains("dark");
}

export function MermaidDiagram({ source }: { source: string }) {
  const [dark, setDark] = useState(isDarkTheme);
  const [imageUrl, setImageUrl] = useState<string | null>();

  useEffect(() => {
    const observer = new MutationObserver(() => setDark(isDarkTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    let url: string | undefined;
    setImageUrl(undefined);
    void renderDiagram(source, dark, () => active).then((svg) => {
      if (!active || !svg) return;
      url = URL.createObjectURL(svg);
      setImageUrl(url);
    }).catch(() => {
      if (active) setImageUrl(null);
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, dark]);

  if (imageUrl === null) {
    return (
      <div>
        <p>Couldn’t render this Mermaid diagram.</p>
        <pre><code>{source}</code></pre>
      </div>
    );
  }
  if (!imageUrl) return <p role="status">Rendering Mermaid diagram…</p>;
  return <img src={imageUrl} alt="Mermaid diagram" onError={() => setImageUrl(null)} />;
}
