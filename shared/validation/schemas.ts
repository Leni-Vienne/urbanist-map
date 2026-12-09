// Shared Zod validation schemas between frontend and backend
import * as z from "zod";
import { validateOverlaySize } from "../overlayValidation";

// The upload endpoint names stored images `${timestamp}-${random}.${ext}`. A persisted
// filename is later interpolated into filesystem paths (unlink, readdir) and served, so it
// must match that shape exactly: bare name, no path separators or `..`, single extension.
const uploadedFilenameSchema = z
  .string()
  .min(1, "validation.filenameRequired")
  .max(255, "validation.filenameTooLong")
  .regex(/^[0-9]+-[a-z0-9]+\.[a-z0-9]+$/, "validation.filenameInvalid");

const overlayBaseSchema = z.object({
  id: z.uuid(),
  filename: uploadedFilenameSchema,
  caption: z
    .string()
    .max(500, "validation.captionTooLong")
    .nullable()
    .transform((val) => (val === "" ? null : val))
    .optional(),
  projectId: z.uuid({ message: "validation.projectRequired" }),
  replacesOverlayId: z.uuid().optional(),
  corners: z
    .array(
      z.object({
        lat: z
          .number()
          .min(-90, "validation.invalidLatitude")
          .max(90, "validation.invalidLatitude"),
        lng: z
          .number()
          .min(-180, "validation.invalidLongitude")
          .max(180, "validation.invalidLongitude"),
      }),
    )
    .length(4, "validation.cornersRequired"),
});

// The 1km size ceiling, shared by the backend and client overlay schemas.
function withOverlaySizeCheck<
  Schema extends z.ZodType<{ corners: { lat: number; lng: number }[] }>,
>(schema: Schema) {
  return schema.superRefine((data, ctx) => {
    if (!validateOverlaySize(data.corners).isValid) {
      ctx.addIssue({
        code: "custom",
        message: "validation.overlayTooLarge",
        path: ["corners"],
      });
    }
  });
}

// Client-side pre-upload check. A brand-new overlay has no filename yet
export const overlayClientSchema = withOverlaySizeCheck(overlayBaseSchema.omit({ filename: true }));

export const overlayChangeFieldSchema = z.enum(["caption", "corners"]);

export type OverlayFieldName = z.infer<typeof overlayChangeFieldSchema>;

export type OverlayCorners = z.infer<typeof overlayBaseSchema.shape.corners>;

function hasUniqueValues(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

const changedOverlayFieldsSchema = z
  .array(overlayChangeFieldSchema)
  .max(overlayChangeFieldSchema.options.length)
  .refine(hasUniqueValues, "validation.fieldNameInvalid");

const submittedOverlaySchema = withOverlaySizeCheck(
  overlayBaseSchema
    .extend({ kind: z.literal("map").optional(), changedFields: changedOverlayFieldsSchema })
    .strict(),
);

export const submissionBatchSchema = z
  .object({
    projectId: z.uuid(),
    project: z
      .never({ error: "Project edits are published through the OpenStreetMap editor" })
      .optional(),
    overlays: z.array(submittedOverlaySchema),
    render: overlayBaseSchema.pick({ id: true, filename: true }).strict().optional(),
    reason: z
      .string()
      .transform((value) => (value === "" ? undefined : value))
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.overlays.length === 0 && !data.render) {
      ctx.addIssue({ code: "custom", message: "validation.changesRequired", path: [] });
    }
    data.overlays.forEach((overlay, index) => {
      if (overlay.projectId !== data.projectId) {
        ctx.addIssue({
          code: "custom",
          message: "validation.projectRequired",
          path: ["overlays", index, "projectId"],
        });
      }
    });
  });

// Validation error with i18n key and parameters
export interface ValidationError {
  key: string;
  params?: Record<string, string | number>;
}

function issueToValidationError(issue: z.core.$ZodIssue): ValidationError {
  const key = issue.message.startsWith("validation.") ? issue.message : "validation.genericError";

  const params: Record<string, string | number> = {};

  if (issue.code === "too_small") {
    params.min = Number(issue.minimum);
    params.expected = Number(issue.minimum);
  } else if (issue.code === "too_big") {
    params.max = Number(issue.maximum);
    params.expected = Number(issue.maximum);
  }

  return { key, params: Object.keys(params).length > 0 ? params : undefined };
}

// At most one error per field path, in issue order.
export function getValidationErrors(error: z.ZodError): ValidationError[] {
  const seenPaths = new Set<string>();
  const errors: ValidationError[] = [];

  for (const issue of error.issues) {
    const fieldPath = issue.path.join(".");
    if (seenPaths.has(fieldPath)) continue;
    seenPaths.add(fieldPath);
    errors.push(issueToValidationError(issue));
  }

  return errors;
}

export type SubmissionBatchInput = z.infer<typeof submissionBatchSchema>;
