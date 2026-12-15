#!/usr/bin/env bash
# Prints the combined osmium tags-filter rules to stdout (used by
# filter_combined.sh step 1 and the update_daily.sh refilter).
#
# areal lines for construction/proposed/planned keys are demoted from wr/ to
# r/ because their way side is already covered by w/construction*,
# w/proposed*, w/planned* in linear_filters.txt; fewer way rules means less
# matching work per way during the planet pass.
#
# --without-route-relations drops the route/site/public_transport line. The
# daily updater filters those relations on a relations-only stream instead, so
# their member ways and nodes do not bloat the main PBF.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

ROUTE_RELATIONS=1
for arg in "$@"; do
    case "$arg" in
        --without-route-relations) ROUTE_RELATIONS=0 ;;
        *) echo "Unknown option: $arg" >&2; exit 1 ;;
    esac
done

cat "$SCRIPT_DIR/linear_filters.txt"
sed -E 's@^wr/(construction|proposed|planned)@r/\1@' "$SCRIPT_DIR/areal_filters.txt"
if [[ "$ROUTE_RELATIONS" -eq 1 ]]; then
    printf 'r/type=route,site,public_transport\n'
fi

