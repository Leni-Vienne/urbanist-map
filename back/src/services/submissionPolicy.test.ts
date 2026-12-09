import { describe, expect, test } from "bun:test";
import { submissionBatchSchema, type SubmissionBatchInput } from "@shared/validation/schemas";
import {
  classifySubmission,
  type ExistingSubmissionOverlay,
  type SubmissionPolicyState,
} from "./submissionPolicy";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OVERLAY_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";

function submittedOverlay(projectId = PROJECT_ID) {
  return {
    id: OVERLAY_ID,
    filename: "123456-overlay.webp",
    caption: "New caption",
    projectId,
    corners: [
      { lat: 48.85, lng: 2.35 },
      { lat: 48.85, lng: 2.351 },
      { lat: 48.851, lng: 2.351 },
      { lat: 48.851, lng: 2.35 },
    ],
    changedFields: ["caption"] as const,
  };
}

function parseInput(overlay = submittedOverlay()): SubmissionBatchInput {
  return submissionBatchSchema.parse({
    projectId: PROJECT_ID,
    overlays: [overlay],
    reason: "Source correction",
  });
}

function existingOverlay(projectId = PROJECT_ID): ExistingSubmissionOverlay {
  const { changedFields: _changedFields, ...overlay } = submittedOverlay(projectId);
  return {
    ...overlay,
    status: "approved",
    authorId: "44444444-4444-4444-8444-444444444444",
    kind: "map",
    caption: "Old caption",
    lat: 48.8505,
    lng: 2.3505,
  };
}

function policyState(overlay?: ExistingSubmissionOverlay): SubmissionPolicyState {
  return {
    existingProject: { id: PROJECT_ID },
    existingOverlays: overlay ? new Map([[overlay.id, overlay]]) : new Map(),
  };
}

function approvedOverlayIntent() {
  const plan = classifySubmission(parseInput(), policyState(existingOverlay()));

  expect(plan.overlays).toEqual([]);
  expect(plan.changeRequests[0]?.changes[0]).toEqual({
    fieldName: "caption",
    oldValue: "Old caption",
    newValue: "New caption",
    changeReason: "Source correction",
  });
}

function crossProjectOverlayId() {
  const input = parseInput();
  const state = policyState(existingOverlay(OTHER_PROJECT_ID));

  function classifyCrossProjectOverlay() {
    classifySubmission(input, state);
  }

  expect(classifyCrossProjectOverlay).toThrow("Overlay belongs to another project");
}

describe("image submission policy", function imageSubmissionPolicy() {
  test("replays pending image IDs after a lost response", function replay() {
    const input = parseInput();
    const plan = classifySubmission(
      input,
      policyState({ ...existingOverlay(), status: "pending" }),
    );
    expect(
      plan.overlays.map(function id(image) {
        return image.id;
      }),
    ).toEqual([OVERLAY_ID]);
    expect(plan.changeRequests).toEqual([]);
  });

  test("accepts an unnamed render and rejects render names", function renderInput() {
    const render = { id: OVERLAY_ID, filename: "123456-render.webp" };
    const batch = { projectId: PROJECT_ID, overlays: [], render };
    expect(submissionBatchSchema.parse(batch).render).toEqual(render);
    for (const field of ["caption", "name"]) {
      const named = { ...batch, render: { ...render, [field]: "Perspective" } };
      expect(submissionBatchSchema.safeParse(named).success).toBeFalse();
    }
  });

  test("rejects the retired pending file swap payload", () => {
    const overlay = { ...submittedOverlay(), replacePendingImage: true };
    const result = submissionBatchSchema.safeParse({ projectId: PROJECT_ID, overlays: [overlay] });
    expect(result.success).toBeFalse();
  });

  test("blocks edits to a render through the map overlay path", function renderOverlayEdit() {
    const state = policyState({ ...existingOverlay(), kind: "render", corners: null });
    const batch = { projectId: PROJECT_ID, overlays: [{ ...submittedOverlay(), kind: "render" }] };
    expect(submissionBatchSchema.safeParse(batch).success).toBeFalse();
    expect(() => classifySubmission(parseInput(), state)).toThrow(
      "Image kind does not match the stored image",
    );
  });

  test("requires a live project for image submission", function archivedParent() {
    const input = parseInput();
    expect(function classify() {
      classifySubmission(input, { existingOverlays: new Map() });
    }).toThrow("Project not found");
  });

  test("classifies an approved overlay from persisted status", approvedOverlayIntent);
  test("rejects an overlay ID owned by another project", crossProjectOverlayId);
});
