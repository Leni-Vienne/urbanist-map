<template>
  <div class="flex flex-col gap-2">
    <Button
      class="min-h-10 text-sm!"
      :label="label ?? $t('auth.signInWithOSM')"
      :autofocus="autofocus"
      :loading="loading"
      :aria-busy="loading"
      @click="signIn"
    />
    <Message v-if="error" severity="error" size="small">
      <slot name="error" :error="error">
        {{
          $t(
            error === "rateLimited"
              ? "auth.error.tooManyRequests"
              : "pages.home.errors.authenticationFailed",
          )
        }}
      </slot>
    </Message>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import { useAuthStore } from "@/stores/authStore";

const props = defineProps<{
  label?: string;
  autofocus?: boolean;
  returnTo?: "dialog" | "contribute";
  beforeRedirect?: () => URL | false;
}>();
const auth = useAuthStore();
const loading = ref(false);
const error = ref<"failed" | "rateLimited" | null>(null);

onMounted(() => window.addEventListener("pageshow", resetAfterBack));
onUnmounted(() => window.removeEventListener("pageshow", resetAfterBack));

function resetAfterBack(event: PageTransitionEvent): void {
  if (event.persisted) loading.value = false;
}

async function signIn(): Promise<void> {
  if (loading.value) return;
  error.value = null;
  const callback = props.beforeRedirect?.() ?? new URL(globalThis.location.href);
  if (callback === false) return;
  if (props.returnTo) callback.searchParams.set("auth-return", props.returnTo);
  loading.value = true;
  const result = await auth.signInWithOpenStreetMap(callback);
  if (result !== "redirecting") {
    loading.value = false;
    error.value = result;
  }
}
</script>
