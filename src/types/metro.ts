export interface MetroLine {
  id: string;
  name: string;
  color: string;
  designSpeed: number;
  loop: boolean;
  badge: string | null;
  aliases: string[];
  stations: string[];
  segments: [string, string, number][]; // [from, to, distMeters]
}

export interface MetroStation {
  name: string;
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
  lineA: string;
  lineB: string;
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

export interface MetroMeta {
  city: string;
  width: number;
  height: number;
  officialImage: string;
  levels: number[];
  defaultSpeedFactor: number;
  defaultDwellMinutes: number;
  defaultTransferMinutes: number;
  stationCount: number;
  lineCount: number;
}

export interface MetroDataset {
  meta: MetroMeta;
  lines: MetroLine[];
  stations: MetroStation[];
  transfers: TransferRecord[];
  virtualTransfers: VirtualTransferRecord[];
}

export type ProjectionMode = 'schematic' | 'geographic';

export interface ModelParams {
  speedFactor: number; // e.g. 0.55 - 0.85
  dwellMinutes: number; // e.g. 0.3 - 1.0
  transferScale: number; // e.g. 0.7 - 1.6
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

export interface ShortestPathResult {
  origin: string;
  stationTimes: Map<string, number>;
  stationTransfers: Map<string, number>;
  /** Exact arrival time at each (station@@line) graph node */
  nodeTimes: Map<string, number>;
  /** Physical ride + dwell duration for each segment key `${line}||${from}||${to}` */
  segmentDurations: Map<string, number>;
  /** In-station transfer wait intervals along the shortest-path tree */
  transferPulses: TransferPulseEvent[];
}
