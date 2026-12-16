#!/usr/bin/env python3
"""
Extract proposed/construction large buildings and landuse areas from OSM.

This script parses areal geometries (polygons/multipolygons), calculates their
approximate surface area, and filters out single-family homes or small structures
to retain only large urban developments, commercial centers, and apartment complexes.
"""

import osmium
import osmium.geom
import shapely.wkb
import math
import json
import subprocess
import argparse
from pathlib import Path
import tempfile
from shapely.geometry import mapping, Polygon

from osm_log import get_logger, timed_step
from osm_tags import tags_to_dict

LOGGER = get_logger('areal')


def _parse_args():
    parser = argparse.ArgumentParser(description='Extract proposed/construction areal features from OSM.')
    parser.add_argument('--source', default='planet-latest_proposed_areal.osm.pbf',
                        help='Filtered areal PBF file')
    parser.add_argument('--output', default='planet-latest_proposed_areal.geojson',
                        help='Output GeoJSON file path')
    return parser.parse_args()


STAGES = ('construction', 'proposed', 'planned')


def might_be_areal_project(tags):
    # A cheap positive screen before geometry assembly. Bun applies the actual policy.
    return (
        tags.get('landuse') == 'construction'
        or any(tags.get(key) in STAGES for key in ('building', 'leisure', 'amenity'))
        or any(tags.get(stage) for stage in STAGES)
        or any(tags.get(f'{stage}:{key}') not in (None, '', 'no')
               for stage in STAGES for key in ('building', 'landuse', 'leisure', 'amenity'))
    )


class ArealExtractionHandler(osmium.SimpleHandler):
    def __init__(self, write_feature):
        super().__init__()
        self.wkbfab = osmium.geom.WKBFactory()
        self.write_feature = write_feature
        self.feature_count = 0

    def area(self, a):
        tags = tags_to_dict(a.tags)
        if not might_be_areal_project(tags):
            return

        try:
            wkb = self.wkbfab.create_multipolygon(a)
            geom = shapely.wkb.loads(wkb, hex=True)
        except Exception:
            return

        # Pyosmium prefixes area ids: 1 for ways, 2 for relations; a.orig_id() gives the true OSM ID.
        from_way = a.from_way()
        feature_id = f"{'way' if from_way else 'relation'}/{a.orig_id()}"
        timestamp = a.timestamp.isoformat() if hasattr(a, 'timestamp') and a.timestamp else None
        self.emit_feature(tags, geom, feature_id, timestamp, a.version if from_way else None)

    def way(self, w):
        # Closed ways reach the area callback; this catches area-tagged ways left unclosed
        # (e.g. landuse=construction on an open ring) by closing them into a polygon.
        if w.is_closed():
            return
        tags = tags_to_dict(w.tags)
        if not might_be_areal_project(tags):
            return
        try:
            coords = [(n.location.lon, n.location.lat) for n in w.nodes if n.location.valid()]
        except Exception:
            return
        if len(coords) < 3:
            return
        geom = Polygon(coords)
        if not geom.is_valid:
            geom = geom.buffer(0)
        if geom.is_empty:
            return
        timestamp = w.timestamp.isoformat() if w.timestamp else None
        self.emit_feature(tags, geom, f'way/{w.id}', timestamp, w.version)

    def emit_feature(self, tags, geom, feature_id, timestamp, version=None):
        self.write_feature({
            'id': feature_id,
            'geometry': mapping(geom),
            'tags': tags,
            'area': geom.area * (111320**2) * math.cos(math.radians(geom.centroid.y)),
            'modified': timestamp,
            'version': version,
        })
        self.feature_count += 1
        if self.feature_count % 100000 == 0 and self.feature_count <= 2000000:
            LOGGER.info('Streamed areal candidates', extra={'fields': {
                'event': 'candidate_progress', 'candidates': self.feature_count,
            }})


def write_areal_features(output, extract):
    entry = Path(__file__).resolve().parents[2] / 'back/src/scripts/filterOsmAreal.ts'
    with subprocess.Popen(['bun', str(entry), str(output)], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, text=True, encoding='utf-8') as policy:
        def write(candidate):
            policy.stdin.write(json.dumps(candidate, ensure_ascii=False, separators=(',', ':')) + '\n')

        handler = ArealExtractionHandler(write)
        try:
            extract(handler)
        except BaseException:
            policy.terminate()
            raise
        policy.stdin.close()
        accepted = policy.stdout.read()
        if policy.wait():
            raise RuntimeError('Areal eligibility evaluation failed')
        return handler.feature_count, int(accepted.strip())


def main():
    args = _parse_args()
    output = Path(args.output)

    with timed_step(LOGGER, 'extract', input=str(args.source), output=str(output)):
        # Stage beside the destination so replacement is atomic. A failed read,
        # encoding or write leaves the previous complete output available.
        with tempfile.TemporaryDirectory(prefix=f'.{output.name}.', dir=output.parent) as staging:
            staged_output = Path(staging) / output.name
            candidates, features = write_areal_features(
                staged_output, lambda handler: handler.apply_file(args.source, locations=True),
            )
            staged_output.replace(output)

    LOGGER.info("Wrote GeoJSON", extra={'fields': {
        'event': 'features_written', 'output': str(output),
        'features_read': candidates, 'features': features,
    }})


if __name__ == '__main__':
    try:
        with timed_step(LOGGER, 'total', traceback=True):
            main()
    except Exception:
        raise SystemExit(1)
