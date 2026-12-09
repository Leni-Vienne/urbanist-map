<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto px-8 py-4">
    <div class="m-auto text-center max-w-75 flex flex-col items-center gap-4">
      <p class="text-muted-color text-sm leading-relaxed">
        {{ $t("contribute.guest.description") }}
      </p>
      <div class="w-full">
        <OsmSignInButton return-to="contribute" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import OsmSignInButton from "@/components/auth/OsmSignInButton.vue";
</script>
