type LayerWithId = { id: string };

export function projectDataLayersBottomId(layers: readonly LayerWithId[]): string | undefined {
  return layers.find((layer) => layer.id.startsWith("project-shapes"))?.id;
}
