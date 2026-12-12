# Overlay editing state

- Missing personal proposal fields are unchanged. `caption: null` clears the caption. Moderation previews never enter a personal edit.
- Comparing the approved position is a viewing choice. It does not create a draft.
- The first committed move, resize, or crop creates an `OverlayHistory` with paired corners and image URLs. Before that, the overlay uses its resting position and original image. `baseline` is the untouched starting state and `current` is the live entry.
- A history entry's optional `cropRect` identifies its window within the pristine image at `baseline`. Repeated crops re-encode that original rather than the previous crop.

`overlayStore.commitOverlayEdit` pushes one state, skips unchanged entries and drops the redo branch. Cropping commits its pixels and corners together. `resetHistoryBaseline` clears the history and restores the resting corners and pristine image. The editor offers approved/suggested comparison before a geometry edit creates history.

Returning to Explore restores approved corners and keeps the draft. Closing the inline editor in Contribute keeps draft positions visible. After undoing back to the start, the editor and submission both follow the latest resting position. The original history baseline can be older than a server refresh.

Returning to the starting corners is clean even when redo remains available. New uploads are always unsaved.

`submitDraft` freezes edits through validation, uploads, the backend write, and receipt application. Success ingests backend snapshots and clears submitted draft history; failure retains drafts. Retrying uploads fresh files because unclaimed server uploads can expire. The lock is released in `finally`.
