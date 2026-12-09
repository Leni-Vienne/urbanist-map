import { canModerateImages, type AuthUser } from "@shared/types/auth";
import { defineStore, acceptHMRUpdate } from "pinia";
import { ref, computed } from "vue";
import { authClient, throwAuthError } from "@/services/auth/client";
import { getApiUrl } from "@/utils/apiUrl";

type AuthResult = { success: boolean; error: string | null };

function failed(error: unknown): AuthResult {
  return {
    success: false,
    error: error instanceof Error ? error.message : "Authentication failed",
  };
}

async function requestOsmSignIn(osmSandbox: boolean, returnTo: URL) {
  try {
    returnTo.searchParams.delete("error");
    returnTo.searchParams.delete("error_description");
    const result = await authClient.signIn.social({
      provider: osmSandbox ? "osm-sandbox" : "osm",
      callbackURL: returnTo.href,
      errorCallbackURL: returnTo.href,
    });
    if (result.error?.status === 429) return "rateLimited";
    return result.data?.url && result.data.redirect ? "redirecting" : "failed";
  } catch {
    return "failed";
  }
}

export const useAuthStore = defineStore("auth", () => {
  const user = ref<AuthUser | null>(null);
  const infoMessage = ref<string | null>(null);
  const osmSandbox = ref(false);
  const version = computed(() =>
    infoMessage.value && /^v\d+\.\d+\.\d+$/.test(infoMessage.value.trim())
      ? infoMessage.value.trim()
      : null,
  );
  const isAuthenticated = computed(() => Boolean(user.value));
  const isAdmin = computed(() => user.value?.role === "admin");
  const isModerator = computed(() => canModerateImages(user.value?.role));

  let sessionEpoch = 0;
  let sessionController = new AbortController();
  let initPromise: Promise<boolean> | null = null;
  let mutation: Promise<AuthResult> | null = null;

  // Every account change retires the previous session: its epoch stops matching and its signal
  // aborts, so in-flight work can be cancelled instead of only being ignored after the fact.
  function beginSessionChange(): number {
    sessionEpoch += 1;
    sessionController.abort();
    sessionController = new AbortController();
    return sessionEpoch;
  }

  function currentSession() {
    const epoch = sessionEpoch;
    const userId = user.value?.id;
    const controller = sessionController;
    return {
      userId,
      signal: controller.signal,
      isCurrent: () =>
        epoch === sessionEpoch && userId === user.value?.id && !controller.signal.aborted,
    };
  }

  async function loadSession(epoch: number) {
    try {
      const response = await fetch(`${getApiUrl()}/api/check-session`, { credentials: "include" });
      if (!response.ok) throw new Error("Session check failed");
      // The application-owned session endpoint returns the shared AuthUser contract.
      // oxlint-disable-next-line typescript/no-unsafe-assignment
      const result: { user: AuthUser | null; infoMessage: string | null; osmSandbox: boolean } =
        await response.json();
      if (epoch !== sessionEpoch) return false;
      if (typeof result.osmSandbox !== "boolean") throw new Error("Missing OpenStreetMap mode");
      osmSandbox.value = result.osmSandbox;
      user.value = result.user;
      infoMessage.value = result.infoMessage;
      return true;
    } catch (error) {
      if (epoch !== sessionEpoch) return false;
      console.error("Error initializing auth:", error);
      user.value = null;
      infoMessage.value = null;
      initPromise = null;
      return false;
    }
  }

  async function initialize(): Promise<boolean> {
    if (mutation) {
      await mutation;
      return initialize();
    }
    const epoch = sessionEpoch;
    initPromise ??= loadSession(epoch);
    const loaded = await initPromise;
    return epoch === sessionEpoch ? loaded : initialize();
  }

  async function signInWithOpenStreetMap(returnTo: URL) {
    if (!(await initialize())) return "failed";
    return requestOsmSignIn(osmSandbox.value, returnTo);
  }

  // Keep auth changes ordered and invalidate user-scoped async work immediately.
  // Provider protocol, token verification, and cookies belong to Better Auth.
  async function changeSession(operation: () => Promise<void>): Promise<AuthResult> {
    const epoch = beginSessionChange();
    initPromise = null;
    const previous = mutation;
    const request = (async () => {
      if (previous) await previous;
      let result: AuthResult;
      try {
        await operation();
        result = { success: true, error: null };
      } catch (error) {
        result = failed(error);
      }
      if (epoch !== sessionEpoch) return { success: false, error: "Authentication superseded" };
      initPromise = loadSession(epoch);
      await initPromise;
      return result;
    })();
    mutation = request;
    try {
      return await request;
    } finally {
      if (mutation === request) mutation = null;
    }
  }

  function signOut() {
    user.value = null;
    return changeSession(async () => {
      const result = await authClient.signOut();
      throwAuthError(result.error);
    });
  }

  return {
    user,
    infoMessage,
    osmSandbox,
    version,
    isAuthenticated,
    isAdmin,
    isModerator,
    currentSession,
    initialize,
    signInWithOpenStreetMap,
    signOut,
  };
});

// oxlint-disable no-unnecessary-condition strict-void-return strict-boolean-expressions
if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useAuthStore, import.meta.hot));
}
