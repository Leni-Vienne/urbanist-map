// Usage: bun run scripts/preview-seo.ts <slug> [backendUrl]
import { onRequest } from "../functions/project/[slug]";
import { existsSync, readFileSync } from "node:fs";

function ts(): string {
  return new Date().toISOString().slice(11, 23);
}

function log(message: string): void {
  console.log(`[${ts()}] ${message}`);
}

async function main(): Promise<void> {
  const slug = process.argv[2] ?? "";
  if (!slug) {
    console.error("Usage: bun run scripts/preview-seo.ts <slug> [backendUrl]");
    process.exit(1);
  }

  const backend = process.argv[3] ?? process.env.BACKEND_API_URL ?? "https://api.urbanistmap.org";

  const builtShell = "front/dist/index.html";
  const sourceShell = "front/index.html";
  const shellPath = existsSync(builtShell) ? builtShell : sourceShell;
  log(`Using shell: ${shellPath} (built shell ${existsSync(builtShell) ? "found" : "absent"})`);

  const shellHtml = readFileSync(shellPath, "utf8");

  log(`Fetching SEO JSON from ${backend}/seo/project/${slug} ...`);
  const context = {
    request: new Request(`https://urbanistmap.org/project/${slug}`),
    params: { slug },
    env: {
      BACKEND_API_URL: backend,
      ASSETS: {
        fetch: async () => new Response(shellHtml, { headers: { "Content-Type": "text/html" } }),
      },
    },
  };

  const response = await onRequest(context);
  const html = await response.text();
  log(`Function returned HTTP ${response.status}`);

  const headMatch = html.match(/<head>([\s\S]*?)<\/head>/i);
  const head = headMatch?.[1] ?? "";
  log(`Initial project payload: ${head.includes('id="initial-project"') ? "present" : "absent"}`);
  console.log(head.split('<script id="initial-project"')[0].trim().slice(-3000));
}

main().catch((error) => {
  console.error("Preview failed:", error);
  process.exit(1);
});
