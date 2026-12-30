export type DisasterType = 'earthquake' | 'flood' | 'typhoon' | 'landslide' | 'snow';

export type PhaseNumber = 1 | 2 | 3;

export type AlertLevel = 1 | 2 | 3 | 4 | 5;

export type WeatherState =
  | 'sunny'
  | 'cloudy'
  | 'rain'
  | 'heavy_rain'
  | 'typhoon_storm'
  | 'snow'
  | 'blizzard'
  | 'aftermath';

export type ScreenMode = 'title' | 'briefing' | 'playing' | 'gameover';

export type StatusTabId = 'town' | 'residents' | 'stockpile' | 'alerts';

export type FacilityId =
  | 'command_center'
  | 'residential_north'
  | 'residential_river'
  | 'elementary_school'
  | 'junior_high'
  | 'shopping_street'
  | 'station'
  | 'park'
  | 'shelter'
  | 'warehouse'
  | 'fire_station'
  | 'hospital'
  | 'hill'
  | 'river';

export type RoadId = 'road_river_bridge' | 'road_station_ave' | 'road_school_st' | 'road_hill_path';

export type TargetSelection =
  | { kind: 'facility'; id: FacilityId }
  | { kind: 'road'; id: RoadId }
  | null;

export interface FacilityDef {
  id: FacilityId;
  name: string;
  shortName: string;
  spriteKey?: string;
  gx: number;
  gy: number;
  description: string;
  elevation: 'high' | 'mid' | 'low';
  isShelterCapable?: boolean;
  isHazardZoneFlood?: boolean;
  isHazardZoneQuake?: boolean;
  isHazardZoneWind?: boolean;
  isHazardZoneLandslide?: boolean;
  isHazardZoneSnow?: boolean;
}

export interface RoadDef {
  id: RoadId;
  name: string;
  gx: number;
  gy: number;
  description: string;
  nearRiver?: boolean;
  nearShops?: boolean;
  nearHill?: boolean;
  isHazardZoneSnow?: boolean;
}

export interface FacilityState {
  id: FacilityId;
  preparedFlags: Record<string, boolean>;
  shelterOpen: boolean;
  damaged: boolean;
  fireActive: boolean;
  fireExtinguished: boolean;
  powerOutage: boolean;
  slopeWarning: boolean;
  windDebris: boolean;
  heavySnowRoof: boolean;
  inspectedAfter: boolean;
  utilitiesRestored: boolean;
  suppliesDelivered: boolean;
  statusNote: string;
}

export interface RoadState {
  id: RoadId;
  flooded: boolean;
  cracked: boolean;
  debrisBlocked: boolean;
  icy: boolean;
  snowBlocked: boolean;
  blocked: boolean;
  repaired: boolean;
  checkedRoute: boolean;
}

export type ResidentStatus = 'home' | 'evacuating' | 'sheltered' | 'needs_help' | 'safe_after';

export interface ResidentGroup {
  id: string;
  name: string;
  category: 'family_child' | 'elderly' | 'wheelchair' | 'solo' | 'distant';
  icon: string;
  count: number;
  homeFacility: FacilityId;
  currentFacility: FacilityId;
  targetShelter: FacilityId;
  needsAssistance: boolean;
  assistanceDispatched: boolean;
  evacuationOrdered: boolean;
  status: ResidentStatus;
  healthChecked: boolean;
  note: string;
  /** Visual progress 0..1 when walking to shelter */
  moveProgress: number;
}

export interface Stockpile {
  water: number;
  food: number;
  firstAid: number;
  blankets: number;
  portableToilet: number;
  flashlight: number;
  generator: number;
  staff: number;
}

export type ChoiceQuality = 'best' | 'ok' | 'risky';

export type EvalAxisKey = 'prep' | 'evac' | 'safety' | 'recovery';

export interface EventChoiceDef {
  id: string;
  icon: string;
  label: string;
  sublabel: string;
  quality: ChoiceQuality;
  score: number;
  /** Explanation shown immediately after selecting */
  resultTitle: string;
  resultText: string;
  /** Optional bonus note when a Phase 1 prep flag is active */
  prepBonusFlag?: string;
  prepBonusText?: string;
  /** Optional reflection text */
  goodNote?: string;
  missNote?: string;
  tipNote?: string;
  /** Effect key applied to the town simulation */
  effectKey: string;
  /** Sets a Phase 1 preparation flag that impacts Phase 2/3 */
  setsPrepFlag?: string;
  /** Optional stockpile cost */
  cost?: Partial<Stockpile>;
}

export interface GameEventDef {
  id: string;
  phase: PhaseNumber;
  sender: string;
  title: string;
  description: string;
  /** Optional extra sentence shown if a Phase 1 prep flag was achieved (or missed) */
  prepCheckFlag?: string;
  prepReadyNote?: string;
  prepMissingNote?: string;
  urgent?: boolean;
  isSuddenEvent?: boolean;
  markerText: string;
  focusTarget: NonNullable<TargetSelection>;
  category: EvalAxisKey;
  /** Environmental changes triggered when this event begins */
  onStart?: {
    alertLevel?: AlertLevel;
    weather?: WeatherState;
    riverLevel?: number;
    quakeMagnitude?: string;
    effectKey?: string;
  };
  choices: EventChoiceDef[];
}

export interface EventFeedbackState {
  event: GameEventDef;
  choice: EventChoiceDef;
  resultTitle: string;
  resultText: string;
  prepBonusText?: string;
  isLastInPhase: boolean;
  isLastInMission: boolean;
}

export interface ChoiceRecord {
  eventId: string;
  phase: PhaseNumber;
  category: EvalAxisKey;
  choiceId: string;
  quality: ChoiceQuality;
  score: number;
  goodNote?: string;
  missNote?: string;
  tipNote?: string;
}

export interface ScenarioDef {
  id: string;
  disasterType: DisasterType;
  title: string;
  subtitle: string;
  icon: string;
  briefingText: string;
  phaseGoals: Record<PhaseNumber, string>;
  initialWeather: WeatherState;
  initialAlertLevel: AlertLevel;
  initialRiverLevel: number;
  initialStockpile: Stockpile;
  residents: Omit<
    ResidentGroup,
    'status' | 'evacuationOrdered' | 'assistanceDispatched' | 'healthChecked' | 'moveProgress'
  >[];
  events: GameEventDef[];
  /** Pool of randomized sudden emergency events surfaced during PHASE 2 */
  suddenEventPool?: GameEventDef[];
  learningNotes: string[];
}

export interface EvaluationAxis {
  key: EvalAxisKey;
  label: string;
  score: number;
}

export interface EvaluationResult {
  totalScore: number;
  rank: 'S' | 'A' | 'B' | 'C';
  axes: EvaluationAxis[];
  goodDecisions: string[];
  missedPoints: string[];
  nextTips: string[];
  learningNotes: string[];
}

export interface SaveProgress {
  schemaVersion: number;
  bestRanks: Record<string, 'S' | 'A' | 'B' | 'C'>;
  bestScores: Record<string, number>;
  completedMissions: string[];
}

export interface HazardRiskItem {
  targetKind: 'facility' | 'road';
  targetId: FacilityId | RoadId;
  risk: 'high' | 'medium';
  zoneName: string;
  mitigationPrepFlag?: string;
  mitigationHint: string;
}

export interface HazardMapProfile {
  title: string;
  highLabel: string;
  mediumLabel: string;
  highColorHex: number;
  highStrokeHex: number;
  mediumColorHex: number;
  mediumStrokeHex: number;
  safeFacilities: FacilityId[];
  items: HazardRiskItem[];
}

export interface GameHandle {
  state: {
    screen: ScreenMode;
    score: number;
    lives: number;
    player: {
      scenarioId: string | null;
      phase: PhaseNumber;
      alertLevel: AlertLevel;
      weather: WeatherState;
      isSuddenEvent: boolean;
      hazardOverlayOpen: boolean;
      shelteredCount: number;
      totalResidents: number;
      actionsDone: number;
      eventIndex: number;
      totalPhaseEvents: number;
    };
  };
  sim(seconds: number): void;
  pause(): void;
  resume(): void;
  selectScenario?(id: string): void;
  startMission?(id?: string): void;
  chooseOption?(choiceId: string): boolean;
  continueEvent?(): void;
  advancePhase?(): void;
  openStatusModal?(tab: StatusTabId | null): void;
  toggleHazardMap?(force?: boolean): void;
}

declare global {
  interface Window {
    game?: GameHandle;
  }
}
