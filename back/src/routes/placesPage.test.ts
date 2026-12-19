import { expect, test } from "bun:test";
import { onRequest } from "../../../functions/places/[[path]]";
import { countryCode, placePath, parsePlacePage, type CityPage } from "../../../shared/places";

const shell = await Bun.file(new URL("../../../front/index.html", import.meta.url)).text();
const slug = "utrecht-netherlands";
const city: CityPage = {
  kind: "city",
  place: { slug, name: "Utrecht </script><script>attack()", count: 343, nameFr: null },
  country: { slug: "in-nld", name: "Netherlands", nameFr: "Pays-Bas", count: 139 },
  indexable: true,
  page: 1,
  bounds: [4.97, 52.026, 5.195, 52.142],
  count: 343,
  statuses: [],
  projects: [],
};

async function render(path: string, data: unknown, status = 200) {
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json(data, { status }),
  });
  try {
    return await onRequest({
      request: new Request("https://urbanistmap.org" + path),
      env: { ASSETS: { fetch: async () => new Response(shell) }, BACKEND_API_URL: api.url.origin },
    });
  } finally {
    await api.stop(true);
  }
}

test("country routes use ISO codes and do not consume place slugs", () => {
  expect(countryCode("in-jpn")).toBe("JPN");
  expect(countryCode("in-chn")).toBe("CHN");
  expect(countryCode("tokyo-japan")).toBeNull();
  expect(parsePlacePage("01")).toBeNull();
  expect(parsePlacePage("2")).toBe(2);
});

test("city shell has one canonical, the map bounds and inert bootstrap data", async () => {
  const response = await render(placePath(slug), city);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html.match(/rel="canonical"/g)).toHaveLength(1);
  expect(html).toContain('href="https://urbanistmap.org/places/utrecht-netherlands"');
  expect(html).toContain('content="index,follow"');
  expect(html).toContain('name="deeplink-bounds" content="4.97,52.026,5.195,52.142"');
  expect(html).not.toContain("<script>attack()");
  const payload = html.match(/id="initial-places" type="application\/json">([^<]+)</)?.[1];
  expect(JSON.parse(payload ?? "null")).toEqual(city);
});

test("directory, pagination, missing pages and upstream failures have distinct responses", async () => {
  const directory = await render("/places", { kind: "directory", countries: [city.country] });
  expect(await directory.text()).toContain('href="https://urbanistmap.org/places"');
  const country = await render("/places/in-nld", {
    kind: "country",
    country: city.country,
    places: [city.place],
  });
  expect(await country.text()).toContain('href="https://urbanistmap.org/places/in-nld"');
  const small = await render("/places/in-nld", {
    kind: "country",
    country: { ...city.country, count: 1 },
    places: [city.place],
  });
  expect(small.status).toBe(200);
  expect(await small.text()).toContain('name="robots" content="noindex"');
  const next = await render(placePath(slug, 2), { ...city, page: 2, indexable: false });
  const html = await next.text();
  expect(html).toContain('name="robots" content="noindex"');
  expect(html).toContain('href="https://urbanistmap.org/places/utrecht-netherlands?page=2"');
  expect((await render("/places/unknown", null, 404)).status).toBe(404);
  expect((await render("/places/other", city)).status).toBe(503);
  expect((await render(placePath(slug) + "?page=0", city)).status).toBe(404);
  expect((await render(placePath(slug), null, 500)).status).toBe(503);
});
