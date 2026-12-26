export type MetroSegment =
  | [string, string, number]
  | [string, string, number, 1]; // 4th element = 1 marks a directed one-way segment (from -> to)

export interface MetroLine {
  id: string;
  name: string;
  color: string;
  designSpeed: number;
  headwayMinutes: number;
  peakHeadwayMinutes: number;
  loop: boolean;
  badge: string | null;
  aliases: string[];
  stations: string[];
  segments: MetroSegment[];
}

export interface MetroStation {
  name: string;
  pinyin: string;
  initials: string;
  lines: string[];
  isTransfer: boolean;
  aliases: string[];
  badge: string | null;
  sx: number; // Schematic (Official Map) x in 1600x1200 space
  sy: number; // Schematic (Official Map) y in 1600x1200 space
  sr: number; // Exact official station circle radius in 1600x1200 space
  rx: number; // Real-distance x in 1600x1200 space
  ry: number; // Real-distance y in 1600x1200 space
}

export interface TransferRecord {
  station: string;
  fromLine: string;
  toLine: string;
  minutes: number;
  distance: number | null;
  stairs: number | null;
}

export interface VirtualTransferRecord {
  fromStation: string;
  toStation: string;
  fromLine: string;
  toLine: string;
  minutes: number;
}

export interface FareRuleBracket {
  fare: number;
  start: number;
  end: number | null;
}

export interface FareRuleGroup {
  name: string;
  lines: string[] | null; // null = default main metro network (大路网)
  basis: 'distance' | 'single';
  rules: FareRuleBracket[];
}

export interface FareRulesConfig {
  currency: string;
  groups: FareRuleGroup[];
}

export interface MetroMeta {
  city: string;
  width: number;
  height: number;
  realMetersPerPx: number;
  levels: number[];
  defaultSpeedFactor: number;
  defaultDwellMinutes: number;
  defaultTransferMinutes: number;
  defaultWaitFactor: number;
  stationCount: number;
  lineCount: number;
}

export interface MetroDataset {
  meta: MetroMeta;
  lines: MetroLine[];
  stations: MetroStation[];
  transfers: TransferRecord[];
  virtualTransfers: VirtualTransferRecord[];
  fareRules: FareRulesConfig;
}

export type ProjectionMode = 'schematic' | 'geographic';
export type DualCombineMode = 'max' | 'avg';

export interface ModelParams {
  speedFactor: number; // e.g. 0.45 - 0.85
  dwellMinutes: number; // e.g. 0.2 - 1.0
  transferScale: number; // e.g. 0.6 - 1.8
  waitFactor: number; // 0 - 1.0 multiplier on line headway (0.5 = avg half-headway wait)
  usePeakHeadway?: boolean;
}

export interface DisplayOptions {
  showContours: boolean;
  showHeatmap: boolean;
  showLabels: boolean;
  showTimes: boolean;
}

export interface TransferPulseEvent {
  station: string;
  startTime: number;
  endTime: number;
  toLine: string;
}

export interface VirtualWalkPulseEvent {
  fromStation: string;
  toStation: string;
  startTime: number;
  endTime: number;
}

export interface RouteLeg {
  kind: 'ride' | 'transfer' | 'virtual-transfer';
  line: string;
  toLine?: string;
  stations: string[]; // For ride: ordered stations; for transfer: [station]; for virtual: [from, to]
  minutes: number;
  walkMinutes?: number;
  waitMinutes?: number;
  distMeters: number;
  stairs?: number | null;
}

export interface FareBreakdownItem {
  groupName: string;
  distMeters: number;
  fare: number;
}

export interface FareEstimate {
  totalFare: number;
  currency: string;
  breakdown: FareBreakdownItem[];
}

export interface PlannedRoute {
  origin: string;
  destination: string;
  totalMinutes: number;
  totalDistMeters: number;
  transferCount: number;
  legs: RouteLeg[];
  fare: FareEstimate;
}

export interface ShortestPathResult {
  origin: string;
  stationTimes: Map<string, number>;
  stationTransfers: Map<string, number>;
  stationBestNode: Map<string, number>;
  /** Exact arrival time at each (station@@line) graph node */
  nodeTimes: Map<string, number>;
  /** Predecessor node index for route reconstruction (-1 for origin nodes) */
  parentNode: Int32Array;
  /** Edge kind used to reach each node: 0 = origin, 1 = ride, 2 = transfer, 3 = virtual transfer */
  parentKind: Uint8Array;
  /** Physical ride + dwell duration for each directed segment key `${line}||${from}||${to}` */
  segmentDurations: Map<string, number>;
  /** In-station transfer wait intervals along the shortest-path tree */
  transferPulses: TransferPulseEvent[];
  /** Out-of-station virtual transfer walk intervals along the shortest-path tree */
  virtualTransferPulses: VirtualWalkPulseEvent[];
}
