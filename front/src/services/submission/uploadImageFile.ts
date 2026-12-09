import { getApiUrl } from "@/utils/apiUrl";
import { MAX_UPLOAD_FILE_SIZE_BYTES, MAX_UPLOAD_FILE_SIZE_MB } from "@shared/uploadLimits";
import { t } from "@/locales";
import { useAuthStore } from "@/stores/authStore";
import * as z from "zod";

const uploadErrorSchema = z.object({ error: z.string() });
const uploadResultSchema = z.object({ filename: z.string().min(1) });

const pendingUploads = new WeakMap<File, { isCurrent: () => boolean; request: Promise<string> }>();
let uploadQueue = Promise.resolve();

// Upload an image file to local storage and return its stored filename. Images migrate to R2
// only after moderator approval, mirroring the overlay flow. Throws a translated Error on failure.
export async function uploadImageFile(file: File): Promise<string> {
  const session = useAuthStore().currentSession();
  const cached = pendingUploads.get(file);
  if (cached?.isCurrent()) return cached.request;
  // The single backend processes one upload at a time. Preserve batch submissions without
  // sending competing uploads, and never send queued file bytes after an account switch.
  const request = uploadQueue.then(() => {
    if (!session.isCurrent()) {
      throw new Error(t("upload.error.uploadFailed"));
    }
    return upload(file, session.signal);
  });
  uploadQueue = request.then(
    () => undefined,
    () => undefined,
  );
  pendingUploads.set(file, { isCurrent: session.isCurrent, request });
  try {
    return await request;
  } finally {
    // Only share in-flight work. An unsubmitted upload can expire on the server.
    if (pendingUploads.get(file)?.request === request) pendingUploads.delete(file);
  }
}

async function upload(file: File, signal: AbortSignal): Promise<string> {
  if (file.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
    throw new Error(t("upload.fileTooLarge", { maxSize: MAX_UPLOAD_FILE_SIZE_MB }));
  }

  const formData = new FormData();
  formData.append("image", file);

  const response = await fetch(`${getApiUrl()}/api/upload-image`, {
    method: "POST",
    body: formData,
    credentials: "include",
    signal,
  });

  if (!response.ok) {
    // The endpoint returns { error } where error is an i18n key (quota, rate limit, etc.).
    let message = t("upload.error.uploadFailed");
    try {
      const body: unknown = await response.json();
      const result = uploadErrorSchema.safeParse(body);
      if (result.success && result.data.error) message = t(result.data.error);
    } catch {
      // Non-JSON body: keep the generic message.
    }
    throw new Error(message);
  }

  const body: unknown = await response.json();
  const result = uploadResultSchema.safeParse(body);
  if (!result.success) throw new Error(t("upload.error.uploadFailed"));
  return result.data.filename;
}
