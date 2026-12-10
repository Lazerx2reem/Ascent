from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from .training.plan import SELECTABLE_FOCUS

# ---------- Auth / users ----------


class UserCreate(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=72)
    display_name: str = Field(min_length=1, max_length=100)


class UserLogin(BaseModel):
    email: EmailStr
    password: str


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: EmailStr
    display_name: str
    climbing_style: str | None = None
    home_gym: str | None = None
    grade_range_boulder: str | None = None
    grade_range_route: str | None = None
    goals: str | None = None
    training_focus: list[str] | None = None
    created_at: datetime


class ProfileUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=100)
    climbing_style: str | None = None
    home_gym: str | None = None
    grade_range_boulder: str | None = None
    grade_range_route: str | None = None
    goals: str | None = None
    # Up to three plan-generator focus keys; see training/plan.py.
    training_focus: list[str] | None = Field(default=None, max_length=3)

    @field_validator("training_focus")
    @classmethod
    def _known_focus_keys(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        unknown = [key for key in value if key not in SELECTABLE_FOCUS]
        if unknown:
            raise ValueError(f"Unknown focus area(s): {', '.join(unknown)}")
        # De-duplicate but keep the athlete's order — it is their priority.
        return list(dict.fromkeys(value))


# ---------- Climbs ----------


class ClimbBase(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    grade: str = Field(min_length=1, max_length=10)
    grade_system: str = Field(default="v_scale", pattern="^(v_scale|yds)$")
    climb_type: str = Field(default="boulder", pattern="^(boulder|sport|trad)$")
    wall_angle: str | None = Field(default=None, pattern="^(slab|vertical|overhang|roof)$")
    location: str | None = Field(default=None, max_length=120)
    send_type: str = Field(
        default="project", pattern="^(flash|onsight|redpoint|repeat|project)$"
    )
    attempt_count: int = Field(default=1, ge=1)
    notes: str | None = None
    climbed_on: date


class ClimbCreate(ClimbBase):
    pass


class ClimbUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    grade: str | None = Field(default=None, min_length=1, max_length=10)
    grade_system: str | None = Field(default=None, pattern="^(v_scale|yds)$")
    climb_type: str | None = Field(default=None, pattern="^(boulder|sport|trad)$")
    wall_angle: str | None = Field(default=None, pattern="^(slab|vertical|overhang|roof)$")
    location: str | None = Field(default=None, max_length=120)
    send_type: str | None = Field(
        default=None, pattern="^(flash|onsight|redpoint|repeat|project)$"
    )
    attempt_count: int | None = Field(default=None, ge=1)
    notes: str | None = None
    climbed_on: date | None = None


class ClimbOut(ClimbBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    has_image: bool = False
    created_at: datetime


# ---------- Training sessions ----------


class WorkoutItem(BaseModel):
    exercise: str = Field(min_length=1, max_length=40)  # hangboard / campus / core / other
    detail: str = Field(default="", max_length=200)  # e.g. "20mm 7/3 repeaters"
    sets: int = Field(default=1, ge=1)


class SessionBase(BaseModel):
    session_date: date
    session_type: str = Field(pattern="^(gym|board|outdoor|hangboard|other)$")
    duration_minutes: int = Field(ge=1)
    rpe: int | None = Field(default=None, ge=1, le=10)
    notes: str | None = None
    workout_details: list[WorkoutItem] | None = None
    # Logged from a plan: which planned slot this session fulfils.
    plan_id: int | None = None
    plan_week: int | None = Field(default=None, ge=1)
    plan_day: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def _slot_fields_come_together(self) -> "SessionBase":
        slot = (self.plan_id, self.plan_week, self.plan_day)
        if any(v is None for v in slot) and any(v is not None for v in slot):
            raise ValueError("plan_id, plan_week and plan_day must be given together")
        return self


class SessionCreate(SessionBase):
    pass


class SessionOut(SessionBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime


# ---------- Stats ----------


class PyramidEntry(BaseModel):
    grade: str
    count: int


class ProgressPoint(BaseModel):
    month: str  # "2026-07"
    sends: int


class AngleEntry(BaseModel):
    wall_angle: str
    count: int


class StatsSummary(BaseModel):
    total_climbs: int
    total_sends: int
    total_sessions: int
    total_hours: float
    hardest_boulder: str | None
    hardest_route: str | None


# ---------- Videos & pose analysis ----------


class PoseMetricOut(BaseModel):
    key: str
    label: str
    value: float
    unit: str
    score: int
    summary: str


class PoseFeedbackOut(BaseModel):
    category: str
    severity: str  # good / warn / poor
    title: str
    message: str
    score: int


class PoseAnalysisSummary(BaseModel):
    """Lightweight analysis view for list rows."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    overall_score: int
    source: str


class PoseAnalysisOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    overall_score: int
    frame_count: int
    analyzed_fps: float
    source: str
    metrics: dict[str, PoseMetricOut]
    feedback: list[PoseFeedbackOut]
    created_at: datetime


class VideoOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    original_filename: str
    climb_id: int | None
    status: str  # uploaded / processing / analyzed / failed
    error_message: str | None
    size_bytes: int
    duration_seconds: float | None
    fps: float | None
    width: int | None
    height: int | None
    created_at: datetime
    analysis: PoseAnalysisSummary | None = None


class VideoDetailOut(VideoOut):
    # Overrides the summary with the full analysis payload.
    analysis: PoseAnalysisOut | None = None


# ---------- AI coach ----------


class CoachToolCall(BaseModel):
    name: str
    input: dict = Field(default_factory=dict)


class CoachMessageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    role: str  # user / assistant
    content: str
    tool_calls: list[CoachToolCall] | None = None
    created_at: datetime


class ConversationOut(BaseModel):
    """List row — no transcript."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    created_at: datetime
    updated_at: datetime


class ConversationDetailOut(ConversationOut):
    messages: list[CoachMessageOut] = Field(default_factory=list)


class ConversationCreate(BaseModel):
    title: str | None = Field(default=None, max_length=120)


class CoachMessageCreate(BaseModel):
    content: str = Field(min_length=1, max_length=4000)


# ---------- Weakness detection & training plans ----------


class WeaknessOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    key: str
    label: str
    focus: str
    score: int  # 0-100, lower = weaker
    severity: str  # high / moderate / low
    summary: str
    evidence: list[str]
    advice: str


class WeaknessReportOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    weaknesses: list[WeaknessOut]
    data_gaps: list[str]


class PlanBlockOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    exercise: str
    detail: str
    sets: int


class LoggedSlotOut(BaseModel):
    """The logbook session that fulfilled a planned slot."""

    session_id: int
    session_date: date


class PlannedSessionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    week: int
    day: int
    title: str
    session_type: str
    focus: str
    blocks: list[PlanBlockOut]
    notes: str
    logged: LoggedSlotOut | None = None


class NextSlotOut(BaseModel):
    week: int
    day: int
    title: str


class PlanProgressOut(BaseModel):
    logged: int
    total: int
    fraction: float
    # The first unlogged slot in week/day order — what to do next.
    next_slot: NextSlotOut | None = None


class PlanStageOut(BaseModel):
    """Which expedition stage a plan belongs to, when it does."""

    mountain_key: str
    mountain_name: str
    index: int
    # False once the expedition is summited or abandoned.
    active: bool


class TrainingPlanOut(BaseModel):
    """List row — no session detail."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    weeks: int
    days_per_week: int
    summary: str
    focus_areas: list[str]
    created_at: datetime
    expedition_stage: PlanStageOut | None = None


class TrainingPlanDetailOut(TrainingPlanOut):
    cautions: list[str]
    sessions: list[PlannedSessionOut]
    weaknesses: list[WeaknessOut]
    # Optional so a bare ORM plan still validates; the service fills it in.
    progress: PlanProgressOut | None = None


class FocusAreaOut(BaseModel):
    key: str
    label: str
    session_type: str
    notes: str


class TrainingPlanCreate(BaseModel):
    weeks: int = Field(default=4, ge=1, le=12)
    days_per_week: int = Field(default=3, ge=1, le=6)
    title: str | None = Field(default=None, max_length=120)


# ---------- Expeditions ----------


class RoutePointOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    name: str
    kind: str  # start / camp / summit
    elevation_m: int
    lat: float
    lon: float
    # False where the coordinate is an estimate rather than a surveyed point.
    verified: bool
    # [lat, lon] waypoints between the previous point and this one: drawing only.
    via: list[tuple[float, float]] = []


class ViewpointOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    name: str
    lat: float
    lon: float


class SunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    azimuth_deg: float  # compass bearing the light comes from
    elevation_deg: float


class ViewOut(BaseModel):
    """The famous view; field meanings are in tools/terrain/FORMAT.md."""

    model_config = ConfigDict(from_attributes=True)

    viewpoint: ViewpointOut
    distance_km: float
    camera_elevation_m: float
    target_elevation_m: float
    frame_width_km: float
    frame_height_km: float
    sun: SunOut
    height_scale: float
    peak_extent_km: float


class MountainOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    key: str
    name: str
    range: str
    country: str
    summit_elevation_m: int
    route_name: str
    stages: int
    route_points: list[RoutePointOut]
    sources: list[str]
    attribution: list[str]
    view: ViewOut


class StagePlanOut(TrainingPlanOut):
    """A stage's block with its logged state — what the expedition page renders."""

    cautions: list[str]
    sessions: list[PlannedSessionOut]
    progress: PlanProgressOut


class ExpeditionStageOut(BaseModel):
    index: int
    from_point: RoutePointOut
    to_point: RoutePointOut
    status: str  # complete / active / locked
    plan: StagePlanOut | None
    started_at: datetime | None
    completed_at: datetime | None
    # The logbook date the camp was reached: the last session of the block.
    reached_on: date | None


class PositionOut(BaseModel):
    """Where the climber marker sits: a fraction along one route segment."""

    segment_index: int
    fraction: float
    elevation_m: int


class ExpeditionProgressOut(BaseModel):
    stages_complete: int
    stages_total: int
    overall: float


class ExpeditionOut(BaseModel):
    id: int
    mountain: MountainOut
    status: str  # active / summited / abandoned
    started_at: datetime
    completed_at: datetime | None
    current_stage_index: int | None
    position: PositionOut
    progress: ExpeditionProgressOut
    stages: list[ExpeditionStageOut]


class ExpeditionSummaryOut(BaseModel):
    """History row."""

    id: int
    mountain_key: str
    mountain_name: str
    status: str
    started_at: datetime
    completed_at: datetime | None
    stages_complete: int
    stages_total: int


class StageStart(BaseModel):
    """Shape of one expedition block: 3-5 weeks, 2-5 sessions a week."""

    weeks: int = Field(default=4, ge=3, le=5)
    days_per_week: int = Field(default=3, ge=2, le=5)


class ExpeditionCreate(StageStart):
    mountain_key: str = Field(min_length=1, max_length=40)
