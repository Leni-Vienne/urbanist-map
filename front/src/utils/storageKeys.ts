// Every persisted preference, in one place so keys cannot collide or drift apart.
export const STORAGE_KEYS = {
  locale: "urbanist-map-locale",
  mapLabelLanguage: "urbanist-map-label-lang",
  osmEditorLocale: "urbanist-osm-editor-locale",
  theme: "theme-preference",
  show3DBuildings: "show-3d-buildings",
  mapRotation: "map-rotation-enabled",
  filtersSeen: "filters-seen",
} as const;
