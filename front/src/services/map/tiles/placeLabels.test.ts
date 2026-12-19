import { expect, test } from "bun:test";
import { placeDestination } from "./placeLabels";

const geometry = { type: "Point" as const, coordinates: [2.35, 48.85] };

test("countries, states and local labels fly directly without a directory lookup", () => {
  for (const [kind, zoom] of Object.entries({
    country: 5,
    state: 7,
    province: 7,
    suburb: 14,
    neighbourhood: 15,
  })) {
    expect(placeDestination({ geometry, properties: { class: kind, name: "Place" } }, 4)).toEqual({
      center: { lng: 2.35, lat: 48.85 },
      zoom,
      lookup: null,
    });
  }
});

test("settlements have a flight destination even without a Places match", () => {
  for (const kind of ["city", "town", "village"]) {
    const destination = placeDestination(
      {
        geometry: { type: "Point", coordinates: [364.35, 50.85] },
        properties: { class: kind, name: "Bruxelles", "name:en": "Brussels" },
      },
      16,
    );
    if (!destination) throw new Error("Missing destination");
    expect(destination.zoom).toBe(16);
    expect(destination.center.lng).toBeCloseTo(4.35);
    expect(destination.lookup).toEqual({
      ...destination.center,
      name: "Bruxelles",
      nameEn: "Brussels",
    });
  }
});
