// Shared Zod validation schemas between frontend and backend
import * as z from "zod";
import { fitsOverlaySizeLimit, overlayCornersSchema } from "../overlayValidation";

// The upload endpoint names stored images `${timestamp}-${random}.${ext}`. A persisted
// filename is later interpolated into filesystem paths (unlink, readdir) and served, so it
// must match that shape exactly: bare name, no path separators or `..`, single extension.
const uploadedFilenameSchema = z
  .string()
  .min(1, "validation.filenameRequired")
  .max(255, "validation.filenameTooLong")
  .regex(/^[0-9]+-[a-z0-9]+\.[a-z0-9]+$/, "validation.filenameInvalid");

const caption = z
  .string()
  .max(500, "validation.captionTooLong")
  .nullable()
  .transform((value) => (value === "" ? null : value));

const overlayBaseSchema = z.object({
  id: z.uuid(),
  filename: uploadedFilenameSchema,
  caption: caption.optional(),
  projectId: z.uuid({ error: "validation.projectRequired" }),
  replacesOverlayId: z.uuid().optional(),
  corners: overlayCornersSchema.refine(fitsOverlaySizeLimit, "validation.overlayTooLarge"),
});

export const overlayClientSchema = overlayBaseSchema.omit({ filename: true });

export const overlayChangeSchema = z.discriminatedUnion("fieldName", [
  z.object({ fieldName: z.literal("caption"), oldValue: z.string().nullable(), newValue: caption }),
  z.object({
    fieldName: z.literal("corners"),
    oldValue: overlayCornersSchema,
    newValue: overlayBaseSchema.shape.corners,
  }),
]);
export type OverlayChange = z.infer<typeof overlayChangeSchema>;

export const overlayChangeFieldSchema = z.enum(["caption", "corners"]);

export type OverlayFieldName = z.infer<typeof overlayChangeFieldSchema>;

function hasUniqueValues(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

const changedOverlayFieldsSchema = z
  .array(overlayChangeFieldSchema)
  .max(overlayChangeFieldSchema.options.length)
  .refine(hasUniqueValues, "validation.fieldNameInvalid");

const submittedOverlaySchema = overlayBaseSchema
  .extend({ kind: z.literal("map").optional(), changedFields: changedOverlayFieldsSchema })
  .strict();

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
