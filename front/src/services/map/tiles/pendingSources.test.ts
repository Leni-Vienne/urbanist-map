import { useContributionStore } from "@/stores/contributionStore";
import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import type { Map as MaplibreMap } from "maplibre-gl";
import { useAuthStore } from "@/stores/authStore";
import { useProjectStore } from "@/stores/projectStore";
import { useOverlayStore } from "@/stores/overlayStore";
import { useUiStore } from "@/stores/uiStore";
import { useFocusStore } from "@/stores/focusStore";
import { projectFixture } from "@/testUtils/projectFixture";

import * as map from "@/services/core/map";
import { PENDING_FOOTPRINTS_SOURCE, watchPendingFootprints } from "./pendingSources";

const setFootprints = mock((_data: GeoJSON.FeatureCollection) => Promise.resolve());
// Only source writes are simulated; no MapLibre renderer is constructed.
const currentMap = spyOn(map, "getMapOrNull").mockReturnValue({
  getSource: (id: string) =>
    id === PENDING_FOOTPRINTS_SOURCE ? { setData: setFootprints } : undefined,
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion
} as unknown as MaplibreMap);
afterAll(() => {
  currentMap.mockRestore();
});
let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  useContributionStore().clearAllState();
  setFootprints.mockClear();
});

test("pending footprints follow contribution placements and project metadata", async () => {
  setActivePinia(createPinia());
  useAuthStore().user = {
    id: "user",
    email: "user@example.com",
    username: "User",
    role: null,
    emailVerified: true,
  };
  useUiStore().selectTab("contribute");
  const projectStore = useProjectStore();
  const project = projectFixture({
    id: "project",
    lat: 48,
    lng: 2,
    externalProperties: { construction: "light_rail" },
  });
  projectStore.upsertProjectSummary(project);
  stop = watchPendingFootprints();
  function latestFootprints() {
    return setFootprints.mock.calls.at(-1)?.[0].features;
  }
  expect(latestFootprints()).toEqual([]);

  const corners: import("@shared/overlayValidation").Quad = [
    { lat: 48, lng: 2 },
    { lat: 48, lng: 2.001 },
    { lat: 47.999, lng: 2.001 },
    { lat: 47.999, lng: 2 },
  ];
  useOverlayStore().addLocalOverlay({
    id: "image",
    projectId: project.id,
    kind: "map",
    status: "draft",
    file: new File(["map"], "image.webp"),
    imageUrl: "data:image/png;base64,aW1hZ2U=",
    corners,
    caption: null,
  });
  await nextTick();
  expect(latestFootprints()?.[0]?.properties).toMatchObject({
    id: "image",
    project_id: project.id,
    name: "",
    construction: "light_rail",
  });

  const image = {
    id: "image",
    kind: "map" as const,
    status: "pending" as const,
    projectId: project.id,
    filename: "submitted.webp",
    caption: "Submitted caption",
    version: 1,
    authorId: "user",
    replacesOverlayId: null,
    rejectionReason: null,
    updatedAt: new Date(0),
    requests: [],
    corners,
    createdAt: new Date(0),
  };
  const contributions = useContributionStore();
  useOverlayStore().discardDraft(image.id);
  contributions.applyImageUpdates({ [image.id]: image });
  await nextTick();
  expect(latestFootprints()?.[0]?.properties).toMatchObject({ id: image.id, status: "pending" });

  // Membership stays fixed: a persisted receipt field still needs to refresh the source.
  projectStore.upsertProjectSummary({ ...project, name: "After" });
  await nextTick();
  expect(latestFootprints()?.[0]).toMatchObject({
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [2, 48],
          [2.001, 48],
          [2.001, 47.999],
          [2, 47.999],
          [2, 48],
        ],
      ],
    },
    properties: { name: "After" },
  });

  // An unrelated tile arrival must not send unchanged session GeoJSON again.
  const beforeTile = setFootprints.mock.calls.at(-1)?.[0];
  useOverlayStore().replaceTileOverlays(new Map());
  await nextTick();
  expect(setFootprints.mock.calls.at(-1)?.[0]).toBe(beforeTile);

  stop();
  projectStore.upsertProjectSummary({ ...project, name: "While unmounted" });
  await nextTick();
  expect(latestFootprints()?.[0]?.properties?.name).toBe("After");
  stop = watchPendingFootprints();
  expect(latestFootprints()?.[0]?.properties?.name).toBe("While unmounted");

  contributions.applyImageUpdates({
    [image.id]: {
      ...image,
      version: image.version + 1,
      status: "approved",
    },
  });
  await nextTick();
  expect(latestFootprints()).toEqual([]);
  expect(contributions.entries.find((row) => row.id === image.id)?.status).toBe("approved");

  contributions.applyImageUpdates({ next: { ...image, id: "next" } });
  await nextTick();
  expect(latestFootprints()).toHaveLength(1);
  const focus = useFocusStore();
  focus.setSelectionTarget({ kind: "project", projectId: project.id });
  useUiStore().selectTab("explore");
  await nextTick();
  expect(focus.selectedProjectId).toBe(project.id);
  expect(latestFootprints()).toEqual([]);
});
