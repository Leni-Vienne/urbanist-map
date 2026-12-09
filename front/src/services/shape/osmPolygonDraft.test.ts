import { expect, test } from "bun:test";
import { reactive, watch } from "vue";
import type { OsmDraftVertex } from "@shared/osmEditor";
import { OsmPolygonDraft } from "./osmPolygonDraft";

const corner: OsmDraftVertex = {
  position: [1, 2],
  snap: { type: "node", wayId: 7, node: { id: 8, version: 3, position: [1, 2] } },
};

test("a partial polygon reopens at its placed corners and stays unpublishable until closed", () => {
  const polygon = new OsmPolygonDraft();
  polygon.place(corner);
  polygon.place({ position: [2, 2] });
  polygon.finish();
  expect(polygon.current.closed).toBe(false);
  const restored = new OsmPolygonDraft(structuredClone(polygon.current));
  expect(restored.current.vertices).toEqual([corner, { position: [2, 2] }]);
  restored.place({ position: [2, 3] });
  expect(restored.current.closed).toBe(false);
  restored.finish();
  expect(restored.current.closed).toBe(true);
});

test("cancel, undo, redo and a subsequent drag preserve or release the correct OSM reference", () => {
  const polygon = reactive(new OsmPolygonDraft());
  const unsubscribe = watch(
    () => polygon.current,
    (current) => expect(current).toBeDefined(),
    { flush: "sync" },
  );
  polygon.place(corner);
  polygon.cancel();
  expect(polygon.current.vertices).toEqual([]);
  polygon.step(-1);
  expect(polygon.current.vertices).toEqual([corner]);
  polygon.step(1);
  expect(polygon.current.vertices).toEqual([]);
  polygon.step(-1);
  polygon.place({ position: [2, 2] });
  expect(polygon.step(1)).toBe(false);
  polygon.place({ position: [2, 3] });
  polygon.finish();
  polygon.move(0, { position: [1.5, 2] });
  expect(polygon.current.vertices[0]?.snap).toBeUndefined();
  polygon.step(-1);
  expect(polygon.current.vertices[0]).toEqual(corner);
  polygon.step(1);
  expect(polygon.current.vertices[0]?.position).toEqual([1.5, 2]);
  polygon.step(-1);
  polygon.step(-1);
  expect(polygon.current.closed).toBe(false);
  expect(polygon.current.vertices).toEqual([corner, { position: [2, 2] }, { position: [2, 3] }]);
  polygon.step(-1);
  expect(polygon.current.vertices).toEqual([corner, { position: [2, 2] }]);
  polygon.step(1);
  polygon.step(1);
  expect(polygon.current.closed).toBe(true);
  unsubscribe();
});
