import App from "./App.vue";
import { createApp } from "vue";
import PrimeVue from "primevue/config";
import ToastService from "primevue/toastservice";
import { createPinia } from "pinia";
import { router } from "./router";
import { createI18n } from "vue-i18n";
import {
  getStoredLocale,
  updateTranslationSettings,
  loadLocaleMessages,
  setI18nInstance,
} from "./locales";
import { initializeKeyboardCommands } from "./services/core/keyboardCommands";
import { startDetailWatcher } from "./services/map/projectDetailWatcher";
import { installBundleReport } from "./services/dev/bundleReport";
import { installAppLifecycle } from "./services/core/appLifecycle";
import { initTheme } from "./composables/core/useTheme";
import { initViewport } from "./services/core/viewport";
import { initSettings } from "./services/core/settings";
import { UrbanistmapPreset } from "./theme";

// Setup i18n with empty messages - locales are loaded asynchronously
const currentLocale = getStoredLocale();
const i18n = createI18n({
  locale: currentLocale,
  fallbackLocale: "en",
  messages: {},
  legacy: false,
  globalInjection: true,
});

// Store i18n instance reference for async loading in other modules
setI18nInstance(i18n);

// Settle browser-derived preferences before anything renders or builds a map.
initTheme();
initViewport();
initSettings();

// Set HTML lang attribute and translation settings based on language support
updateTranslationSettings(currentLocale);

const app = createApp(App);

app.use(createPinia());

// Detail watcher drives detail-state-driven side effects across the map. Initialize once
// after Pinia is installed so click handlers only need to toggle detail state.
startDetailWatcher();

// One document-level keydown owner; map-owned commands register with the map runtime.
initializeKeyboardCommands();

installAppLifecycle();

app.use(router);
app.use(i18n);

app.use(PrimeVue, {
  ripple: true,
  inputVariant: "filled",
  theme: {
    preset: UrbanistmapPreset,
    options: {
      prefix: "p",
      darkModeSelector: ".dark-mode",
      cssLayer: false,
    },
  },
});

app.use(ToastService);

// Load English (the fallback locale) plus the active locale before mounting.
// IIFE to reduce splitting from 15 chunks down to 6 versus top level await
/* oxlint-disable no-floating-promises */
(async function initApp() {
  i18n.global.setLocaleMessage("en", await loadLocaleMessages("en"));
  if (currentLocale !== "en") {
    i18n.global.setLocaleMessage(currentLocale, await loadLocaleMessages(currentLocale));
  }
  if (import.meta.env.VITE_DEBUG) installBundleReport();
  // The Home route is lazy; resolve it before mounting so RouterView has something to render.
  // A failed chunk request must not brick startup, so mount anyway and leave the error logged.
  await router.isReady().catch((error: unknown) => {
    console.error("Initial navigation failed:", error);
  });
  app.mount("#app");
})();
