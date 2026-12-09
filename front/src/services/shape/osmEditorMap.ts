import {
  Marker,
  type ExpressionSpecification,
  type FilterSpecification,
  type GeoJSONSource,
  type LngLat,
  type Map as MapLibreMap,
  type MapMouseEvent,
  type Point,
} from "maplibre-gl";
import type { OsmPolygonDraft } from "./osmPolygonDraft";
import {
  positionOnOsmSegment,
  roundOsmCoordinate,
  type OsmAreaWay,
  type OsmCoordinate,
  type OsmDraftVertex,
} from "@shared/osmEditor";
import type { OsmBounds } from "@shared/osmEditorTiles";
import { polygonAtPoint, polygonFromRing } from "@shared/geometry";
import { queryProjectTile, setHoveredProjectTile } from "@/services/map/tiles/layers";
import { throttle } from "@/utils/throttle";
import { findOsmSnap, type ProjectedOsmWay } from "./osmSnapping";

const source = "osm-editor-candidates";
const fill = "osm-editor-candidate-fill";
const outline = "osm-editor-candidate-outline";
const footprintSource = "osm-editor-hovered-footprint";
const isHovered: ExpressionSpecification = ["boolean", ["feature-state", "hover"], false];
const reference = "osm-editor-reference";
const referenceOutline = "osm-editor-reference-outline";
const defaultDraftColor = "#e16819";
const connections = "osm-editor-connections";
const snapRadius = 12;
const empty: GeoJSON.FeatureCollection<GeoJSON.Polygon> = {
  type: "FeatureCollection",
  features: [],
};
type Footprint = GeoJSON.Polygon;
type OsmOutline = { base: { id: number }; ring: OsmCoordinate[] };
export type OsmWayLookup = { point: OsmCoordinate; footprint?: OsmBounds; corner?: OsmCoordinate };

function lookupAt({ lngLat }: MapMouseEvent, geometry?: Footprint): OsmWayLookup {
  const { lng, lat } = lngLat.wrap();
  const point: OsmCoordinate = [lng, lat];
  if (!geometry) return { point };
  const footprint: OsmBounds = [lng, lat, lng, lat];
  let closest = Infinity;
  let corner: OsmCoordinate | undefined;
  const scale = Math.cos((lat * Math.PI) / 180);
  for (const ring of geometry.coordinates) {
    for (const [x, y] of ring) {
      if (x === undefined || y === undefined) continue;
      const lon = ((((x + 180) % 360) + 360) % 360) - 180;
      if (Math.abs(lon - lng) > 180) continue;
      footprint[0] = Math.min(footprint[0], lon);
      footprint[1] = Math.min(footprint[1], y);
      footprint[2] = Math.max(footprint[2], lon);
      footprint[3] = Math.max(footprint[3], y);
      const distance = ((lon - lng) * scale) ** 2 + (y - lat) ** 2;
      if (distance < closest) {
        closest = distance;
        corner = [lon, y];
      }
    }
  }
  return { point, footprint, corner };
}

function candidateFeature(id: number, ring: OsmCoordinate[]): GeoJSON.Feature<GeoJSON.Polygon> {
  return {
    type: "Feature",
    id,
    geometry: polygonFromRing(ring),
    properties: {},
  };
}

export function attachOsmEditorMap(
  map: MapLibreMap,
  onCandidate: (id: number) => void,
  lookup: {
    available: () => boolean;
    projectAvailable: () => boolean;
    onClick: (input: OsmWayLookup) => void;
    onProjectClick: (projectId: string) => void;
  },
) {
  let polygon: Pick<OsmPolygonDraft, "current" | "place" | "finish" | "move" | "cancel"> | null =
    null;
  let snapWays: OsmAreaWay[] = [];
  let projected: ProjectedOsmWay[] | null = null;
  const handles: Marker[] = [];
  let dragActive = false;
  let selectedWayId: number | undefined;
  let hoveredId: number | undefined;
  let projectHovered = false;
  let hoveredFootprint = "";
  const buildingLayers = map
    .getStyle()
    .layers.flatMap((layer) =>
      "source-layer" in layer &&
      (layer["source-layer"] === "building" || layer["source-layer"] === "landuse") &&
      (layer.type === "fill" || layer.type === "fill-extrusion")
        ? [layer.id]
        : [],
    );

  function candidateAt({ point }: MapMouseEvent): number | undefined {
    if (polygon || !map.getLayer(fill)) return undefined;
    const id = map.queryRenderedFeatures(point, { layers: [fill] })[0]?.id;
    return typeof id === "number" ? id : undefined;
  }

  function footprintAt({ point, lngLat }: MapMouseEvent): Footprint | undefined {
    if (buildingLayers.length === 0) return undefined;
    for (const feature of map.queryRenderedFeatures(point, { layers: buildingLayers })) {
      const { geometry, sourceLayer, properties } = feature;
      if (sourceLayer !== "building" && properties.class !== "construction") continue;
      if (geometry.type === "Polygon") return geometry;
      if (geometry.type === "MultiPolygon") {
        const component = polygonAtPoint(geometry, [lngLat.lng, lngLat.lat]);
        if (component) return component;
      }
    }
    return undefined;
  }

  function targetAt(event: MapMouseEvent) {
    const available = lookup.available();
    const id = available ? candidateAt(event) : undefined;
    const project =
      id === undefined && lookup.projectAvailable() ? queryProjectTile(event, map) : null;
    const geometry = id === undefined && !project && available ? footprintAt(event) : undefined;
    return { id, project, geometry, available };
  }

  function pick(event: MapMouseEvent): void {
    throttledHover.cancel();
    if (polygon) {
      if (!polygon.current.closed) {
        if (atClosingCorner(event.point)) polygon.finish();
        else polygon.place(vertexAt(event.lngLat));
      }
      return;
    }
    if (map.isMoving()) return;
    const { id, project, geometry, available } = targetAt(event);
    stopHover();
    if (id !== undefined) onCandidate(id);
    else if (project) lookup.onProjectClick(project.id);
    else if (available) lookup.onClick(lookupAt(event, geometry));
  }

  function setHoveredCandidate(id?: number): void {
    if (hoveredId === id) return;
    if (hoveredId !== undefined) map.removeFeatureState({ source, id: hoveredId }, "hover");
    if (id !== undefined) map.setFeatureState({ source, id }, { hover: true });
    hoveredId = id;
  }

  function showFootprint(geometry?: Footprint): void {
    const key = geometry ? JSON.stringify(geometry.coordinates) : "";
    if (key === hoveredFootprint) return;
    hoveredFootprint = key;
    void map
      .getSource<GeoJSONSource>(footprintSource)
      ?.setData(geometry ? { type: "Feature", geometry, properties: {} } : empty);
  }

  function hover(event: MapMouseEvent): void {
    if (polygon && !polygon.current.closed) {
      const first = polygon.current.vertices[0];
      paintDraft(atClosingCorner(event.point) ? first : vertexAt(event.lngLat));
      return;
    }
    if (polygon || map.isMoving()) {
      stopHover();
      return;
    }
    const { id, project, geometry } = targetAt(event);
    if (id === undefined && !project && !geometry) {
      stopHover();
      return;
    }
    setHoveredCandidate(id);
    if (project || projectHovered) setHoveredProjectTile(map, project);
    projectHovered = project !== null;
    showFootprint(geometry);
    const style = map.getCanvas().style;
    if (!style.cursor) style.cursor = "pointer";
  }

  function stopHover(): void {
    if (hoveredId === undefined && !projectHovered && !hoveredFootprint) return;
    setHoveredCandidate();
    if (projectHovered) setHoveredProjectTile(map, null);
    projectHovered = false;
    showFootprint();
    const style = map.getCanvas().style;
    if (style.cursor === "pointer") style.cursor = "";
  }

  // Hover runs rendered-feature queries and snapping over every visible way, so cap it at the
  // same frame rate the main map uses instead of running it per mousemove event.
  const throttledHover = throttle(hover, 32);

  function prepareCandidates(): void {
    map.addSource(source, {
      type: "geojson",
      data: empty,
      attribution:
        '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>',
    });
    map.addLayer(
      {
        id: fill,
        type: "fill",
        source,
        paint: { "fill-color": "#007eb6", "fill-opacity": ["case", isHovered, 0.5, 0.28] },
      },
      reference,
    );
    map.addLayer(
      {
        id: outline,
        type: "line",
        source,
        paint: { "line-color": "#007eb6", "line-width": ["case", isHovered, 3, 2] },
      },
      reference,
    );
  }

  function invalidateProjection(): void {
    projected = null;
  }

  function snapAt(point: Point): OsmDraftVertex | null {
    if (snapWays.length === 0) return null;
    projected ??= snapWays.map((way) => ({
      way,
      points: way.vertices.map(({ position }): OsmCoordinate => {
        const { x, y } = map.project(position);
        return [x, y];
      }),
    }));
    const hit = findOsmSnap([point.x, point.y], projected, snapRadius);
    if (!hit) return null;
    const snap = hit.target;
    if (snap.type === "node") return { position: snap.node.position, snap };

    const { lng, lat } = map.unproject(hit.point);
    const onWall = positionOnOsmSegment([lng, lat], snap.start.position, snap.end.position);
    if (!onWall || onWall.fraction <= 0 || onWall.fraction >= 1) return null;
    const position = roundOsmCoordinate(onWall.position);
    const fraction = positionOnOsmSegment(
      position,
      snap.start.position,
      snap.end.position,
    )?.fraction;
    if (fraction === undefined || fraction <= 0 || fraction >= 1) return null;
    return { position, snap };
  }

  function vertexAt(lngLat: LngLat): OsmDraftVertex {
    const { lng, lat } = lngLat.wrap();
    return snapAt(map.project(lngLat)) ?? { position: roundOsmCoordinate([lng, lat]) };
  }

  function atClosingCorner(point: Point): boolean {
    const vertices = polygon?.current.vertices;
    if (!vertices || vertices.length < 3) return false;
    return [vertices[0], vertices.at(-1)].some(
      (vertex) => vertex && map.project(vertex.position).dist(point) <= snapRadius,
    );
  }

  function prepareMap(): void {
    map.addSource(footprintSource, { type: "geojson", data: empty });
    map.addLayer({
      id: footprintSource,
      source: footprintSource,
      type: "fill",
      paint: { "fill-color": "#007eb6", "fill-opacity": 0.4, "fill-outline-color": "#007eb6" },
    });
    map.addSource(reference, { type: "geojson", data: empty });
    map.addLayer({
      id: reference,
      source: reference,
      type: "fill",
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": defaultDraftColor, "fill-opacity": 0.15 },
    });
    map.addLayer({
      id: referenceOutline,
      type: "line",
      source: reference,
      paint: { "line-color": defaultDraftColor, "line-width": 3 },
    });
    prepareCandidates();
    map.addLayer({
      id: connections,
      type: "circle",
      source: reference,
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": ["case", ["==", ["get", "connected"], true], 7, 4],
        "circle-color": "#e16819",
        "circle-stroke-width": 2,
        "circle-stroke-color": "#fff",
      },
    });
    map.on("move", invalidateProjection);
    map.on("resize", invalidateProjection);
    map.on("click", pick);
    map.on("mousemove", throttledHover);
    map.on("dblclick", preventDrawingZoom);
    map.getCanvas().addEventListener("keydown", drawingKey);
    map.on("mouseout", leave);
    map.on("movestart", leave);
  }

  function setDraftColor(color = defaultDraftColor): void {
    map.setPaintProperty(reference, "fill-color", color);
    map.setPaintProperty(referenceOutline, "line-color", color);
  }

  async function setCandidates(nearby: OsmOutline[], ways: OsmAreaWay[]): Promise<void> {
    throttledHover.cancel();
    snapWays = ways;
    invalidateProjection();
    stopHover();
    const features = nearby.map(({ base, ring }) => candidateFeature(base.id, ring));
    const drawn = new Set(nearby.map(({ base }) => base.id));
    for (const { id, vertices } of ways) {
      if (drawn.has(id)) continue;
      drawn.add(id);
      features.push(
        candidateFeature(
          id,
          vertices.map(({ position }) => position),
        ),
      );
    }
    await map.getSource<GeoJSONSource>(source)?.setData({
      type: "FeatureCollection",
      features,
    });
  }

  function paintDraft(
    preview?: OsmDraftVertex,
    dragged?: { index: number; vertex: OsmDraftVertex },
  ): void {
    if (!polygon) return;
    const { vertices, closed } = polygon.current;
    const corners = dragged ? vertices.with(dragged.index, dragged.vertex) : vertices;
    const path = preview && (corners.length > 0 || preview.snap) ? [...corners, preview] : corners;
    const coordinates = path.map(({ position }) => position);
    const features: GeoJSON.Feature[] = [];
    if (coordinates.length >= 3)
      features.push({ type: "Feature", properties: {}, geometry: polygonFromRing(coordinates) });
    else if (coordinates.length === 2)
      features.push({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates },
      });
    if (!closed) {
      for (const { position, snap } of path)
        features.push({
          type: "Feature",
          properties: { connected: Boolean(snap) },
          geometry: { type: "Point", coordinates: position },
        });
    }
    void map.getSource<GeoJSONSource>(reference)?.setData({ type: "FeatureCollection", features });
  }

  function addHandle(index: number, vertex: OsmDraftVertex): Marker {
    const element = document.createElement("div");
    element.className = "osm-editor-corner grid size-7 cursor-grab place-items-center";
    const dot = document.createElement("span");
    dot.className = "pointer-events-none size-3 rounded-full border-2 border-white";
    dot.style.backgroundColor = "var(--corner-color)";
    element.append(dot);
    const marker = new Marker({ element, draggable: true }).setLngLat(vertex.position).addTo(map);
    let dragged: OsmDraftVertex;
    marker.on("drag", () => {
      dragActive = true;
      dragged = vertexAt(marker.getLngLat());
      marker.setLngLat(dragged.position);
      element.style.setProperty("--corner-color", dragged.snap ? "#e16819" : "#007eb6");
      paintDraft(undefined, { index, vertex: dragged });
    });
    marker.on("dragend", () => {
      dragActive = false;
      polygon?.move(index, dragged);
    });
    return marker;
  }

  function showDraft(next: typeof polygon, way?: OsmOutline): void {
    polygon = next;
    stopHover();
    if (way?.base.id !== selectedWayId) {
      selectedWayId = way?.base.id;
      const filter: FilterSpecification =
        selectedWayId === undefined ? true : ["!=", ["id"], selectedWayId];
      map.setFilter(fill, filter);
      map.setFilter(outline, filter);
    }
    const vertices = polygon?.current.closed ? polygon.current.vertices : [];
    while (handles.length > vertices.length) handles.pop()?.remove();
    vertices.forEach((vertex, i) => {
      const handle = (handles[i] ??= addHandle(i, vertex));
      handle.setLngLat(vertex.position);
      handle.getElement().style.setProperty("--corner-color", vertex.snap ? "#e16819" : "#007eb6");
    });
    map.getCanvas().style.cursor = polygon && !polygon.current.closed ? "crosshair" : "";
    if (polygon) paintDraft();
    else
      void map.getSource<GeoJSONSource>(reference)?.setData(
        way
          ? {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: way.ring.concat(way.ring.slice(0, 1)),
              },
              properties: {},
            }
          : empty,
      );
  }

  function leave(): void {
    throttledHover.cancel();
    stopHover();
    if (polygon && !polygon.current.closed) paintDraft();
  }

  function drawingKey(event: KeyboardEvent): void {
    if (!polygon || polygon.current.closed || event.defaultPrevented || event.isComposing) return;
    if (event.key === "Escape") polygon.cancel();
    else if (event.key === "Enter") polygon.finish();
    else return;
    event.preventDefault();
  }

  function preventDrawingZoom(event: { preventDefault: () => void }): void {
    if (polygon && !polygon.current.closed) event.preventDefault();
  }

  function destroy(): void {
    throttledHover.cancel();
    stopHover();
    for (const marker of handles) marker.remove();
    map.off("move", invalidateProjection);
    map.off("resize", invalidateProjection);
    map.off("click", pick);
    map.off("dblclick", preventDrawingZoom);
    map.getCanvas().removeEventListener("keydown", drawingKey);
    map.off("mousemove", throttledHover);
    map.off("mouseout", leave);
    map.off("movestart", leave);
    for (const id of [fill, outline, footprintSource, connections, referenceOutline, reference])
      if (map.getLayer(id)) map.removeLayer(id);
    for (const id of [source, footprintSource, reference])
      if (map.getSource(id)) map.removeSource(id);
    map.getCanvas().style.cursor = "";
  }

  try {
    prepareMap();
  } catch (error) {
    destroy();
    throw error;
  }
  return {
    setCandidates,
    setDraftColor,
    showDraft,
    isDragging: () => dragActive,
    destroy,
  };
}
