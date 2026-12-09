import Aura from "@primeuix/themes/aura";
import { definePreset } from "@primeuix/themes";

// importing Aura Theme has a 5 kB gzipped impact over manual imports, worth the DX improvement
export const UrbanistmapPreset = definePreset(Aura, {
  components: {
    accordion: {
      header: {
        // Aura defaults to {text.muted.color} which is low-contrast; use full text color
        color: "{text.color}",
        toggleIcon: {
          color: "{text.color}",
        },
      },
    },
  },
  semantic: {
    primary: {
      50: "{blue.50}",
      100: "{blue.100}",
      200: "{blue.200}",
      300: "{blue.300}",
      400: "{blue.400}",
      500: "{blue.500}",
      600: "{blue.600}",
      700: "{blue.700}",
      800: "{blue.800}",
      900: "{blue.900}",
      950: "{blue.950}",
    },
    colorScheme: {
      light: {
        primary: {
          color: "{blue.600}",
          inverseColor: "#ffffff",
          hoverColor: "{blue.700}",
          activeColor: "{blue.800}",
        },
        highlight: {
          background: "{blue.600}",
          focusBackground: "{blue.700}",
          color: "#ffffff",
          focusColor: "#ffffff",
        },
      },
      dark: {
        primary: {
          color: "{blue.400}",
          inverseColor: "{surface.900}",
          hoverColor: "{blue.300}",
          activeColor: "{blue.200}",
        },
        highlight: {
          background: "{blue.500}",
          focusBackground: "{blue.400}",
          color: "#ffffff",
          focusColor: "#ffffff",
        },
      },
    },
  },
});
