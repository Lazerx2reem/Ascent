"""The mountains an expedition can climb.

The data lives in ``mountains.json`` next to this module rather than in Python
so the frontend's terrain build script can read the same file — the backend
is the single source of truth for what a mountain's route looks like, and the
frontend only ever sees it through the API.

A route is an ordered list of points: where you set off, the camps, and the
summit. Stage ``i`` of an expedition is the leg from point ``i`` to point
``i + 1``, so the first training block gets you to the first camp and the last
one puts you on top. Elevations are the official figures and are what the UI
labels; the terrain under a marker is sampled separately, because several camp
coordinates are estimates (``verified: false``) rather than surveyed points.
"""
from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass, fields
from pathlib import Path

_DATA_PATH = Path(__file__).with_name("mountains.json")
_KEY_PATTERN = re.compile(r"^[a-z0-9_]+$")

POINT_KINDS = ("start", "camp", "summit")


@dataclass(frozen=True)
class RoutePoint:
    name: str
    kind: str  # start / camp / summit
    elevation_m: int
    lat: float
    lon: float
    verified: bool
    # Waypoints between the previous point and this one, so the drawn line can
    # follow a ridge. Drawing only: progress is measured between points.
    via: tuple[tuple[float, float], ...] = ()


@dataclass(frozen=True)
class Viewpoint:
    """A real place the mountain is famous from: it gives the bearing and the caption."""

    name: str
    lat: float
    lon: float


@dataclass(frozen=True)
class Sun:
    azimuth_deg: float  # compass bearing the light comes from
    elevation_deg: float


@dataclass(frozen=True)
class View:
    """The famous view. See tools/terrain/FORMAT.md, "Registry additions".

    The camera stands ``distance_km`` from the summit on the bearing towards
    ``viewpoint``, not at the viewpoint itself, so it can sit high enough to
    clear the ground in between and still frame the mountain.
    """

    viewpoint: Viewpoint
    distance_km: float
    camera_elevation_m: float
    target_elevation_m: float
    frame_width_km: float
    frame_height_km: float
    sun: Sun
    height_scale: float
    peak_extent_km: float


@dataclass(frozen=True)
class Mountain:
    key: str
    name: str
    range: str
    country: str
    summit_elevation_m: int
    route_name: str
    route_points: tuple[RoutePoint, ...]
    # Keys into the attribution map — which elevation datasets the tiles use.
    sources: tuple[str, ...]
    attribution: tuple[str, ...]
    view: View

    @property
    def stages(self) -> int:
        return len(self.route_points) - 1

    @property
    def start(self) -> RoutePoint:
        return self.route_points[0]

    @property
    def summit(self) -> RoutePoint:
        return self.route_points[-1]

    def segment(self, index: int) -> tuple[RoutePoint, RoutePoint]:
        """The two points stage ``index`` travels between."""
        if not 0 <= index < self.stages:
            raise IndexError(f"{self.key} has {self.stages} stages, not {index + 1}")
        return self.route_points[index], self.route_points[index + 1]


class RegistryError(ValueError):
    """mountains.json is malformed. Raised at import so a bad edit fails loudly."""


EARTH_RADIUS_KM = 6371.0088

# Beyond 1.25 the exaggeration starts to change what the mountain looks like.
HEIGHT_SCALE_RANGE = (1.0, 1.25)
# The detailed square must hold the massif that makes the mountain recognizable,
# and stay small enough for the 512² peak grid to keep its detail.
PEAK_EXTENT_RANGE_KM = (4.0, 30.0)
# The far tier is at most 100 km wide, so a camera beyond 50 km would stand off the terrain.
MAX_CAMERA_DISTANCE_KM = 50.0


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(a))


def bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Initial compass bearing from the first point to the second, 0-360."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return math.degrees(math.atan2(y, x)) % 360


def _valid_coordinate(lat: float, lon: float) -> bool:
    return -90 <= lat <= 90 and -180 <= lon <= 180


def _number(value: object) -> bool:
    # bool is an int in Python, and "true" is never a sensible elevation.
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _build(cls, raw: object, where: str):
    """Construct a dataclass from a JSON object, naming the problem if the keys are wrong."""
    if not isinstance(raw, dict):
        raise RegistryError(f"{where}: expected an object for {cls.__name__}")
    names = {f.name for f in fields(cls)}
    unknown = set(raw) - names
    if unknown:
        raise RegistryError(f"{where}: unknown {cls.__name__} field(s) {sorted(unknown)}")
    try:
        return cls(**raw)
    except TypeError as exc:
        raise RegistryError(f"{where}: {cls.__name__}: {exc}") from None


def _parse_via(raw: object, where: str) -> tuple[tuple[float, float], ...]:
    if not isinstance(raw, list):
        raise RegistryError(f"{where}: via must be a list of [lat, lon]")
    via = []
    for item in raw:
        if not (isinstance(item, list) and len(item) == 2 and all(_number(v) for v in item)):
            raise RegistryError(f"{where}: via entry {item!r} is not [lat, lon]")
        if not _valid_coordinate(*item):
            raise RegistryError(f"{where}: via entry {item!r} is an impossible coordinate")
        via.append((float(item[0]), float(item[1])))
    return tuple(via)


def _parse_point(raw: object, where: str) -> RoutePoint:
    if isinstance(raw, dict) and "via" in raw:
        raw = {**raw, "via": _parse_via(raw["via"], f"{where} {raw.get('name')!r}")}
    return _build(RoutePoint, raw, where)


def _parse_view(raw: object, where: str) -> View:
    if not isinstance(raw, dict):
        raise RegistryError(f"{where}: missing view")
    where = f"{where} view"
    return _build(
        View,
        {
            **raw,
            "viewpoint": _build(Viewpoint, raw.get("viewpoint"), where),
            "sun": _build(Sun, raw.get("sun"), where),
        },
        where,
    )


def _validate_view(mountain: Mountain, where: str) -> None:
    view, summit = mountain.view, mountain.summit
    where = f"{where} view"
    numbers = {
        "viewpoint.lat": view.viewpoint.lat,
        "viewpoint.lon": view.viewpoint.lon,
        "sun.azimuth_deg": view.sun.azimuth_deg,
        "sun.elevation_deg": view.sun.elevation_deg,
        **{f.name: getattr(view, f.name) for f in fields(View) if f.name not in ("viewpoint", "sun")},
    }
    for name, value in numbers.items():
        if not _number(value):
            raise RegistryError(f"{where}: {name} must be a number, not {value!r}")
    if not isinstance(view.viewpoint.name, str) or not view.viewpoint.name.strip():
        raise RegistryError(f"{where}: the viewpoint needs a name for the caption")
    if not _valid_coordinate(view.viewpoint.lat, view.viewpoint.lon):
        raise RegistryError(f"{where}: viewpoint has an impossible coordinate")
    # The viewpoint only supplies a bearing, and a bearing needs some distance.
    if distance_km(summit.lat, summit.lon, view.viewpoint.lat, view.viewpoint.lon) < 1:
        raise RegistryError(f"{where}: viewpoint is too close to the summit to give a bearing")
    if not 0 < view.distance_km <= MAX_CAMERA_DISTANCE_KM:
        raise RegistryError(f"{where}: distance_km must be in (0, {MAX_CAMERA_DISTANCE_KM}]")
    for name in ("frame_width_km", "frame_height_km"):
        if getattr(view, name) <= 0:
            raise RegistryError(f"{where}: {name} must be positive")
    if not PEAK_EXTENT_RANGE_KM[0] <= view.peak_extent_km <= PEAK_EXTENT_RANGE_KM[1]:
        raise RegistryError(f"{where}: peak_extent_km must be within {PEAK_EXTENT_RANGE_KM}")
    if not HEIGHT_SCALE_RANGE[0] <= view.height_scale <= HEIGHT_SCALE_RANGE[1]:
        raise RegistryError(f"{where}: height_scale must be within {HEIGHT_SCALE_RANGE}")
    # Looking at a point above the summit, or below sea level, frames nothing useful.
    if not 0 < view.target_elevation_m <= mountain.summit_elevation_m:
        raise RegistryError(f"{where}: target_elevation_m must be above 0 and at most the summit")
    if view.camera_elevation_m <= 0:
        raise RegistryError(f"{where}: camera_elevation_m must be above sea level")
    if not 0 <= view.sun.azimuth_deg <= 360:
        raise RegistryError(f"{where}: sun azimuth must be 0-360")
    # A sun at or below the horizon lights nothing.
    if not 0 < view.sun.elevation_deg <= 90:
        raise RegistryError(f"{where}: sun elevation must be above 0 and at most 90")


def _validate(mountain: Mountain, attribution: dict[str, str]) -> None:
    where = f"mountain {mountain.key!r}"
    if not _KEY_PATTERN.match(mountain.key):
        raise RegistryError(f"{where}: key must match {_KEY_PATTERN.pattern}")
    points = mountain.route_points
    if len(points) < 3:
        raise RegistryError(f"{where}: a route needs a start, a camp and a summit")
    if points[0].kind != "start" or points[-1].kind != "summit":
        raise RegistryError(f"{where}: routes run from a 'start' point to a 'summit'")
    for point in points[1:-1]:
        if point.kind != "camp":
            raise RegistryError(f"{where}: {point.name!r} between start and summit must be a camp")
    for point in points:
        if point.kind not in POINT_KINDS:
            raise RegistryError(f"{where}: unknown point kind {point.kind!r}")
        if not _valid_coordinate(point.lat, point.lon):
            raise RegistryError(f"{where}: {point.name!r} has an impossible coordinate")
    if points[0].via:
        raise RegistryError(f"{where}: the start has no previous point, so it cannot have via points")
    for lower, higher in zip(points, points[1:]):
        if higher.elevation_m < lower.elevation_m:
            raise RegistryError(
                f"{where}: {higher.name!r} ({higher.elevation_m} m) is below "
                f"{lower.name!r} ({lower.elevation_m} m)"
            )
    if points[-1].elevation_m != mountain.summit_elevation_m:
        raise RegistryError(f"{where}: summit point and summit_elevation_m disagree")
    unknown = [source for source in mountain.sources if source not in attribution]
    if unknown:
        raise RegistryError(f"{where}: no attribution for source(s) {unknown}")
    _validate_view(mountain, where)


def parse_registry(raw: dict) -> tuple[dict[str, Mountain], dict[str, str]]:
    """Build and validate mountains from the decoded JSON. Separate from the file so tests can feed it bad data."""
    attribution: dict[str, str] = raw["attribution"]
    mountains: dict[str, Mountain] = {}
    for entry in raw["mountains"]:
        where = f"mountain {entry.get('key')!r}"
        sources = tuple(entry["sources"])
        mountain = Mountain(
            key=entry["key"],
            name=entry["name"],
            range=entry["range"],
            country=entry["country"],
            summit_elevation_m=entry["summit_elevation_m"],
            route_name=entry["route_name"],
            route_points=tuple(_parse_point(point, where) for point in entry["route_points"]),
            sources=sources,
            attribution=tuple(attribution[source] for source in sources if source in attribution),
            view=_parse_view(entry.get("view"), where),
        )
        _validate(mountain, attribution)
        if mountain.key in mountains:
            raise RegistryError(f"duplicate mountain key {mountain.key!r}")
        mountains[mountain.key] = mountain
    return mountains, attribution


def _load() -> tuple[dict[str, Mountain], dict[str, str]]:
    with _DATA_PATH.open(encoding="utf-8") as handle:
        return parse_registry(json.load(handle))


MOUNTAINS, ATTRIBUTION = _load()


def get_mountain(key: str) -> Mountain | None:
    return MOUNTAINS.get(key)
