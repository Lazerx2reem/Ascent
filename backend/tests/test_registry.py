"""The mountain registry: the data file loads, validates, and says what it should."""
import copy
import json
import math

import pytest

from app.expedition.registry import (
    _DATA_PATH,
    ATTRIBUTION,
    MOUNTAINS,
    RegistryError,
    bearing_deg,
    distance_km,
    get_mountain,
    parse_registry,
)

EXPECTED_STAGES = {
    "everest": 6,
    "k2": 6,
    "mont_blanc": 4,
    "matterhorn": 3,
    "denali": 5,
    "rainier": 2,
    "aconcagua": 4,
    "kilimanjaro": 6,
}


def test_registry_has_the_expected_mountains_and_stage_counts():
    assert {key: m.stages for key, m in MOUNTAINS.items()} == EXPECTED_STAGES


def test_every_route_runs_uphill_from_start_to_summit():
    for mountain in MOUNTAINS.values():
        points = mountain.route_points
        assert points[0].kind == "start"
        assert points[-1].kind == "summit"
        assert all(p.kind == "camp" for p in points[1:-1])
        elevations = [p.elevation_m for p in points]
        assert elevations == sorted(elevations), mountain.key
        assert mountain.summit.elevation_m == mountain.summit_elevation_m
        assert mountain.segment(0)[0] is mountain.start
        assert mountain.segment(mountain.stages - 1)[1] is mountain.summit


def test_every_mountain_resolves_attribution():
    for mountain in MOUNTAINS.values():
        assert mountain.attribution, mountain.key
        assert all(line and isinstance(line, str) for line in mountain.attribution)
    # The Matterhorn is the first mountain on the new terrain: Swiss lidar at the peak,
    # Copernicus GLO-30 around it, Sentinel-2 colour on top.
    assert get_mountain("matterhorn").sources == ("swissalti3d", "cop_dem", "sentinel2_2025")
    assert ATTRIBUTION["swissalti3d"] in get_mountain("matterhorn").attribution


def test_new_attribution_uses_the_licence_wording():
    assert "swisstopo" in ATTRIBUTION["swissalti3d"]
    # The DEM is resampled, so the licence's "adapted or modified" notice applies, plus its liability sentence.
    assert ATTRIBUTION["cop_dem"].startswith("produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014")
    assert "do not incur any liability" in ATTRIBUTION["cop_dem"]
    # One key per imagery year: the notice names the year of the scenes, and mountains differ.
    sentinel = {key: line for key, line in ATTRIBUTION.items() if key.startswith("sentinel2")}
    assert "sentinel2_2025" in sentinel
    for key, line in sentinel.items():
        assert line == f"Contains modified Copernicus Sentinel data {key.removeprefix('sentinel2_')}"
    # Licence Ouverte 2.0 asks for the producer's name and the date the data was last updated.
    assert "IGN" in ATTRIBUTION["ign_lidarhd"]
    assert "updated 30 September 2026" in ATTRIBUTION["ign_lidarhd"]


def test_no_unused_credit_lines():
    assert set(ATTRIBUTION) == {source for mountain in MOUNTAINS.values() for source in mountain.sources}


# Compass sector (from, to, clockwise) the camera must sit in, seen from the summit.
# These are what make each view the famous one: get the side wrong and it is a different mountain.
EXPECTED_VIEW_SECTOR = {
    "matterhorn": (30, 80),  # north-east: Zermatt, the east and north faces with the Hörnli between
    "everest": (255, 295),  # west: Kala Patthar, over the Khumbu with Nuptse in front
    "k2": (165, 195),  # south: Concordia, up the Godwin-Austen glacier
    "mont_blanc": (330, 10),  # north-north-west: Le Brévent across the Chamonix valley
    "denali": (350, 30),  # north: Wonder Lake, the Wickersham Wall side
    "rainier": (145, 185),  # south: Paradise
    "aconcagua": (140, 180),  # south-south-east: Horcones, the south face
    "kilimanjaro": (320, 360),  # north-north-west: Amboseli, Mawenzi on the left
}


def _in_sector(bearing: float, sector: tuple[float, float]) -> bool:
    start, end = sector
    return start <= bearing <= end if start <= end else bearing >= start or bearing <= end


def test_every_mountain_has_a_view_from_the_expected_side():
    assert set(EXPECTED_VIEW_SECTOR) == set(MOUNTAINS)
    for key, mountain in MOUNTAINS.items():
        vp, summit = mountain.view.viewpoint, mountain.summit
        bearing = bearing_deg(summit.lat, summit.lon, vp.lat, vp.lon)
        assert _in_sector(bearing, EXPECTED_VIEW_SECTOR[key]), (key, round(bearing, 1))


def test_every_view_is_in_range():
    for key, mountain in MOUNTAINS.items():
        view = mountain.view
        assert view.viewpoint.name, key
        assert 1.0 <= view.height_scale <= 1.25, key
        assert 0 < view.sun.elevation_deg <= 90 and 0 <= view.sun.azimuth_deg <= 360, key
        assert view.frame_width_km > 0 and view.frame_height_km > 0, key
        # Wide enough for the massif, small enough for the 512² peak grid to keep its detail.
        assert 8 <= view.peak_extent_km <= 26, key
        assert view.target_elevation_m < mountain.summit_elevation_m, key


def test_every_camera_looks_up_at_its_summit_from_a_sane_place():
    for key, mountain in MOUNTAINS.items():
        view = mountain.view
        rise_m = mountain.summit_elevation_m - view.camera_elevation_m
        # Below the summit, so it looks up as people do from the viewpoint ...
        assert rise_m > 0, key
        # ... but not from so low or close that the summit is a sliver, nor so far that it is a bump.
        angle = math.degrees(math.atan2(rise_m, view.distance_km * 1000))
        assert 3 <= angle <= 30, (key, round(angle, 1))
        # The summit and the frame's vertical centre both fit in a sensible field of view.
        half_frame_m = view.frame_height_km * 1000 / 2
        assert view.target_elevation_m + half_frame_m >= mountain.summit_elevation_m, key
        # Within reach of the real viewpoint. It may stand farther back (Paradise sits so close under
        # Rainier that only a camera beyond the Tatoosh sees the whole cone), but not somewhere unrelated.
        summit, vp = mountain.summit, view.viewpoint
        assert view.distance_km <= 3 * distance_km(summit.lat, summit.lon, vp.lat, vp.lon) + 5, key


def _cross_track_m(point, a, b) -> tuple[float, float]:
    """Distance of ``point`` from segment a-b and its position along it (0-1), in a local flat frame."""
    lat0 = math.radians((a.lat + b.lat) / 2)
    def xy(lat, lon):
        return (math.radians(lon) * math.cos(lat0) * 6371008.8, math.radians(lat) * 6371008.8)
    ax, ay = xy(a.lat, a.lon)
    bx, by = xy(b.lat, b.lon)
    px, py = xy(*point)
    dx, dy = bx - ax, by - ay
    t = ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)
    return abs((px - ax) * dy - (py - ay) * dx) / math.hypot(dx, dy), t


# Legs where the real route swings well away from the straight line between its ends, with the
# farthest a waypoint may sit from that line. Everything else gets max(250 m, 15% of the leg).
ROUTE_DETOURS_M = {
    ("everest", "Camp 1"): 600,  # weaves through the Khumbu Icefall
    ("everest", "South Col (Camp 4)"): 500,  # up the Lhotse Face, then left across the Yellow Band and Geneva Spur
    ("k2", "Camp 1"): 1150,  # up the Godwin-Austen glacier to the foot of the Abruzzi Spur, then onto it
    ("mont_blanc", "Tête Rousse Hut"): 900,  # the path climbs north-east past the Cabane des Rognes first
    ("denali", "Camp 1"): 1800,  # down Heartbreak Hill and up the Kahiltna's bends
    ("denali", "Camp 2 (11k)"): 1250,  # up the Kahiltna to Kahiltna Pass, then east up Ski Hill
    ("denali", "High Camp"): 800,  # the fixed lines up the headwall to the ridge, then along the West Buttress
    ("denali", "Summit"): 800,  # the Autobahn to Denali Pass, then up past Archdeacon's Tower
    ("rainier", "Summit"): 1000,  # Cathedral Gap, Ingraham Flats, the Cleaver, then round the crater rim
    ("aconcagua", "Berlín / Cólera"): 300,  # switchbacks north of the line
    ("aconcagua", "Summit"): 450,  # the Travesía across the north face, then the Canaleta
    ("kilimanjaro", "Shira Camp"): 1600,  # the Machame trail swings east over the Shira ridge
    ("kilimanjaro", "Barranco Camp"): 2400,  # up to Lava Tower and down again into the Barranco
}


def test_via_points_stay_near_the_leg_they_belong_to():
    for mountain in MOUNTAINS.values():
        assert not mountain.start.via
        for a, b in zip(mountain.route_points, mountain.route_points[1:]):
            length_m = distance_km(a.lat, a.lon, b.lat, b.lon) * 1000
            limit_m = ROUTE_DETOURS_M.get((mountain.key, b.name), max(250, 0.15 * length_m))
            previous_t = 0.0
            for point in b.via:
                off_m, t = _cross_track_m(point, a, b)
                assert 0 < t < 1, (mountain.key, b.name, point)
                # A route bends, but a waypoint far off the leg is a typo.
                assert off_m <= limit_m, (mountain.key, b.name, point, round(off_m))
                # In order along the leg, so the line never doubles back.
                assert t > previous_t, (mountain.key, b.name, point)
                previous_t = t


def test_detour_allowances_are_all_still_needed():
    # A stale entry would quietly loosen the check for a leg that no longer detours.
    for (key, name), limit_m in ROUTE_DETOURS_M.items():
        mountain = get_mountain(key)
        index = [p.name for p in mountain.route_points].index(name)
        a, b = mountain.route_points[index - 1], mountain.route_points[index]
        length_m = distance_km(a.lat, a.lon, b.lat, b.lon) * 1000
        worst_m = max(_cross_track_m(p, a, b)[0] for p in b.via)
        assert worst_m > max(250, 0.15 * length_m), (key, name, round(worst_m))
        assert worst_m <= limit_m, (key, name)


def test_the_matterhorn_follows_the_hornli_ridge():
    matterhorn = get_mountain("matterhorn")
    assert [len(p.via) for p in matterhorn.route_points] == [0, 5, 1, 1]


def test_every_route_draws_its_real_line():
    for key, mountain in MOUNTAINS.items():
        # At most ten waypoints per leg: enough to follow a glacier or ridge, few enough to stay legible.
        assert all(len(p.via) <= 10 for p in mountain.route_points), key
        # Most legs bend somewhere; a route with no waypoints at all is still a set of straight lines.
        assert sum(1 for p in mountain.route_points if p.via) >= mountain.stages // 2, key


def test_k2_camps_are_on_the_abruzzi_spur():
    # The spur runs south-east from the summit; the old estimates sat on the south face.
    k2 = get_mountain("k2")
    summit = k2.summit
    for point in k2.route_points[2:-1]:
        bearing = bearing_deg(summit.lat, summit.lon, point.lat, point.lon)
        assert 110 <= bearing <= 160, (point.name, round(bearing))


def _raw() -> dict:
    with _DATA_PATH.open(encoding="utf-8") as handle:
        return json.load(handle)


def test_the_data_file_parses_the_same_way_twice():
    mountains, attribution = parse_registry(_raw())
    assert mountains == MOUNTAINS and attribution == ATTRIBUTION


def _break(mutate) -> None:
    raw = copy.deepcopy(_raw())
    matterhorn = next(m for m in raw["mountains"] if m["key"] == "matterhorn")
    mutate(matterhorn)
    with pytest.raises(RegistryError):
        parse_registry(raw)


@pytest.mark.parametrize(
    "mutate",
    [
        lambda m: m.pop("view"),
        lambda m: m["view"].pop("sun"),
        lambda m: m["view"].update(height_scale=1.5),
        lambda m: m["view"].update(height_scale=0.9),
        lambda m: m["view"]["sun"].update(elevation_deg=0),
        lambda m: m["view"]["sun"].update(elevation_deg=91),
        lambda m: m["view"]["sun"].update(azimuth_deg=-5),
        lambda m: m["view"]["sun"].update(azimuth_deg=400),
        lambda m: m["view"].update(distance_km=0),
        lambda m: m["view"].update(distance_km=-3),
        lambda m: m["view"].update(frame_width_km=0),
        lambda m: m["view"].update(frame_height_km=-1),
        lambda m: m["view"].update(peak_extent_km=0),
        lambda m: m["view"].update(target_elevation_m=5000),
        lambda m: m["view"].update(camera_elevation_m=0),
        lambda m: m["view"].update(camera_elevation_m="high"),
        lambda m: m["view"].update(camera_elevation_m=True),
        lambda m: m["view"].update(zoom=2),
        lambda m: m["view"]["viewpoint"].update(lat=95),
        lambda m: m["view"]["viewpoint"].update(name=""),
        lambda m: m["view"]["viewpoint"].pop("lon"),
        # A viewpoint on the summit gives no bearing.
        lambda m: m["view"]["viewpoint"].update(lat=45.97639, lon=7.65861),
        lambda m: m["route_points"][0].update(via=[[45.99, 7.70]]),
        lambda m: m["route_points"][1].update(via=[[45.99]]),
        lambda m: m["route_points"][1].update(via=[[45.99, 200]]),
        lambda m: m["route_points"][1].update(via="45.99,7.70"),
        lambda m: m["route_points"][1].update(altitude=3000),
    ],
)
def test_a_malformed_view_or_via_fails_loudly(mutate):
    _break(mutate)


def test_unknown_mountain_is_none():
    assert get_mountain("olympus_mons") is None
