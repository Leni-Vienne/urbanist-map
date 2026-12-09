import type { OsmCoordinate } from "./osmEditor";

export type OsmBounds = [west: number, south: number, east: number, north: number];
export type OsmEditorTile = [x: number, y: number];
export type OsmEditorTileCover = { tiles: OsmEditorTile[]; limited: boolean };
export const osmEditorTileSide = 2 ** 17;
const osmEditorMinZoom = 16;
const maxVisibleTiles = 12;
const maxLatitude = latitudeAt(0);
const noTiles: OsmEditorTileCover = { tiles: [], limited: false };

function latitudeAt(y: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / osmEditorTileSide))) * 180) / Math.PI;
}

function tileY(latitude: number): number {
  const clamped = Math.max(-maxLatitude, Math.min(maxLatitude, latitude));
  const y =
    ((1 - Math.asinh(Math.tan((clamped * Math.PI) / 180)) / Math.PI) * osmEditorTileSide) / 2;
  return Math.max(0, Math.min(osmEditorTileSide, y));
}

function tileX(longitude: number): number {
  return ((longitude + 180) * osmEditorTileSide) / 360;
}

export function osmEditorTileKey([x, y]: OsmEditorTile): number {
  return y * osmEditorTileSide + x;
}

export function osmEditorTileBounds([x, y]: OsmEditorTile): OsmBounds {
  const west = (x * 360) / osmEditorTileSide - 180;
  const east = ((x + 1) * 360) / osmEditorTileSide - 180;
  return [west, latitudeAt(y + 1), east, latitudeAt(y)];
}

export function coverOsmEditorViewport(
  [west, south, east, north]: OsmBounds,
  viewZoom: number,
  [longitude, latitude]: OsmCoordinate,
): OsmEditorTileCover {
  if (
    viewZoom < osmEditorMinZoom ||
    ![viewZoom, west, south, east, north, longitude, latitude].every(Number.isFinite) ||
    east <= west ||
    north <= south
  )
    return noTiles;
  const xStart = Math.floor(tileX(west));
  const xEnd = Math.ceil(tileX(east));
  const yStart = Math.floor(tileY(north) + 1e-8);
  const yEnd = Math.ceil(tileY(south) - 1e-8);
  if (xStart >= xEnd || yStart >= yEnd) return noTiles;

  const focusX = tileX(longitude);
  const world = Math.round(((xStart + xEnd) / 2 - focusX) / osmEditorTileSide);
  const centerX = Math.min(xEnd - 0.5, Math.max(xStart + 0.5, focusX + world * osmEditorTileSide));
  const centerY = Math.min(yEnd - 0.5, Math.max(yStart + 0.5, tileY(latitude)));
  const x = Math.floor(centerX);
  const y = Math.floor(centerY);
  const limited = (xEnd - xStart) * (yEnd - yStart) > maxVisibleTiles;
  const tiles: OsmEditorTile[] = [];
  // Restrict the search as well as the requests when a pitched view reaches the horizon.
  for (
    let row = Math.max(yStart, y - maxVisibleTiles);
    row < Math.min(yEnd, y + maxVisibleTiles);
    row++
  )
    for (
      let col = Math.max(xStart, x - maxVisibleTiles);
      col < Math.min(xEnd, x + maxVisibleTiles);
      col++
    )
      tiles.push([col, row]);
  function distance([col, row]: OsmEditorTile) {
    return (col + 0.5 - centerX) ** 2 + (row + 0.5 - centerY) ** 2;
  }
  return {
    limited,
    tiles: tiles
      .toSorted((a, b) => distance(a) - distance(b))
      .slice(0, maxVisibleTiles)
      .map(([col, row]) => [
        ((col % osmEditorTileSide) + osmEditorTileSide) % osmEditorTileSide,
        row,
      ]),
  };
}
