# Editing OpenStreetMap in Urbanist Map

- Draw a new building or construction-site polygon, or edit the details of an existing one.
- Publish directly to OpenStreetMap. Image submissions use a separate workflow.
- Preserve the contributor outcomes when redesigning the editor. The labels, placements, and shortcuts below describe the current interface and can evolve.

## Edit a way already linked to a project

- The **Edit OSM data** pencil in the project card opens the linked OpenStreetMap way, with its details filled in and the map camera in place.
- For a project without an editable building or construction-site way, choose **Images** and expand **OSM editing unavailable** to see the reason.

## Find an existing way on the map

- Open **Edit OpenStreetMap** from the desktop sidebar header or from the **Images** header in the mobile **Contribute** drawer. Start here to edit a building or construction site that has no Urbanist Map project.
- At **Select a building or construction site on the map**, pan to the location and click or tap. Hover highlights project shapes and basemap footprints. Click a project to open its linked way, or click elsewhere to search OpenStreetMap at that location. Moving the map cancels a search in progress.
- **One way under the click.** Open its editor immediately, with its existing details and a reference outline. Keep the map camera in place.
- **Overlapping ways or only nearby matches.** Show **Select a highlighted feature on the map to edit it** and give the contributor two ways to choose:
  - **On the map.** Highlight candidate outlines so contributors can choose by location. Click or tap the polygon to open its editor.
  - **In the editor panel.** Let contributors choose a specific way even when its outline is obscured by another. Today, the buttons below the prompt show the name or a label such as **Building #123456** or **Construction site #123456** with the OSM way number. Each button opens that way's editor.
  - After selection, make it clear which way is being edited and keep the alternatives available. Selecting another candidate or searching a new spot lets the contributor switch. Ask before replacing a draft with unpublished changes.
- **No editable ways nearby.** Show **No editable way found here. Select another spot on the map.** Click or tap another location, or choose **Draw a new polygon** below the prompt if a new way is needed.
- **Back** from a draft opened through the picker returns to picking. **Back** from the picker closes the editor.

## Sign in and authorize editing

- **Sign in with OpenStreetMap** appears when the editor needs a signed-in contributor.
- **Authorize OpenStreetMap editing** appears when the contributor is signed in and editing permission is needed. If prompted again mid-edit, return to the same draft after authorization.

## Draw a new way

- **Draw a new polygon** is available while picking a way. It opens **Add a project** and turns map clicks into corner placement.
- Place at least three corners. Select the first corner again to close the polygon, then drag the corner handles to reshape it.
- With the map focused, **Enter** closes the polygon and **Escape** clears an unfinished outline. Use **Ctrl/Cmd+Z** to undo and **Ctrl/Cmd+Shift+Z** or **Ctrl/Cmd+Y** to redo outline edits.
- New polygon corners snap to nearby corners and walls. A wall connection adds a shared point to the existing outline when published.
  - The form counts reused corners and existing outlines that will receive shared points.
  - Drag an attached corner away to detach it.
  - **Retry loading this area** appears if some nearby outlines could not be loaded. Zoom in if the editor asks for a closer view.
- **Back** returns to picking. Ask before discarding a drawing or form edits. Opening the drawing tool by itself requires no confirmation to leave.

## Fill in the details

- **Feature type** is searchable. A new polygon needs a type. For construction, choose between the footprint of the building under construction and the boundary of the whole site.
- For an existing way, the outline is read-only. Type choices stay within the way's current category. **Keep existing type** lets contributors edit other fields when its current type is outside the offered choices.
- **Name**, **Description**, and **Website** describe the feature. **Intended use** and opening or completion dates appear where applicable.
- Open **All tags** to add, change, or remove tags directly. The guided fields reflect those edits. An existing building or construction area keeps its category.
- Enter a date using **Year**, **Month**, and **Day**. Leave month or day blank when only part of the date is known. If an existing OSM date cannot be shown in those fields, display the original value alongside **Clear date**.
- **Editor language** offers **Automatic** to follow the site, **Whole editor** translations, and **Field labels only** translations.
- **Back** returns to the project card when the editor was opened with **Edit OSM data**. Ask before discarding unpublished changes.

## Publish

- **Review changes** opens a dialog with the values that will be added, replaced, or removed. Check it after changing the feature type, which can remove an obsolete `construction` tag.
  - **Evidence for this edit** is optional and appears in the OpenStreetMap edit history.
  - **Back to editing** keeps the draft. **Publish to OpenStreetMap** sends the reviewed edit. In sandbox mode, **Publish to sandbox** sends it to the test map.
- **Published and updated on Urbanist Map.** An eligible way appears as soon as the publish is confirmed, with its project card open in **Explore**.
- **Published on OpenStreetMap.** The confirmation says when the way falls outside project coverage or when a local sync failed. Approved images stay public if the way leaves the project index.
- **Way changed during editing.** Keep the draft available for review and block publication of that draft.
- **A connection can no longer be published.** Keep the polygon and ask the contributor to reconnect the affected corners to the updated outlines or move them away.
- **Result unknown.** Ask the contributor to check OpenStreetMap before repeating the edit. Show **View edit on OpenStreetMap** when a changeset link is available.
