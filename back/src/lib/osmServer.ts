import * as z from "zod";
import { liveOsmWebsite, sandboxOsmWebsite } from "@shared/osmEditor";

export const osmSandbox = z.enum(["0", "1"]).default("0").parse(process.env.OSM_SANDBOX) === "1";
const databaseHost = URL.parse(process.env.DATABASE_URL ?? "")?.hostname;
export const localOsmSandbox =
  osmSandbox &&
  process.env.NODE_ENV === "development" &&
  (databaseHost === "localhost" || databaseHost === "127.0.0.1" || databaseHost === "[::1]");
export const osmProvider = osmSandbox ? "osm-sandbox" : "osm";
export const osmWebsite = osmSandbox ? sandboxOsmWebsite : liveOsmWebsite;
export const osmApi = `${osmSandbox ? sandboxOsmWebsite : "https://api.openstreetmap.org"}/api/0.6`;
export const liveOsmSourceSlug = "osm_world";
const sandboxOsmSourceSlug = "osm_sandbox";

export function osmProjectSource(sandbox: boolean) {
  return {
    slug: sandbox ? sandboxOsmSourceSlug : liveOsmSourceSlug,
    name: "OpenStreetMap",
    type: "osm" as const,
    urlTemplate: `${sandbox ? sandboxOsmWebsite : liveOsmWebsite}/{id}`,
    attribution: "© OpenStreetMap contributors",
    enabled: true,
  };
}
