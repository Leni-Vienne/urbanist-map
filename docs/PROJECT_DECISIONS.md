# Urbanist Map project decisions

Urbanist Map focuses on urban projects in progress. Contributors edit the OpenStreetMap polygons behind a project directly in OpenStreetMap and submit project images to Urbanist Map for review. The editor is designed for someone new to OSM who wants to update one feature at a time. Roads are a possible future feature. Multi-building editing, relation editing, and detailed 3D building design are outside the editor's scope.

## OSM editor implementation status

| Decision                                                     | Status                                                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Update projects immediately after publishing                 | Implemented. Verified in the sandbox for a new way and an existing building conversion.                         |
| Keep approved images visible when a project leaves the index | Implemented. Tile tests passed. A sandbox publish on a project with an approved image still needs verification. |
| Keep snapping on and remove its checkbox                     | Implemented.                                                                                                    |
| Add **All tags** with a preview of the tag changes           | Implemented.                                                                                                    |

## Editing OpenStreetMap

### Find the way

- **Edit OSM data** in a project's Contribute card opens the current OSM way linked to that project. Keep the camera in place. Put this action below the OSM attribution and modified date, apart from the image actions in the footer.
- If the linked object is ineligible, show **OSM editing unavailable** in that same place. Let the contributor expand it to see the specific reason, such as a grouped project or a way from a different OSM server.
- **Edit OpenStreetMap** in the desktop sidebar header or the mobile Contribute **Images** header starts map selection. This path can find a way that has never been imported into Urbanist Map. The guest contribution panel offers OSM sign-in.
- Highlight the single basemap footprint under the pointer when one is visible. A multipart basemap feature should highlight only the component the pointer is over. Click or tap anywhere to search OSM, including where the basemap shows no footprint. Opening, hovering, and panning make no OSM selection requests. Selection works at the current zoom and preserves the camera.
- Open the form immediately for a clear hit. When ways overlap or only nearby matches exist, show their outlines and give each candidate a selectable panel entry. A name or an object type and OSM way number must distinguish the candidates, even when one outline obscures another. Keep the alternatives available once the form opens. After a miss, let the contributor try another spot or draw a new polygon.
- Switch candidates directly. Confirm before discarding unpublished work, and keep the draft if the new way fails to load. **Back** from a map-selected way returns to picking. **Cancel** from a card-opened way returns to its project.

### Draw and fill in details

- Existing ways have read-only outlines. Edit their tags while retaining their node references. Shared nodes do not make an otherwise eligible way ineligible for tag edits. The server enforces the geometry restriction.
- **Draw a new polygon** places corners on the map. Close it from the first corner or with Enter, then drag the visible handles to adjust it. A completed drag is one undo step. Undo and redo restore any snap connection as well as coordinates. Switching basemaps preserves both unfinished and closed drawings.
- Snapping is always on for new polygons. A corner snap reuses the actual OSM node. A wall snap inserts a shared point into all eligible outlines that own the wall. Publish the connected changes together. Drag a corner away to detach it.
- Exclude address and entrance nodes from snapping, including a wall snap within the protected corner's snap radius. Enforce that rule at publish time. Show contributors when their new polygon will reuse nodes or add points to other outlines.
- Load nearby topology only while editing a new polygon. Fetch bounded tiles, reuse loaded coverage, cancel work that leaves the view, and let the contributor retry failed loads. A snapping conflict refreshes visible topology while preserving the polygon. A way chosen from an ambiguous lookup opens from the data already returned.
- In **Feature Type**, prioritize in-progress projects. **Building Under Construction** goes first wherever it is available. For a new polygon, **Construction Area** comes next, before finished building types. Options contain type names. Put the building-footprint versus whole-site guidance below the field when a new polygon has an unset or construction type.
- Color the active outline and fill from the project palette as soon as the feature type changes. Both construction types use the construction color. An unset type uses the drawing color. Keep candidate and snap highlights distinct from the active way.
- Keep common fields labeled and preserve tags outside the form. An existing way can keep an unlisted type while the contributor changes other fields. Preserve date precision when the contributor knows only the year or month. The editor can follow the site language or translate the whole editor or field labels only.
- **All tags** opens the same draft as the guided form. Add, change, or remove tags on the selected way while preserving untouched values. The publish preview includes additions, replacements, and removals, including the obsolete construction use cleared by a feature type change.

### Authorize, leave, and publish

- Keep the editor frame and its cancel or back control usable while the form loads. Preserve the active image drafts and contribution snapshot when opening and closing the OSM editor.
- Use OSM sign-in and obtain OSM write permission before publishing. Return from authorization to the same draft and preserve the intended map framing. Scope restored drafts to the signed-in account.
- Opening the drawing tool and hovering are clean. Start guarding the draft once the contributor places a corner or changes a field. Protect dirty drafts when leaving via Back, the tabs, routes, or the browser. Escape clearing a partial outline returns to a clean state if the fields are untouched.
- Enable **Publish to OpenStreetMap** from the same validated payload that will be sent. A new way needs a closed polygon and feature type. An existing way needs a valid tag change. Use **Publish to sandbox** in sandbox mode.
- Preserve the draft on a version conflict. If a snapping connection is out of date, let the contributor reconnect the corner or move it away. If the upload outcome is unknown, prevent a repeat submission and ask the contributor to check OSM. Show the changeset link when available.

[OSM editing UX](OSM_EDITING.md)

## When a published edit appears on Urbanist Map

- OpenStreetMap confirms the write first. Urbanist Map displays server-owned project rows in the map, hover card, detail card, and Explore list. The frontend must never merge, re-filter, reorder, or patch those rows to simulate an import.
- Apply the daily areal eligibility and classification rules after each editor publish. Eligible new ways, conversions, and classification changes update the map immediately and open their project card in Explore.
- Keep approved images public when a way leaves the project index. Distinguish an exclusion from a local sync failure in the publish confirmation.
- Protect a confirmed single-way edit from older snapshots using its OSM version. A grouped project's timestamp can move backwards when a recently edited member leaves it.

## Sandbox and local development

- Exercise the real card, map, and Explore behavior against genuine OSM sandbox ways and a loopback development database. A sandbox project has the native sandbox way ID and the `osm_sandbox` source. The editor reads and writes that same way. The source must match the configured OSM server.
- `bun run osm:seed-sandbox` explicitly seeds the Eiffel Tower and Tour Montparnasse in a local database with the app schema. Pass sandbox way IDs to seed other ways or refresh them after lifecycle changes. Seeding downloads the current sandbox tags and outlines and writes local project rows. The daily import reads live OSM only.
- The public OSM sandbox at `master.apis.dev.openstreetmap.org` is shared. Two maintainers working on the same seeded ID can change the same remote way. Each maintainer's Urbanist Map database has its own seeded project rows. Use the Odéon sandbox block to test shared corners and walls.
- Use Bun for project commands. Keep Vue DevTools v9 and Vue Tracer in local development. Normal production builds leave the DevTools dock and Rolldown profiling off. Request profiling explicitly when needed.

## Explore, navigation, and the project card

- **Urbanist Map** shows projects with approved images. **OpenStreetMap** includes the broader OSM project list. Keep the active Explore tab's rows on screen when refreshing its filters. When switching between the two tabs, even through Contribute, show the target tab's loading state until its own rows arrive.
- Let the server decide Explore membership and order. The map-area filter can include a project because its placed image intersects the area, even when the project polygon is outside it. Feed rows use the center and bounds for hover and navigation. The detail endpoint owns full project geometry.
- Apply map filters to the tiles already loaded. Cluster counts and membership may be approximate under combined filters. A filter change must never trigger a refetch of all tiles.
- Keep the desktop project card above the tabs and the plain wordmark at the top. Use a compact cover and a 450 px maximum for the desktop Contribute card. Keep its close control reachable as the cover scrolls away.
- On mobile, use a tappable thumbnail beside the title and keep the top-right Contribute pencil. The drawer handle matches the card in both themes. Content switches immediately when a card opens or closes. The drawer remains resizable and honors Reduce Motion for its own animation.
- Group the title, category and status chips, and compact location in the header. Prefer neighborhood and city, then city alone, then region and country. Keep the location on one line. Show a compact image cover that opens to a larger view.
- Stack dates and project references one per line without dividers. Show real project descriptions. Wikidata supplies media and remains a reference link. Use blue links and the same treatment for **Source** and **Website**. When their URLs duplicate, show **Website** only. Format only valid Wikipedia links as links.
- Put the OSM attribution and modified date below the properties, inside the scrollable area in both Explore and Contribute. Give that metadata and the OSM availability explanation the same text size as the details.
- Wait for the approved-image data before showing a layout that depends on it. Selecting a render in Explore should open it as the cover. Clear the previous share slug as soon as an uncached project is selected.
- Filter drains and their labels from the plan basemap. Keep other waterways visible. Keep the scope of OSM editor changes to the editor. Changes to cluster semantics, project-link rendering, overlay ownership, or daily-import precedence need their own product justification.

## Images and moderation

- Keep images, placement edits, and captions in Urbanist Map's moderation workflow. A placed overlay, a reference photo, and a render have distinct roles. **Add image** and **Send** belong together in the Contribute card footer. On mobile, show **Send** when there are unsent image edits.
- Show one gallery image per row with dividers between rows and a single **⋯** menu for available actions. Expand the editor in the selected row so the caption and thumbnail stay together and the rest of the card remains usable. A map-overlay pencil should take the contributor to that image's controls without reframing the map. Keep drafts when switching images.
- Let approved images be replaced. Pending images keep their uploaded file while the contributor edits the permitted details. Hide **Replace** while the contributor has a pending or conflicted change to that image. Keep the corresponding edit and withdrawal actions where applicable.
- Allow one approved render per project and support a pending replacement. Keep the current render public through review, then swap it on approval. The migration keeps the newest among existing duplicates and marks the others replaced. It was generated for manual application.
- Omit an empty gallery and avoid a redundant gallery heading. Keep **Add image** available. Open a render or photo at full size in a dark lightbox with the close button inside the upper-right edge of the fitted image. Keep this button fixed while zooming and panning. Clamp panning so the image still covers its frame after zoom or resize. Approved or pending map overlays focus their map placement when selected.
- **Send** reviews the project's staged changes together. Removing a position change from review can leave a caption-only submission. Closing an Explore image editor restores the published map position and retains the local draft for reopening.
- Offer **Published / Proposed** to compare a pending placement in place. Keep that comparison separate from the position submitted for review. A plain click on a map overlay can use its existing map data. Load current edit details when needed for editing.
- **My Contributions** and the Contribute map use one server-owned contribution snapshot. Full reads and write receipts provide the same entry shape, including review status, open requests, and optional placement. A successful submission replaces that entry and clears its draft. History can keep a reviewed record after its placement is removed. Preserve newer local edits when a stale response arrives.
- Keep drafts private, show pending placements to their contributor, and keep the public version visible during review. Show reviewed outcomes under **History**, collapsed by default.

[Image contribution workflow](IMAGE_CONTRIBUTIONS.md) · [Overlay position behavior](OVERLAY_POSITION_MANAGEMENT.md)

## Project properties and dates

- Keep the project columns needed for identity, joins, filters, and mapping. Derive dates, description, and source URL from the original OSM tags in `external_properties` for both the card and SEO. Drop the six legacy date and precision columns plus description and source URL without a backfill. The migration was generated for manual application.
- Interpret `start_date` in context. On a construction-site outline it can indicate when work began. On a completed feature it indicates when that feature came into existence or use. Preserve year, month, or day precision. Show an original building's `construction_date` separately from an expected opening when both apply.
- Treat `opening_date` as expected opening. A known actual start for a construction site takes precedence over `construction_start_expected`. Show **End of use** only when explicit disuse, abandonment, demolition, or removal tags support it. `opening_hours=closed` describes closure and is insufficient for that label.

## Maintenance decisions

- In UX specs, use one list item per action or outcome. State where the action appears, how to identify it today, what it does, and what the user can do next. Preserve intended user outcomes and leave incidental controls, ordering, colors, and implementation details free to change.
- Keep UI text localized in English and French and use theme-aware styles. Use focused verification once per change set and get permission before browser or computer-use checks. Leave new edits on staged files unstaged so the original stage remains comparable.
- The owner applies migrations. Dockerfiles, Compose, the deploy workflow, and production runtime changes require prior approval. Time-consuming scripts show timestamped progress without flooding the terminal.
- The approved production disk expansion grew the host NVMe's LVM partition to use the replacement disk's available capacity. The added space is in the host volume group for allocation. The operation targeted the host partition.

## Session references

The 46 non-archived local project sessions cover **November 28 through December 5, 2026**. The first eight characters of each thread ID identify its saved transcript. Dates refer to the relevant exchange.

| Topic                                           | Local Codex transcripts                                                                                                                                                 |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OSM form, authorization, and draft handling     | Nov 28 `01a222fa`, `01a22307`, `01a223b4`, `01a223f0`                                                                                                                   |
| Publishing and the project index                | Nov 28–Dec 4 `01a2240d`, Nov 29–30 `01a22951`, Dec 4 `01a24089`                                                                                                         |
| Sandbox and development tools                   | Nov 29 `01a228d3`, Nov 30 `01a22bcc`, `01a22db1`, Dec 4 `01a24089`                                                                                                      |
| Map lookup, drawing, snapping, and feature type | Dec 3–4 `01a23b9a`, `01a23e2c`, Dec 4 `01a24083`, `01a2409e`, Dec 5 `01a2462d`                                                                                          |
| Card layout, navigation, and basemap            | Nov 30 `01a22d90`, Dec 1 `01a22ec7`, `01a22ed0`, Dec 2 `01a236a3`, `01a23732`, `01a23784`, `01a2378b`, `01a23796`, `01a2381e`, `01a23839`, Dec 4 `01a23e2c`, `01a2409e` |
| Images, gallery, and contribution snapshot      | Nov 28 `01a22338`, Nov 30 `01a2299b`, `01a22bf5`, `01a22c28`, `01a22d83`, Dec 2 `01a236a9`, `01a236c8`, `01a236cd`, `01a23702`, `01a2380b`                              |
| Tag editor direction and project properties     | Dec 2–5 `01a238b0`                                                                                                                                                      |
| Production host and UX documentation            | Nov 30 `01a22d63`, Dec 4 `01a24216`, `01a2421e`                                                                                                                         |
