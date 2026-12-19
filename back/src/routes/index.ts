import { router } from "../trpc";
import { projectRouter } from "./project";
import { overlayRouter } from "./overlay";
import { boundariesRouter } from "./boundaries";
import { moderationRouter } from "./moderation/index";
import { changesRouter } from "./changes";
import { accountRouter } from "./account";
import { adminRouter } from "./admin";
import { placesRouter } from "./places";
import { feedRouter } from "./feed";
import { submissionRouter } from "./submission";
import { osmEditorRouter } from "./osmEditor";

export const appRouter = router({
  account: accountRouter,
  project: projectRouter,
  moderation: moderationRouter,
  boundaries: boundariesRouter,
  overlay: overlayRouter,
  changes: changesRouter,
  admin: adminRouter,
  feed: feedRouter,
  places: placesRouter,
  submission: submissionRouter,
  osmEditor: osmEditorRouter,
});

export type AppRouter = typeof appRouter;
