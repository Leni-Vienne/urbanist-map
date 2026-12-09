import unittest

from osm_policy import (
    aggregate_project_status,
    get_linear_project_status,
    get_transport_type,
    is_linear_project_relation,
    is_transport_way,
)


class LinearPolicyTest(unittest.TestCase):
    def test_lifecycle_tagging_schemes_describe_the_same_transport(self):
        for stage, status in [('construction', 'under_construction'),
                              ('planned', 'planned'), ('proposed', 'proposed')]:
            for tags in (
                {'railway': stage, stage: 'subway'},
                {f'{stage}:railway': 'subway'},
                {'highway': stage, stage: 'cycleway'},
            ):
                with self.subTest(tags=tags):
                    self.assertTrue(is_transport_way(tags))
                    self.assertEqual('bike' if 'highway' in tags else 'subway',
                                     get_transport_type(tags))
                    self.assertEqual(status, get_linear_project_status(tags))

    def test_future_cycle_lane_takes_priority_over_existing_road(self):
        tags = {'highway': 'tertiary', 'cycleway:right': 'planned'}
        self.assertTrue(is_transport_way(tags))
        self.assertEqual('bike', get_transport_type(tags))
        self.assertEqual('planned', get_linear_project_status(tags))

    def test_station_construction_site_belongs_to_areal_extraction(self):
        tags = {'landuse': 'construction', 'construction:railway': 'subway'}
        self.assertFalse(is_transport_way(tags))

    def test_urban_rail_fitout_qualifies_but_mainline_electrification_does_not(self):
        tags = {'railway': 'subway', 'construction:electrified': 'contact_line'}
        self.assertTrue(is_transport_way(tags))
        self.assertEqual('under_construction', get_linear_project_status(tags))
        self.assertFalse(is_transport_way({**tags, 'railway': 'rail'}))


class RelationPolicyTest(unittest.TestCase):
    def test_tracks_need_three_quarters_candidate_members_other_routes_need_half(self):
        self.assertFalse(is_linear_project_relation({'type': 'route', 'route': 'tracks'}, 2, 4))
        self.assertTrue(is_linear_project_relation({'type': 'route', 'route': 'tracks'}, 3, 4))
        self.assertFalse(is_linear_project_relation({'type': 'route', 'route': 'tram'}, 1, 4))
        self.assertTrue(is_linear_project_relation({'type': 'route', 'route': 'tram'}, 2, 4))
        self.assertFalse(is_linear_project_relation({'type': 'route', 'route': 'tram'}, 0, 0))

    def test_bus_route_needs_explicit_lifecycle_even_when_all_members_qualify(self):
        tags = {'type': 'route', 'route': 'bus'}
        self.assertFalse(is_linear_project_relation(tags, 4, 4))
        self.assertTrue(is_linear_project_relation({**tags, 'state': 'planned'}, 1, 4))

    def test_past_infrastructure_and_multipolygons_override_lifecycle(self):
        tags = {'type': 'route', 'state': 'proposed'}
        for extra in ({'railway': 'abandoned'}, {'historic': 'yes'}, {'type': 'multipolygon'}):
            with self.subTest(extra=extra):
                self.assertFalse(is_linear_project_relation({**tags, **extra}, 4, 4))


class LifecyclePolicyTest(unittest.TestCase):
    def test_linear_lifecycle_precedence(self):
        tags = {'planned': 'yes', 'proposed': 'yes'}
        self.assertEqual('planned', get_linear_project_status(tags))
        self.assertEqual('under_construction',
                         get_linear_project_status({**tags, 'construction': 'yes'}))

    def test_group_status_uses_majority_and_less_certain_status_for_ties(self):
        self.assertEqual('planned', aggregate_project_status(['planned', 'under_construction']))
        self.assertEqual('proposed', aggregate_project_status(['planned', 'proposed']))
        self.assertEqual('under_construction',
                         aggregate_project_status(['under_construction', 'planned', 'under_construction']))


if __name__ == '__main__':
    unittest.main()
