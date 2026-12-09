import { expect, test } from "bun:test";
import type { OverlayHistoryState } from "@/types/index";
import { OverlayHistory } from "./overlayHistory";

function state(step: number): OverlayHistoryState {
  return { corners: [{ lat: step, lng: step }], imageUrl: `image-${step}` };
}

test("undo and redo move one cursor over the same states", () => {
  const history = OverlayHistory.baseline(state(0)).push(state(1)).push(state(2));
  expect(history.current.imageUrl).toBe("image-2");

  const undone = history.undo();
  expect(undone?.current.imageUrl).toBe("image-1");
  expect(undone?.canRedo).toBeTrue();
  expect(undone?.redo()?.current.imageUrl).toBe("image-2");
});

test("a new edit after undo discards the redo branch", () => {
  const undone = OverlayHistory.baseline(state(0)).push(state(1)).push(state(2)).undo();
  const edited = undone?.push(state(3));
  expect(edited?.current.imageUrl).toBe("image-3");
  expect(edited?.canRedo).toBeFalse();
  expect(edited?.size).toBe(3);
});

test("the stack is bounded, keeps the baseline, and undo stops at the oldest retained edit", () => {
  let history = OverlayHistory.baseline(state(0));
  for (let step = 1; step <= 60; step += 1) history = history.push(state(step));

  expect(history.size).toBeLessThan(60);
  expect(history.baseline.imageUrl).toBe("image-0");
  expect(history.current.imageUrl).toBe("image-60");

  let oldest = history;
  while (oldest.canUndo) oldest = oldest.undo() ?? oldest;
  // The baseline is outside the undo stack, so the last undo must not jump back to it.
  expect(oldest.current.imageUrl).not.toBe(history.baseline.imageUrl);
  // There is nothing left to undo, but the live state is still an edit, not the baseline.
  expect(oldest.canUndo).toBeFalse();
  expect(oldest.edited).toBeTrue();
});
