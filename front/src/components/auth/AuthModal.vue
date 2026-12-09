<template>
  <Dialog
    v-model:visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    :header="$t('auth.signInTitle')"
    :close-button-props="{
      'aria-label': $t('common.close'),
      severity: 'secondary',
      text: true,
      rounded: true,
      size: 'small',
    }"
    class="mx-4 w-full max-w-sm"
    :pt="{
      root: { 'aria-describedby': 'auth-sign-in-description' },
      title: { class: 'text-base! md:text-lg!' },
    }"
    @show="emit('show')"
  >
    <p id="auth-sign-in-description" class="mb-5 text-sm leading-relaxed text-muted-color">
      {{ $t("contribute.guest.description") }}
    </p>
    <OsmSignInButton return-to="dialog" autofocus />
  </Dialog>
</template>

<script setup lang="ts">
import OsmSignInButton from "./OsmSignInButton.vue";

const visible = defineModel<boolean>("visible", { required: true });
const emit = defineEmits<{ show: [] }>();
</script>
