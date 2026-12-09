import type { NormalizedRect } from "@/types/index";
import { imageRequiresCredentials } from "@/utils/imageUrl";
import {
  normToLngLat,
  type Corner,
  type NormPoint,
  type Quad,
  type OverlayTransform,
} from "./transform";

export const fullImage: NormalizedRect = { u0: 0, u1: 1, v0: 0, v1: 1 };

export function cropCorners(base: OverlayTransform, { u0, u1, v0, v1 }: NormalizedRect): Quad {
  return [
    normToLngLat(base, u0, v0),
    normToLngLat(base, u1, v0),
    normToLngLat(base, u1, v1),
    normToLngLat(base, u0, v1),
  ];
}

export function edgeMidpoints(base: OverlayTransform, { u0, u1, v0, v1 }: NormalizedRect): Quad {
  const u = (u0 + u1) / 2;
  const v = (v0 + v1) / 2;
  return [
    normToLngLat(base, u, v0),
    normToLngLat(base, u1, v),
    normToLngLat(base, u, v1),
    normToLngLat(base, u0, v),
  ];
}

export function trimEdge(b: NormalizedRect, edge: Corner, { u, v }: NormPoint): NormalizedRect {
  if (edge === 0) return { ...b, v0: Math.max(0, Math.min(v, b.v1 - 0.05)) };
  if (edge === 1) return { ...b, u1: Math.min(1, Math.max(u, b.u0 + 0.05)) };
  if (edge === 2) return { ...b, v1: Math.min(1, Math.max(v, b.v0 + 0.05)) };
  return { ...b, u0: Math.max(0, Math.min(u, b.u1 - 0.05)) };
}

export function composeRect(base: NormalizedRect, sub: NormalizedRect): NormalizedRect {
  const bw = base.u1 - base.u0;
  const bh = base.v1 - base.v0;
  return {
    u0: base.u0 + sub.u0 * bw,
    u1: base.u0 + sub.u1 * bw,
    v0: base.v0 + sub.v0 * bh,
    v1: base.v0 + sub.v1 * bh,
  };
}

export async function cropImageToDataUrl(url: string, bounds: NormalizedRect): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    if (imageRequiresCredentials(url)) image.crossOrigin = "use-credentials";
    else if (!url.startsWith("data:") && !url.startsWith("blob:")) image.crossOrigin = "anonymous";
    image.addEventListener("load", () => resolve(image));
    image.addEventListener("error", () => reject(new Error("Failed to load image for cropping")));
    image.src = url;
  });

  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const sx = Math.round(bounds.u0 * W);
  const sy = Math.round(bounds.v0 * H);
  const sw = Math.max(1, Math.round((bounds.u1 - bounds.u0) * W));
  const sh = Math.max(1, Math.round((bounds.v1 - bounds.v0) * H));

  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);

  // Diagrams often encode smaller losslessly than as WebP.
  const webp = canvas.toDataURL("image/webp", 0.95);
  const png = canvas.toDataURL("image/png");
  return png.length < webp.length ? png : webp;
}
