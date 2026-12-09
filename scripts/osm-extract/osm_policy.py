"""OSM project selection and tag interpretation for both Python extractors.

Areal eligibility lives in back/src/scripts/osmArealPolicy.ts.
"""

# Linear transport policy

# Transport type mappings (single source of truth)
TRANSPORT_TYPES = {
    # Rail family
    'rail': ('rail', 'railway'),
    'tram': ('tram',),
    'subway': ('subway', 'metro'),
    'light_rail': ('light_rail',),
    'narrow_gauge': ('narrow_gauge',),
    'monorail': ('monorail',),
    'miniature': ('miniature',),
    # Aerial family
    'funicular': ('funicular',),
    'gondola': ('gondola',),
    'cable_car': ('cable_car', 'chair_lift', 'mixed_lift', 'drag_lift',
                  'j-bar', 't-bar', 'platter', 'rope_tow', 'zip_line'),
    # Road family ('highway' is the class-less umbrella value, e.g. proposed=highway)
    'road': ('motorway', 'trunk', 'primary', 'secondary', 'tertiary',
             'residential', 'unclassified', 'service', 'living_street', 'road', 'highway'),
    'bus': ('bus_guideway', 'busway'),
    # Active mobility
    'bike': ('cycleway', 'bicycle'),
    'pedestrian': ('pedestrian', 'footway', 'path', 'steps'),
    # Water ('waterway' is the class-less umbrella value, e.g. proposed=waterway)
    'waterway': ('canal', 'river', 'stream', 'waterway'),
    # Air
    'airport': ('runway', 'taxiway', 'airstrip'),
}

# Build reverse lookup: value -> canonical type
_VALUE_TO_TYPE = {}
for canonical, values in TRANSPORT_TYPES.items():
    for v in values:
        _VALUE_TO_TYPE[v] = canonical

# Broad transport groups for safe merging
BROAD_GROUPS = {
    'rail': ('rail', 'light_rail', 'subway', 'tram', 'narrow_gauge', 'monorail', 'miniature'),
    'road': ('road', 'bus'),
    'bike': ('bike',),
    'pedestrian': ('pedestrian',),
    'aerial': ('cable_car', 'gondola', 'funicular'),
    'waterway': ('waterway',),
    'airport': ('airport',),
}

_TYPE_TO_GROUP = {}
for group, types in BROAD_GROUPS.items():
    for t in types:
        _TYPE_TO_GROUP[t] = group

# All valid transport values for filtering ways
TRANSPORT_VALUES = set(_VALUE_TO_TYPE.keys())

_LIFECYCLE_STATUSES = ('proposed', 'construction', 'planned')
_PRIMARY_TRANSPORT_KEYS = ('railway', 'highway', 'waterway', 'aerialway', 'aeroway')
_TRANSPORT_KEY_FALLBACKS = (
    ('aerialway', 'cable_car'), ('railway', 'rail'), ('highway', 'road'),
    ('waterway', 'waterway'), ('aeroway', 'airport'),
)
_CYCLEWAY_KEYS = ('cycleway', 'cycleway:left', 'cycleway:right', 'cycleway:both')
_LIFECYCLE_PREFIX_KEYS = tuple(
    f'{status}:{key}'
    for status in _LIFECYCLE_STATUSES
    for key in _PRIMARY_TRANSPORT_KEYS
)
_URBAN_RAIL_VALUES = ('subway', 'tram', 'light_rail', 'monorail', 'miniature')
_URBAN_RAIL_CONSTRUCTION_KEYS = (
    'construction:electrified', 'construction:voltage',
    'construction:frequency', 'construction:tracks',
)


def get_transport_type(tags):
    """Derive canonical transport type from OSM tags."""
    # Check construction=/proposed=/planned= sub-type keys.
    # Collect all matched types first so bike can take priority over pedestrian.
    lifecycle_types = []
    for key in ('construction', 'proposed', 'planned'):
        val = tags.get(key, '')
        if val and val not in ('yes', 'no') and val in _VALUE_TO_TYPE:
            lifecycle_types.append(_VALUE_TO_TYPE[val])
    if lifecycle_types:
        return 'bike' if 'bike' in lifecycle_types else lifecycle_types[0]

    # Check lifecycle prefix keys: proposed:railway=subway, planned:highway=primary, etc.
    for stage in ('construction', 'proposed', 'planned'):
        for key, fallback in _TRANSPORT_KEY_FALLBACKS:
            val = tags.get(f'{stage}:{key}', '')
            if val:
                return _VALUE_TO_TYPE.get(val, fallback)

    # Check boolean flags for specific rail types
    for rail_type in ('subway', 'tram', 'light_rail', 'narrow_gauge', 'monorail', 'miniature'):
        if tags.get(rail_type) == 'yes':
            return _VALUE_TO_TYPE[rail_type]

    # A proposed cycle lane rides on a road with a live highway tag, so the cycleway
    # keys must win over the primary-key fallback (which would return 'road').
    if (not any(tags.get(k) in _LIFECYCLE_STATUSES for k in _PRIMARY_TRANSPORT_KEYS) and
            any(tags.get(k) in _LIFECYCLE_STATUSES for k in _CYCLEWAY_KEYS)):
        return 'bike'

    # Check primary keys
    for key, fallback in _TRANSPORT_KEY_FALLBACKS:
        val = tags.get(key, '')
        if val:
            # For X=proposed/construction/planned, check the matching lifecycle sub-type key
            if val in ('proposed', 'construction', 'planned'):
                specific = (tags.get(f'proposed:{key}', '') or
                            tags.get(f'construction:{key}', '') or
                            tags.get(f'planned:{key}', ''))
                if specific in _VALUE_TO_TYPE:
                    return _VALUE_TO_TYPE[specific]
            if val in _VALUE_TO_TYPE:
                return _VALUE_TO_TYPE[val]
            return fallback

    return ''  # fallback: unknown transport type


def broad_group(transport_type):
    """Map transport type to broad family (rail/road/active/aerial/waterway)."""
    return _TYPE_TO_GROUP.get(transport_type, 'other')


def get_linear_project_status(tags):
    """Linear lifecycle: construction, then planned, then proposed.

    """
    status_keys = (*_PRIMARY_TRANSPORT_KEYS, *_CYCLEWAY_KEYS, 'state')
    if any(tags.get(k) == 'construction' for k in status_keys):
        return 'under_construction'
    if tags.get('construction', '') not in ('', 'no'):
        return 'under_construction'
    if any(tags.get(f'construction:{k}') for k in _PRIMARY_TRANSPORT_KEYS):
        return 'under_construction'
    if (tags.get('railway') in _URBAN_RAIL_VALUES and
            any(tags.get(k) for k in _URBAN_RAIL_CONSTRUCTION_KEYS)):
        return 'under_construction'
    if any(tags.get(k) == 'planned' for k in status_keys):
        return 'planned'
    if tags.get('planned', '') not in ('', 'no'):
        return 'planned'
    if any(tags.get(f'planned:{k}') for k in _PRIMARY_TRANSPORT_KEYS):
        return 'planned'
    return 'proposed'


def aggregate_project_status(statuses):
    """Majority vote across way statuses; ties prefer the less certain status
    (proposed > planned > under_construction)."""
    counts = {'under_construction': 0, 'planned': 0, 'proposed': 0}
    for s in statuses:
        counts[s] += 1
    if counts['proposed'] >= counts['under_construction'] and counts['proposed'] >= counts['planned']:
        return 'proposed'
    if counts['planned'] >= counts['under_construction']:
        return 'planned'
    return 'under_construction'


def has_relation_lifecycle(tags):
    """Return whether relation tags explicitly describe future infrastructure."""
    if any(tags.get(key, '') not in ('', 'no')
           for key in ('construction', 'proposed', 'planned')):
        return True
    if any(tags.get(key) in _LIFECYCLE_STATUSES
           for key in (*_PRIMARY_TRANSPORT_KEYS, *_CYCLEWAY_KEYS, 'state')):
        return True
    if any(tags.get(key, '') not in ('', 'no') for key in _LIFECYCLE_PREFIX_KEYS):
        return True
    return (
        tags.get('railway') in _URBAN_RAIL_VALUES
        and any(tags.get(key, '') not in ('', 'no')
                for key in _URBAN_RAIL_CONSTRUCTION_KEYS)
    )


def is_transport_way(tags):
    """Return True if way represents proposed/construction/planned transport infrastructure."""
    # landuse/building ways are areas handled by the areal extractor; exclude them first
    # so lifecycle prefix keys like construction:railway don't accidentally pull them in.
    if 'landuse' in tags or tags.get('building', 'no') != 'no':
        return False

    # Explicit lifecycle status as primary key value: railway=proposed, highway=planned, etc.
    if any(tags.get(k) in _LIFECYCLE_STATUSES for k in _PRIMARY_TRANSPORT_KEYS):
        return True

    # Lifecycle prefix keys: proposed:railway=subway, planned:highway=primary, etc.
    if any(tags.get(k) for k in _LIFECYCLE_PREFIX_KEYS):
        return True

    # Lifecycle modifier (planned=yes / proposed=yes) on a typed transport way.
    # e.g. aerialway=chairlift + planned=yes, highway=primary + proposed=yes
    if any(tags.get(lc) == 'yes' for lc in ('planned', 'proposed')):
        if any(tags.get(k) and tags.get(k) not in _LIFECYCLE_STATUSES
               for k in _PRIMARY_TRANSPORT_KEYS):
            return True

    # Cycle lane proposed/under construction along an existing road:
    # highway=tertiary + cycleway=proposed (or cycleway:left/right/both)
    if any(tags.get(k) in _LIFECYCLE_STATUSES for k in _CYCLEWAY_KEYS):
        return True

    # Legacy state=proposed/construction/planned scheme on a typed transport way:
    # highway=secondary + state=proposed
    if tags.get('state') in _LIFECYCLE_STATUSES:
        if any(tags.get(k) and tags.get(k) not in _LIFECYCLE_STATUSES
               for k in _PRIMARY_TRANSPORT_KEYS):
            return True

    # Partially-built urban transit: track bed done but operational systems still
    # under construction (e.g. railway=subway + construction:electrified=contact_line).
    # Restricted to urban/transit rail types -- mainline rail electrification retrofits
    # are ongoing operations on existing lines, not new projects.
    if tags.get('railway') in _URBAN_RAIL_VALUES and any(
            tags.get(k) for k in _URBAN_RAIL_CONSTRUCTION_KEYS):
        return True

    return (tags.get('construction', '') in TRANSPORT_VALUES or
            tags.get('proposed', '') in TRANSPORT_VALUES or
            tags.get('planned', '') in TRANSPORT_VALUES)


def is_linear_project_relation(tags, candidate_member_count, member_way_count):
    """Whether a relation may group project ways; usable geometry is checked separately.

    Candidate counts include ways without usable geometry, so missing nodes do not
    change the route's eligibility. At least one renderable member must still be
    present for the extractor to emit the relation.
    """
    past_values = ('historic', 'abandoned', 'razed', 'dismantled', 'disused', 'removed')
    if any(tags.get(key, '') in past_values for key in _PRIMARY_TRANSPORT_KEYS):
        return False
    if tags.get('historic') or tags.get('abandoned'):
        return False
    if tags.get('type') == 'multipolygon':
        return False
    if tags.get('type') != 'route' or has_relation_lifecycle(tags):
        return True

    # Service routes over existing roads need an explicit project lifecycle.
    if tags.get('route', '') in ('bus', 'coach', 'trolleybus', 'share_taxi'):
        return False
    if not member_way_count:
        return False

    # Track routes require 75% candidate members; other routes require 50%.
    threshold = 0.75 if tags.get('route', '') == 'tracks' else 0.50
    return candidate_member_count / member_way_count >= threshold
