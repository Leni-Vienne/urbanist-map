import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createRenderer, defineComponent, h, nextTick, ref, type App } from "vue";
import { useWikidataEntity, type WikidataEntity } from "./useWikidataEntity";

// This renderer exercises component setup without a DOM; host mutations are intentionally empty.
// oxlint-disable no-empty-function
const renderer = createRenderer<object, object>({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  insert() {},
  remove() {},
  setText() {},
  setElementText() {},
  patchProp() {},
  parentNode: () => null,
  nextSibling: () => null,
});
// oxlint-enable no-empty-function

const apps: App[] = [];
const originalFetch = globalThis.fetch;
const commonsPath = "https://commons.wikimedia.org/wiki/Special:FilePath/";

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount();
  globalThis.fetch = originalFetch;
});

function mountLookup(id: string, properties = ref({ wikidata: id })) {
  let entity = ref<WikidataEntity | null>(null);
  const app = renderer.createApp(
    defineComponent({
      setup() {
        entity = useWikidataEntity(properties).entity;
        return () => h("div");
      },
    }),
  );
  app.mount({});
  apps.push(app);
  return entity;
}

function entityResponse(id: string, filename = "Example.jpg") {
  return Response.json({
    entities: {
      [id]: {
        claims: {
          P18: [
            {
              mainsnak: { snaktype: "value", datavalue: { type: "string", value: filename } },
            },
          ],
        },
      },
    },
  });
}

async function flushRequests() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("useWikidataEntity", () => {
  test("finds a Commons image when an earlier Wikidata image claim has no value", async () => {
    const id = "Q900000010";
    spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        entities: {
          [id]: {
            claims: {
              P18: [
                { mainsnak: { snaktype: "novalue" } },
                {
                  mainsnak: {
                    snaktype: "value",
                    datavalue: { type: "string", value: "Archive façade.jpg" },
                  },
                },
              ],
            },
          },
        },
      }),
    );

    const entity = mountLookup(id);
    await flushRequests();
    expect(entity.value?.imageUrl).toBe(`${commonsPath}Archive_fa%C3%A7ade.jpg`);
  });

  test.each([
    {
      name: "HTTP failure",
      id: "Q900000001",
      failure: new Response(null, { status: 503 }),
    },
    {
      name: "network failure",
      id: "Q900000002",
      failure: new Error("Network unavailable"),
    },
    {
      name: "API error",
      id: "Q900000003",
      failure: Response.json({ error: { code: "maxlag" } }),
    },
  ])("retries after $name when another card mounts", async ({ id, failure }) => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(entityResponse(id));
    if (failure instanceof Error) fetchSpy.mockRejectedValueOnce(failure);
    else fetchSpy.mockResolvedValueOnce(failure);

    const first = mountLookup(id);
    await flushRequests();
    expect(first.value).toBeNull();

    const reopened = mountLookup(id);
    await flushRequests();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(reopened.value?.imageUrl).toBe(`${commonsPath}Example.jpg`);
  });

  test("reuses successful results across cards", async () => {
    const id = "Q900000004";
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(entityResponse(id));
    const first = mountLookup(id);
    await flushRequests();
    const reopened = mountLookup(id);
    await flushRequests();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(reopened.value).toEqual(first.value);
    expect(reopened.value?.imageUrl).toBe(`${commonsPath}Example.jpg`);
  });

  test("shares an in-flight request between card views", async () => {
    const id = "Q900000005";
    const { promise, resolve } = Promise.withResolvers<Response>();
    const fetchSpy = spyOn(globalThis, "fetch").mockReturnValue(promise);
    const header = mountLookup(id);
    const metadata = mountLookup(id);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    resolve(entityResponse(id));
    await flushRequests();
    expect(header.value?.imageUrl).toBe(`${commonsPath}Example.jpg`);
    expect(metadata.value).toEqual(header.value);
  });

  test("clears the previous project's content while a new lookup is pending", async () => {
    const firstId = "Q900000006";
    const secondId = "Q900000007";
    const properties = ref({ wikidata: firstId });
    const pending = Promise.withResolvers<Response>();
    spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(entityResponse(firstId, "First.jpg"))
      .mockReturnValueOnce(pending.promise);
    const entity = mountLookup(firstId, properties);
    await flushRequests();
    expect(entity.value?.imageUrl).toBe(`${commonsPath}First.jpg`);

    properties.value = { wikidata: secondId };
    await nextTick();
    expect(entity.value).toBeNull();

    pending.resolve(entityResponse(secondId, "Second.jpg"));
    await flushRequests();
    expect(entity.value?.imageUrl).toBe(`${commonsPath}Second.jpg`);
  });

  test("ignores a previous project's response after switching selection", async () => {
    const firstId = "Q900000008";
    const secondId = "Q900000009";
    const properties = ref({ wikidata: firstId });
    const pending = Promise.withResolvers<Response>();
    spyOn(globalThis, "fetch")
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(entityResponse(secondId, "Current.jpg"));
    const entity = mountLookup(firstId, properties);
    properties.value = { wikidata: secondId };
    await flushRequests();
    expect(entity.value?.imageUrl).toBe(`${commonsPath}Current.jpg`);

    pending.resolve(entityResponse(firstId, "Old.jpg"));
    await flushRequests();
    expect(entity.value?.imageUrl).toBe(`${commonsPath}Current.jpg`);
  });
});
