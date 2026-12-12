import { describe, expect, test } from "bun:test";
import { buildOwnOverlayProposal } from "@shared/overlayProposal";
import type { Quad } from "@shared/overlayValidation";
import { readOverlayChange } from "./changeRequests";

const corners: Quad = [
  { lat: 0, lng: 0 },
  { lat: 0, lng: 0.001 },
  { lat: 0.001, lng: 0.001 },
  { lat: 0.001, lng: 0 },
];
const oversized = corners.map((p) => ({ ...p, lng: p.lng * 100 }));
const clearCaption = readOverlayChange({
  fieldName: "caption",
  oldValue: "Original",
  newValue: null,
});

describe("own overlay proposal", () => {
  test("distinguishes no request from a request to clear the caption", () => {
    expect(buildOwnOverlayProposal([])).toBeUndefined();
    expect(buildOwnOverlayProposal([clearCaption])).toEqual({
      caption: null,
    });
  });

  test("an empty proposed caption clears the text without rewriting the comparison value", () => {
    const change = readOverlayChange({ fieldName: "caption", oldValue: "", newValue: "" });
    expect(change).toEqual({ fieldName: "caption", oldValue: "", newValue: null });
    expect(buildOwnOverlayProposal([change])).toEqual({ caption: null });
  });

  test("an oversized published footprint can be corrected to a smaller one", () => {
    const change = readOverlayChange({
      fieldName: "corners",
      oldValue: oversized,
      newValue: corners,
    });
    expect(buildOwnOverlayProposal([change])).toEqual({ corners });
  });

  test("preserves both proposed fields without inventing a caption change", () => {
    const position = readOverlayChange({
      fieldName: "corners",
      oldValue: corners,
      newValue: corners,
    });
    expect(buildOwnOverlayProposal([position])).toEqual({ corners });
    expect(
      buildOwnOverlayProposal([
        position,
        { fieldName: "caption", oldValue: null, newValue: "Proposed caption" },
      ]),
    ).toEqual({ corners, caption: "Proposed caption" });
  });

  test("does not decode legacy centroid requests as an editable field", () => {
    expect(() =>
      readOverlayChange({ fieldName: "centroid", oldValue: null, newValue: null }),
    ).toThrow();
  });

  test.each([
    { fieldName: "corners", oldValue: corners, newValue: corners.slice(1) },
    { fieldName: "corners", oldValue: corners, newValue: oversized },
    { fieldName: "corners", oldValue: null, newValue: corners },
    { fieldName: "corners", oldValue: corners, newValue: [{ lat: "invalid", lng: 0 }] },
    { fieldName: "caption", oldValue: "Original", newValue: {} },
  ])("an unreadable $fieldName stays addressable but never enters a proposal", (values) => {
    const change = readOverlayChange({ id: "request", ...values });
    expect(change).toEqual({
      id: "request",
      fieldName: values.fieldName,
      invalid: true,
      oldValue: null,
      newValue: null,
    });
    expect(buildOwnOverlayProposal([change])).toBeUndefined();
    expect(buildOwnOverlayProposal([change, clearCaption])).toEqual({ caption: null });
  });
});
