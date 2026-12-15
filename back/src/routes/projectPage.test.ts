import { expect, test } from "bun:test";
import superjson from "superjson";
import { onRequest } from "../../../functions/project/[slug]";
import { replaceProjectHead } from "../../../shared/projectHead";

const shell = await Bun.file(new URL("../../../front/index.html", import.meta.url)).text();
const slug = "purple-line-maryland-w5973799";
const canonical = "https://urbanistmap.org/project/" + slug;

async function render(status: number, data: unknown, html = shell) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json(data, { status }),
  });
  try {
    return await onRequest({
      request: new Request(canonical),
      params: { slug },
      env: {
        ASSETS: { fetch: async () => new Response(html) },
        BACKEND_API_URL: server.url.origin,
      },
    });
  } finally {
    await server.stop(true);
  }
}

test("project data stays inert and metadata replaces the defaults inside the real head", async () => {
  const name = 'Maryland </script><script id="unexpected"> & $&';
  const initialData = superjson.stringify({ found: true, project: { name, slug } });
  const html = shell.replace("<head>", "<head><script>// before <body> parses\n</script>");
  const response = await render(
    200,
    {
      status: "ok",
      name,
      slug,
      canonical,
      indexable: true,
      initialData,
      dates: [],
      location: { label: null },
    },
    html,
  );
  expect(response.status).toBe(200);
  let payload = "";
  const titles: string[] = [];
  const robots: string[] = [];
  const links: string[] = [];
  const parsed = new HTMLRewriter()
    .on("head title", {
      element() {
        titles.push("title");
      },
    })
    .on('head meta[name="robots"]', {
      element(el) {
        robots.push(el.getAttribute("content") ?? "");
      },
    })
    .on('head link[rel="canonical"]', {
      element(el) {
        links.push(el.getAttribute("href") ?? "");
      },
    })
    .on('head script#initial-project[type="application/json"]', {
      text(chunk) {
        payload += chunk.text;
      },
    })
    .transform(response);
  const output = await parsed.text();
  expect(titles).toHaveLength(1);
  expect(robots).toEqual(["index,follow"]);
  expect(links).toEqual([canonical]);
  expect(output).not.toContain('<script id="unexpected">');
  expect(output).not.toContain("project-summary");
  expect(JSON.parse(payload)).toEqual(JSON.parse(initialData));
});

test("gone, missing and transient failures retain their HTTP status", async () => {
  for (const [status, kind] of [
    [410, "gone"],
    [404, "not_found"],
    [503, "error"],
  ] as const) {
    const response = await render(status, { status: kind });
    expect(response.status).toBe(status);
    if (status !== 503) expect(await response.text()).toContain('name="robots" content="noindex"');
  }
});

test("a missing or ambiguous metadata slot cannot silently serve a generic project page", () => {
  expect(replaceProjectHead(shell + shell, "")).toBeNull();
  expect(replaceProjectHead("<head></head>", "")).toBeNull();
});
