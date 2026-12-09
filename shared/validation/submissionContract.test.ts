import { describe, expect, test } from "bun:test";
import { submissionBatchSchema } from "./schemas";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OVERLAY_ID = "22222222-2222-4222-8222-222222222222";

function validOverlay() {
  return {
    id: OVERLAY_ID,
    filename: "123456-overlay.webp",
    caption: "New caption",
    projectId: PROJECT_ID,
    corners: [
      { lat: 48.85, lng: 2.35 },
      { lat: 48.85, lng: 2.351 },
      { lat: 48.851, lng: 2.351 },
      { lat: 48.851, lng: 2.35 },
    ],
    changedFields: ["caption"] as const,
  };
}

describe("submission intent contract", () => {
  test("accepts image edits", () => {
    const result = submissionBatchSchema.safeParse({
      projectId: PROJECT_ID,
      overlays: [validOverlay()],
      reason: "Correct the published data",
    });

    expect(result.success).toBeTrue();
  });

  test("rejects duplicate changed fields", () => {
    const overlay = { ...validOverlay(), changedFields: ["caption", "caption"] };
    const result = submissionBatchSchema.safeParse({
      projectId: PROJECT_ID,
      overlays: [overlay],
    });

    expect(result.success).toBeFalse();
  });
});

test.each([
  { id: PROJECT_ID, create: { name: "New project" } },
  { id: PROJECT_ID, patch: { name: "Updated project" } },
])("rejects legacy project write %o even in an image batch", function rejectProjectWrite(project) {
  const result = submissionBatchSchema.safeParse({
    projectId: PROJECT_ID,
    project,
    overlays: [validOverlay()],
  });
  expect(result.error?.issues[0]?.message).toBe(
    "Project edits are published through the OpenStreetMap editor",
  );
});
