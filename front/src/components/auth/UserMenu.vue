<template>
  <Button
    severity="secondary"
    :icon="user ? 'pi pi-user' : 'pi pi-sign-in'"
    :label="isMobile ? undefined : buttonLabel"
    :aria-label="buttonLabel"
    :aria-expanded="user ? isMenuOpen : uiStore.authModalVisible"
    aria-haspopup="dialog"
    raised
    @click.stop="openAccountControl"
    @dblclick.stop
  >
    <template v-if="user && !isMobile" #default>
      <i class="pi pi-user" aria-hidden="true"></i>
      <span class="max-w-40 truncate font-medium">{{ accountName }}</span>
      <i
        class="pi pi-chevron-down text-xs transition-transform"
        :class="{ 'rotate-180': isMenuOpen }"
        aria-hidden="true"
      ></i>
    </template>
  </Button>

  <Popover
    ref="userPopover"
    :pt="{
      root: { 'aria-label': $t('auth.account') },
      content: { class: 'p-2!' },
    }"
  >
    <div v-if="user" class="w-56 max-w-[calc(100vw-3rem)]" @dblclick.stop>
      <div class="flex items-center gap-3 border-b border-content-border-color px-2 py-2.5">
        <span
          class="grid size-9 shrink-0 place-items-center rounded-full bg-primary-color/10 text-primary-color"
        >
          <i class="pi pi-user" aria-hidden="true"></i>
        </span>
        <div class="min-w-0">
          <div class="break-all text-sm font-semibold">{{ accountName }}</div>
          <div v-if="isOsmAccount" class="text-xs text-muted-color">
            {{ $t("auth.openStreetMapAccount") }}
          </div>
          <div v-else-if="accountName !== user.email" class="break-all text-xs text-muted-color">
            {{ user.email }}
          </div>
        </div>
      </div>

      <Button
        class="mt-1 w-full justify-start!"
        severity="secondary"
        text
        size="small"
        icon="pi pi-sign-out"
        :label="$t('auth.logout')"
        :loading="signingOutUser !== null"
        :aria-busy="signingOutUser !== null"
        autofocus
        @click="handleSignOut"
      />
    </div>
  </Popover>

  <AuthModal
    v-if="authModalMounted || uiStore.authModalVisible"
    v-model:visible="uiStore.authModalVisible"
    @show="authModalMounted = true"
  />
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef } from "vue";
import { useI18n } from "vue-i18n";
import { isSyntheticEmail } from "@shared/types";
import type { AuthUser } from "@shared/types/auth";
import { signOut } from "@/services/auth/signOut";
import { toastError } from "@/services/core/toast";
import { isMobile } from "@/services/core/viewport";
import { hasUnsavedChanges } from "@/services/overlay/unsavedState";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";

const AuthModal = defineAsyncComponent(() => import("./AuthModal.vue"));
const authModalMounted = ref(false);
const authStore = useAuthStore();
const uiStore = useUiStore();
const { t } = useI18n();
const signingOutUser = shallowRef<AuthUser | null>(null);
const user = computed(() => authStore.user ?? signingOutUser.value);
const isOsmAccount = computed(() => Boolean(user.value && isSyntheticEmail(user.value.email)));
const accountName = computed(() => {
  if (!user.value) return t("auth.account");
  return user.value.username || (isOsmAccount.value ? t("auth.account") : user.value.email);
});
const buttonLabel = computed(() => (user.value ? accountName.value : t("auth.signIn")));
const userPopover = ref<{
  visible: boolean;
  toggle: (event: Event) => void;
  hide: () => void;
} | null>(null);
const isMenuOpen = computed(() => userPopover.value?.visible ?? false);

function openAccountControl(event: Event): void {
  if (user.value) userPopover.value?.toggle(event);
  else uiStore.authModalVisible = true;
}

async function handleSignOut(): Promise<void> {
  if (signingOutUser.value || !authStore.user) return;
  if (hasUnsavedChanges() && !globalThis.confirm(t("navigation.unsavedOverlaysWarning"))) return;
  if (!uiStore.closeOsmEditor()) return;

  signingOutUser.value = authStore.user;
  try {
    const result = await signOut();
    if (!authStore.user) userPopover.value?.hide();
    if (!result.success) toastError(t("auth.error.signOutFailed"));
  } finally {
    signingOutUser.value = null;
  }
}
</script>
