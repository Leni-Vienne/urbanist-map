import type { Context } from "hono";
import type { AppEnv } from "../lib/types";

export function getClientIp(c: Pick<Context<AppEnv>, "req" | "env">): string {
  // Cloudflare specific header (most secure if behind Cloudflare)
  const cfIp = c.req.header("cf-connecting-ip");
  if (cfIp) return cfIp;

  // Standard forwarded header (can contain multiple IPs, first is client)
  const forwardedFor = c.req.header("x-forwarded-for");
  if (forwardedFor) {
    return (forwardedFor.split(",")[0] ?? "").trim();
  }

  // In-process requests have no Bun connection.
  const server = c.env?.server ?? c.env;
  return server?.requestIP?.(c.req.raw)?.address ?? "unknown";
}
