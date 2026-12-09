<template>
  <div class="app-container">
    <MapSvgDefs />
    <Toast />
    <RouterView />
  </div>
</template>

<script setup lang="ts">
import "./assets/style.css"; // Load app styles so they override vendor default CSS
import "primeicons/primeicons.css";
import MapSvgDefs from "@/components/map/MapSvgDefs.vue";
</script>
