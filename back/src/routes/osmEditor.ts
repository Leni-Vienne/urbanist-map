import { and, eq, inArray } from "drizzle-orm";
import * as z from "zod";
import { osmEditorTileSide } from "@shared/osmEditorTiles";
import { db } from "../database";
import { importSources, oauthAccounts, projects } from "../db/schema";
import { auth } from "../lib/auth";
import { localOsmSandbox, osmProjectSource, osmProvider, osmSandbox } from "../lib/osmServer";
import * as rateLimit from "../lib/rateLimit";
import { loggedInProcedure, router, TRPCError } from "../trpc";
import {
  loadOsmFeature,
  lookupOsmWays,
  osmPublishSchema,
  osmWayIdSchema,
  osmWayLookupSchema,
  publishOsmFeature,
  readOsmScopes,
} from "../services/osmEditor";
import { getOsmSnappingTile, invalidateOsmSnappingTiles } from "../services/osmEditorTiles";
import { logger } from "../services/logger";
import { syncPublishedOsmWay } from "../services/syncPublishedOsmWay";
import type { Context } from "hono";
import type { AppEnv } from "../lib/types";

const publishing = new Set<string>();
const tileIndex = z
  .int()
  .min(0)
  .max(osmEditorTileSide - 1);
const tileInput = z.tuple([tileIndex, tileIndex]);

function limitReads(userId: string, tiles = false): void {
  const allowed = tiles
    ? rateLimit.check(`osm-tiles:${userId}`, 90, 60_000)
    : rateLimit.check(`osm-read:${userId}`, 30, 60_000);
  if (!allowed) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "osmEditor.rateLimited" });
  }
}

async function osmWriteToken(userId: string, hono: Context<AppEnv>): Promise<string | null> {
  const accounts = await db
    .select({ id: oauthAccounts.id, scope: oauthAccounts.scope, token: oauthAccounts.accessToken })
    .from(oauthAccounts)
    .where(and(eq(oauthAccounts.userId, userId), eq(oauthAccounts.provider, osmProvider)))
    .limit(2);
  const [account] = accounts;
  if (accounts.length !== 1 || !account?.token) return null;
  const result = await auth.api
    .getAccessToken({
      headers: hono.req.raw.headers,
      body: { accountId: account.id },
    })
    .catch(function authFailed() {
      return null;
    });
  const token = result?.accessToken;
  if (!token) return null;
  if (account.scope?.split(/[\s,]+/u).includes("write_api")) return token;

  // Better Auth preserves the stored scopes when an existing user signs in again.
  const scopes = await readOsmScopes(token);
  if (!scopes.includes("write_api")) return null;
  await db
    .update(oauthAccounts)
    .set({ scope: scopes.join(",") })
    .where(
      and(
        eq(oauthAccounts.id, account.id),
        eq(oauthAccounts.userId, userId),
        eq(oauthAccounts.accessToken, account.token),
      ),
    );
  return token;
}

function needsAuthorization(): TRPCError {
  return new TRPCError({ code: "UNAUTHORIZED", message: "osmEditor.authorize" });
}

async function lookupWaysWithProjects(input: Parameters<typeof lookupOsmWays>[0]) {
  const { way, candidates } = await lookupOsmWays(input);
  const ways = way ? [way] : candidates;
  const rows =
    ways.length > 0 && (!osmSandbox || localOsmSandbox)
      ? await db
          .select({ id: projects.id, externalId: projects.externalId })
          .from(projects)
          .innerJoin(importSources, eq(importSources.id, projects.importSourceId))
          .where(
            and(
              eq(importSources.slug, osmProjectSource(osmSandbox).slug),
              eq(projects.inProjectIndex, true),
              inArray(
                projects.externalId,
                ways.map(({ base }) => `way/${base.id}`),
              ),
            ),
          )
      : [];
  const ids = new Map(rows.map(({ externalId, id }) => [externalId, id]));
  const linkProject = (found: (typeof ways)[number]) => ({
    ...found,
    projectId: ids.get(`way/${found.base.id}`) ?? null,
  });
  return { way: way ? linkProject(way) : null, candidates: candidates.map(linkProject) };
}

export const osmEditorRouter = router({
  authorization: loggedInProcedure.query(async function authorization({ ctx }) {
    limitReads(ctx.user.id);
    return Boolean(await osmWriteToken(ctx.user.id, ctx.hono));
  }),
  lookup: loggedInProcedure.input(osmWayLookupSchema).query(({ input, ctx }) => {
    limitReads(ctx.user.id);
    return lookupWaysWithProjects(input);
  }),
  snappingTile: loggedInProcedure.input(tileInput).query(({ input, ctx }) => {
    limitReads(ctx.user.id, true);
    ctx.hono.header("Cache-Control", "no-store");
    return getOsmSnappingTile(input, ctx.hono.req.raw.signal);
  }),
  way: loggedInProcedure.input(osmWayIdSchema).query(async function way({ input, ctx }) {
    limitReads(ctx.user.id);
    return loadOsmFeature(input.id);
  }),
  publish: loggedInProcedure.input(osmPublishSchema).mutation(async function publish({
    input,
    ctx,
  }) {
    const userId = ctx.user.id;
    if (publishing.has(userId)) {
      throw new TRPCError({ code: "CONFLICT", message: "osmEditor.alreadyPublishing" });
    }
    if (!rateLimit.check(`osm-write:${userId}`, 10, 60_000)) {
      throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "osmEditor.rateLimited" });
    }
    publishing.add(userId);
    const startedAt = Date.now();
    try {
      const token = await osmWriteToken(userId, ctx.hono);
      if (!token) throw needsAuthorization();
      const result = await publishOsmFeature(input, token);
      logger.info(
        {
          event: "osm_publish",
          action: input.base ? "edit" : "create",
          outcome: result.status,
          wayId: result.wayId ?? "",
          changesetId: result.changesetId,
          userId,
          username: ctx.user.username ?? "",
          duration: Date.now() - startedAt,
          ...(result.status === "rejected" ? { reason: result.reason } : {}),
        },
        "OSM edit publish finished",
      );
      if (result.status !== "rejected") invalidateOsmSnappingTiles();
      if (result.status !== "published") return result;
      const { changesetId, wayId, wayVersion } = result;
      const receipt = { status: result.status, changesetId, wayId };
      if (osmSandbox && !localOsmSandbox)
        return { ...receipt, urbanistSync: "sandbox" as const, projectId: null };
      try {
        if (wayVersion === null) throw new Error("OSM did not return the published way version");
        return { ...receipt, ...(await syncPublishedOsmWay(wayId, wayVersion)) };
      } catch (error) {
        logger.error({ err: error, wayId, changesetId }, "Failed to sync published OSM way");
        return { ...receipt, urbanistSync: "deferred" as const, projectId: null };
      }
    } catch (error) {
      logger.warn(
        {
          event: "osm_publish",
          action: input.base ? "edit" : "create",
          outcome: "error",
          code: error instanceof TRPCError ? error.code : "INTERNAL_SERVER_ERROR",
          reason: error instanceof Error ? error.message : String(error),
          userId,
          username: ctx.user.username ?? "",
          duration: Date.now() - startedAt,
        },
        "OSM edit publish failed",
      );
      if (error instanceof TRPCError && error.message === "osmEditor.snapConflict")
        invalidateOsmSnappingTiles();
      throw error;
    } finally {
      publishing.delete(userId);
    }
  }),
});
