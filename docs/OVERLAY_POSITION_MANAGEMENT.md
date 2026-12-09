# Overlay editing state

- `getOverlayById` derives `baselineCorners` and `baselineCaption` from the cached server image or original upload.
- `ownProposal` contains the current user's open caption/corners proposal. Missing fields are unchanged; `caption: null` clears the caption. Another requester's proposal belongs to the moderation store, never this patch.
- `showApprovedPosition` records the explicit choice to view approved corners. Otherwise, an open image editor or Contribute shows the user's proposed corners when available.
- The first committed move, resize, or crop creates an `OverlayHistory` with paired corners and image URLs. Before that, the overlay uses its resting position and original image. `baseline` is the untouched starting state and `current` is the live entry.
- A history entry's optional `cropRect` identifies its window within the pristine image at `baseline`. Repeated crops re-encode that original rather than the previous crop.

`overlayStore.commitOverlayEdit` pushes one state, skips unchanged entries and drops the redo branch. Cropping commits its pixels and corners together. `resetHistoryBaseline` clears the history and restores the resting corners and pristine image. The editor offers approved/suggested comparison before a geometry edit creates history.

In Explore, closing an image editor restores the approved corners on the map and keeps the draft. Submission uses the current history entry or, before the first geometry edit, the resting position, which can include the user's own proposal. It falls back to the baseline if those corners are invalid.

`unsavedState.ts` derives corner changes by comparing `current` to `baseline`, and caption changes by comparing the live caption to `getDraftDefaultCaption`. Returning to the starting corners is clean even when undo history remains. New local overlays are always unsaved.

`submitDraft` freezes edits through validation, uploads, the backend write, and receipt application. Success ingests backend snapshots and clears submitted draft history; failure retains drafts. Upload bookkeeping survives retries and reuses the uploaded file only while the image URL matches. The lock is released in `finally`; undo history does not survive successful submission.
