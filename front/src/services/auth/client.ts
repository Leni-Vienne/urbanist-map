import { createAuthClient } from "better-auth/client";
import { getApiUrl } from "@/utils/apiUrl";
import { t } from "@/locales";

export const authClient = createAuthClient({
  baseURL: getApiUrl() || undefined,
  fetchOptions: {
    credentials: "include",
    customFetchImpl: (input, init) => fetch(input, init),
  },
});

export function throwAuthError(
  error: { code?: string; message?: string; status?: number } | null,
): void {
  if (!error) return;
  if (error.status === 429) throw new Error(t("auth.error.tooManyRequests"));
  throw new Error(error.message ?? t("pages.home.errors.authenticationFailed"));
}
