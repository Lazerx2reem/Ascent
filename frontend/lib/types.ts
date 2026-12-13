export interface UserProfile {
  id: number;
  email: string;
  display_name: string;
  climbing_style: string | null;
  home_gym: string | null;
  grade_range_boulder: string | null;
  grade_range_route: string | null;
  goals: string | null;
  /** Plan-generator focus keys the athlete asked to work on (≤3). */
  training_focus: string[] | null;
  created_at: string;
}

export type ProfileUpdate = Partial<Omit<UserProfile, "id" | "email" | "created_at">>;

export type GradeSystem = "v_scale" | "yds";
export type ClimbType = "boulder" | "sport" | "trad";
export type WallAngle = "slab" | "vertical" | "overhang" | "roof";
export type SendType = "flash" | "onsight" | "redpoint" | "repeat" | "project";
export type SessionType = "gym" | "board" | "outdoor" | "hangboard" | "other";

export interface Climb {
  id: number;
  name: string;
  grade: string;
  grade_system: GradeSystem;
  climb_type: ClimbType;
  wall_angle: WallAngle | null;
  location: string | null;
  send_type: SendType;
  attempt_count: number;
  notes: string | null;
  climbed_on: string;
  /** Whether a photo is attached — the bytes are fetched separately. */
  has_image: boolean;
  created_at: string;
}

export type ClimbCreate = Omit<Climb, "id" | "created_at" | "has_image">;

export interface WorkoutItem {
  exercise: string;
  detail: string;
  sets: number;
}

export interface TrainingSession {
  id: number;
  session_date: string;
  session_type: SessionType;
  duration_minutes: number;
  rpe: number | null;
  notes: string | null;
  workout_details: WorkoutItem[] | null;
  /** Set when the session was logged from a plan: the slot it fulfils. */
  plan_id: number | null;
  plan_week: number | null;
  plan_day: number | null;
  created_at: string;
}

export interface SessionCreate {
  session_date: string;
  session_type: SessionType;
  duration_minutes: number;
  rpe: number | null;
  notes: string | null;
  workout_details: WorkoutItem[] | null;
  /** All three or none — the API rejects a partial slot. */
  plan_id?: number | null;
  plan_week?: number | null;
  plan_day?: number | null;
}

export interface PyramidEntry {
  grade: string;
  count: number;
}

export interface ProgressPoint {
  month: string;
  sends: number;
}

export interface AngleEntry {
  wall_angle: WallAngle;
  count: number;
}

export interface StatsSummary {
  total_climbs: number;
  total_sends: number;
  total_sessions: number;
  total_hours: number;
  hardest_boulder: string | null;
  hardest_route: string | null;
}

// ---------- Videos & pose analysis ----------

export type VideoStatus = "uploaded" | "processing" | "analyzed" | "failed";
export type FeedbackSeverity = "good" | "warn" | "poor";

export interface PoseMetric {
  key: string;
  label: string;
  value: number;
  unit: string;
  score: number;
  summary: string;
}

export interface PoseFeedback {
  category: string;
  severity: FeedbackSeverity;
  title: string;
  message: string;
  score: number;
}

export interface PoseAnalysisSummary {
  id: number;
  overall_score: number;
  source: string;
}

export interface PoseAnalysis {
  id: number;
  overall_score: number;
  frame_count: number;
  analyzed_fps: number;
  source: string;
  metrics: Record<string, PoseMetric>;
  feedback: PoseFeedback[];
  created_at: string;
}

interface VideoBase {
  id: number;
  original_filename: string;
  climb_id: number | null;
  status: VideoStatus;
  error_message: string | null;
  size_bytes: number;
  duration_seconds: number | null;
  fps: number | null;
  width: number | null;
  height: number | null;
  created_at: string;
}

export interface VideoSummary extends VideoBase {
  analysis: PoseAnalysisSummary | null;
}

export interface VideoDetail extends VideoBase {
  analysis: PoseAnalysis | null;
}

// ---------- AI coach ----------

export interface CoachToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface CoachMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  tool_calls: CoachToolCall[] | null;
  created_at: string;
}

export interface Conversation {
  id: number;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface ConversationDetail extends Conversation {
  messages: CoachMessage[];
}

export interface CoachStatus {
  available: boolean;
  model: string;
}

/** One frame of the coach reply stream. */
export type CoachStreamEvent =
  | { type: "delta"; text: string }
  | { type: "tool"; name: string }
  | { type: "done"; message_id: number }
  | { type: "error"; message: string };

// ---------- Weaknesses & training plans ----------

/** Priority of addressing a weakness — not a quality band. */
export type WeaknessSeverity = "high" | "moderate" | "low";

export interface Weakness {
  key: string;
  label: string;
  focus: string;
  /** 0-100, lower means weaker. */
  score: number;
  severity: WeaknessSeverity;
  summary: string;
  evidence: string[];
  advice: string;
}

export interface WeaknessReport {
  weaknesses: Weakness[];
  /** Things the athlete isn't logging that would unlock more detectors. */
  data_gaps: string[];
}

export interface PlanBlock {
  exercise: string;
  detail: string;
  sets: number;
}

/** The logbook session that fulfilled a planned slot. */
export interface LoggedSlot {
  session_id: number;
  session_date: string;
}

export interface PlannedSession {
  week: number;
  day: number;
  title: string;
  session_type: SessionType;
  focus: string;
  blocks: PlanBlock[];
  notes: string;
  logged?: LoggedSlot | null;
}

export interface NextSlot {
  week: number;
  day: number;
  title: string;
}

export interface PlanProgress {
  logged: number;
  total: number;
  fraction: number;
  /** First unlogged slot in week/day order — what to do next. */
  next_slot: NextSlot | null;
}

/** Which expedition stage a plan belongs to, when it does. */
export interface PlanStage {
  mountain_key: string;
  mountain_name: string;
  index: number;
  /** False once that expedition is summited or abandoned. */
  active: boolean;
}

export interface TrainingPlanSummary {
  id: number;
  title: string;
  weeks: number;
  days_per_week: number;
  summary: string;
  focus_areas: string[];
  created_at: string;
  expedition_stage: PlanStage | null;
}

export interface TrainingPlanDetail extends TrainingPlanSummary {
  cautions: string[];
  sessions: PlannedSession[];
  weaknesses: Weakness[];
  progress: PlanProgress | null;
}

export interface FocusArea {
  key: string;
  label: string;
  session_type: SessionType;
  notes: string;
}

export interface PlanRequest {
  weeks?: number;
  days_per_week?: number;
  title?: string;
}

// ---------- Expeditions ----------

export type PointKind = "start" | "camp" | "summit";

export interface RoutePoint {
  name: string;
  kind: PointKind;
  elevation_m: number;
  lat: number;
  lon: number;
  /** False where the coordinate is an estimate rather than a surveyed point. */
  verified: boolean;
  /** [lat, lon] waypoints between the previous point and this one. Drawing only: progress ignores them. */
  via: [number, number][];
}

/** The famous view. Field meanings are in tools/terrain/FORMAT.md. */
export interface MountainView {
  /** A real place the mountain is famous from: gives the camera's bearing and the caption. */
  viewpoint: { name: string; lat: number; lon: number };
  /** Horizontal distance of the camera from the summit, on the viewpoint's bearing. */
  distance_km: number;
  camera_elevation_m: number;
  target_elevation_m: number;
  frame_width_km: number;
  frame_height_km: number;
  /** azimuth_deg is the compass bearing the light comes from. */
  sun: { azimuth_deg: number; elevation_deg: number };
  height_scale: number;
  peak_extent_km: number;
}

export interface Mountain {
  key: string;
  name: string;
  range: string;
  country: string;
  summit_elevation_m: number;
  route_name: string;
  /** Route points minus one: stage i runs from point i to point i + 1. */
  stages: number;
  route_points: RoutePoint[];
  sources: string[];
  attribution: string[];
  view: MountainView;
}

export type StageStatus = "complete" | "active" | "locked";
export type ExpeditionStatus = "active" | "summited" | "abandoned";

export interface StagePlan extends TrainingPlanSummary {
  cautions: string[];
  sessions: PlannedSession[];
  progress: PlanProgress;
}

export interface ExpeditionStage {
  index: number;
  from_point: RoutePoint;
  to_point: RoutePoint;
  status: StageStatus;
  plan: StagePlan | null;
  started_at: string | null;
  completed_at: string | null;
  /** Logbook date the camp was reached: the last session of the block. */
  reached_on: string | null;
}

/** Where the climber marker sits: a fraction along one route segment. */
export interface ExpeditionPosition {
  segment_index: number;
  fraction: number;
  elevation_m: number;
}

export interface ExpeditionProgress {
  stages_complete: number;
  stages_total: number;
  overall: number;
}

export interface Expedition {
  id: number;
  mountain: Mountain;
  status: ExpeditionStatus;
  started_at: string;
  completed_at: string | null;
  current_stage_index: number | null;
  position: ExpeditionPosition;
  progress: ExpeditionProgress;
  stages: ExpeditionStage[];
}

export interface ExpeditionSummary {
  id: number;
  mountain_key: string;
  mountain_name: string;
  status: ExpeditionStatus;
  started_at: string;
  completed_at: string | null;
  stages_complete: number;
  stages_total: number;
}

/** Shape of one expedition block: 3-5 weeks, 2-5 sessions a week. */
export interface StageStart {
  weeks: number;
  days_per_week: number;
}

export interface ExpeditionCreate extends StageStart {
  mountain_key: string;
}
