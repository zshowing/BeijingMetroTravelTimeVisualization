import type {
  MetroDataset,
  MetroLine,
  MetroStation,
  ModelParams,
  ShortestPathResult,
} from '../types/metro';

interface GraphEdge {
  to: number;
  weight: number;
  distMeters: number;
  kind: 1 | 2 | 3; // 1 = ride, 2 = transfer, 3 = virtual transfer
}

export interface TransitGraph {
  nodes: { station: string; line: string }[];
  stationNodes: Map<string, number[]>;
  edges: GraphEdge[][];
  transferLookup: Map<string, { minutes: number; distance: number | null; stairs: number | null }>;
  lineMap: Map<string, MetroLine>;
  stationMap: Map<string, MetroStation>;
}

class MinHeap {
  private dists: number[] = [];
  private nodes: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(dist: number, node: number): void {
    const d = this.dists;
    const n = this.nodes;
    let i = n.length;
    d.push(dist);
    n.push(node);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (d[p] <= d[i]) break;
      const td = d[p]; d[p] = d[i]; d[i] = td;
      const tn = n[p]; n[p] = n[i]; n[i] = tn;
      i = p;
    }
  }

  pop(): [number, number] | null {
    const d = this.dists;
    const n = this.nodes;
    const len = n.length;
    if (len === 0) return null;
    const topD = d[0];
    const topN = n[0];
    const lastD = d.pop()!;
    const lastN = n.pop()!;
    if (len > 1) {
      d[0] = lastD;
      n[0] = lastN;
      let i = 0;
      const newLen = len - 1;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < newLen && d[l] < d[smallest]) smallest = l;
        if (r < newLen && d[r] < d[smallest]) smallest = r;
        if (smallest === i) break;
        const td = d[smallest]; d[smallest] = d[i]; d[i] = td;
        const tn = n[smallest]; n[smallest] = n[i]; n[i] = tn;
        i = smallest;
      }
    }
    return [topD, topN];
  }
}

function transferKey(station: string, lineA: string, lineB: string): string {
  const [a, b] = lineA < lineB ? [lineA, lineB] : [lineB, lineA];
  return `${station}||${a}||${b}`;
}

export function buildTransitGraph(dataset: MetroDataset, params: ModelParams): TransitGraph {
  const nodes: { station: string; line: string }[] = [];
  const nodeIndex = new Map<string, number>();
  const stationNodes = new Map<string, number[]>();
  const edges: GraphEdge[][] = [];
  const lineMap = new Map<string, MetroLine>();
  const stationMap = new Map<string, MetroStation>();
  const transferLookup = new Map<
    string,
    { minutes: number; distance: number | null; stairs: number | null }
  >();

  for (const s of dataset.stations) {
    stationMap.set(s.name, s);
  }

  for (const t of dataset.transfers) {
    transferLookup.set(transferKey(t.station, t.lineA, t.lineB), {
      minutes: t.minutes,
      distance: t.distance,
      stairs: t.stairs,
    });
  }

  const getNode = (station: string, line: string): number => {
    const key = `${station}@@${line}`;
    let idx = nodeIndex.get(key);
    if (idx === undefined) {
      idx = nodes.length;
      nodeIndex.set(key, idx);
      nodes.push({ station, line });
      edges.push([]);
      let list = stationNodes.get(station);
      if (!list) {
        list = [];
        stationNodes.set(station, list);
      }
      list.push(idx);
    }
    return idx;
  };

  const addEdge = (u: number, v: number, weight: number, distMeters: number, kind: 1 | 2 | 3) => {
    const adj = edges[u];
    for (let i = 0; i < adj.length; i++) {
      if (adj[i].to === v) {
        if (weight < adj[i].weight) {
          adj[i].weight = weight;
          adj[i].distMeters = distMeters;
          adj[i].kind = kind;
        }
        return;
      }
    }
    adj.push({ to: v, weight, distMeters, kind });
  };

  // 1. Add line ride segments
  for (const line of dataset.lines) {
    lineMap.set(line.name, line);
    const speedKmh = Math.max(12, line.designSpeed * params.speedFactor);
    const metersPerMin = (speedKmh * 1000) / 60;

    for (const [fromSt, toSt, distMeters] of line.segments) {
      const minutes = distMeters / metersPerMin + params.dwellMinutes;
      const u = getNode(fromSt, line.name);
      const v = getNode(toSt, line.name);
      addEdge(u, v, minutes, distMeters, 1);
      addEdge(v, u, minutes, distMeters, 1);
    }
  }

  // 2. Add in-station transfers
  for (const [station, nodeList] of stationNodes.entries()) {
    if (nodeList.length <= 1) continue;
    for (let i = 0; i < nodeList.length; i++) {
      for (let j = i + 1; j < nodeList.length; j++) {
        const u = nodeList[i];
        const v = nodeList[j];
        const lineA = nodes[u].line;
        const lineB = nodes[v].line;
        const rec = transferLookup.get(transferKey(station, lineA, lineB));
        const baseMinutes = rec ? rec.minutes : dataset.meta.defaultTransferMinutes;
        const weight = Math.max(0.5, baseMinutes * params.transferScale);
        addEdge(u, v, weight, 0, 2);
        addEdge(v, u, weight, 0, 2);
      }
    }
  }

  // 3. Add virtual out-of-station transfers
  for (const vt of dataset.virtualTransfers) {
    const uKey = `${vt.fromStation}@@${vt.fromLine}`;
    const vKey = `${vt.toStation}@@${vt.toLine}`;
    const u = nodeIndex.get(uKey);
    const v = nodeIndex.get(vKey);
    if (u === undefined || v === undefined) continue;
    const weight = Math.max(1, vt.minutes * params.transferScale);
    addEdge(u, v, weight, 0, 3);
    addEdge(v, u, weight, 0, 3);
  }

  return { nodes, stationNodes, edges, transferLookup, lineMap, stationMap };
}

export function runDijkstra(graph: TransitGraph, origin: string): ShortestPathResult {
  const n = graph.nodes.length;
  const dist = new Float64Array(n);
  const transfers = new Int16Array(n);
  const parentNode = new Int32Array(n);
  const parentKind = new Uint8Array(n);

  dist.fill(Infinity);
  transfers.fill(0);
  parentNode.fill(-1);
  parentKind.fill(0);

  const heap = new MinHeap();
  const starts = graph.stationNodes.get(origin) || [];
  for (const idx of starts) {
    dist[idx] = 0;
    heap.push(0, idx);
  }

  while (heap.size > 0) {
    const popped = heap.pop();
    if (!popped) break;
    const [d, u] = popped;
    if (d > dist[u] + 1e-9) continue;

    const adj = graph.edges[u];
    for (let i = 0; i < adj.length; i++) {
      const e = adj[i];
      const nd = d + e.weight;
      if (nd + 1e-9 < dist[e.to]) {
        dist[e.to] = nd;
        transfers[e.to] = transfers[u] + (e.kind === 1 ? 0 : 1);
        parentNode[e.to] = u;
        parentKind[e.to] = e.kind;
        heap.push(nd, e.to);
      }
    }
  }

  const stationTimes = new Map<string, number>();
  const stationTransfers = new Map<string, number>();
  const nodeTimes = new Map<string, number>();
  const segmentDurations = new Map<string, number>();
  const transferPulses: ShortestPathResult['transferPulses'] = [];

  for (let i = 0; i < n; i++) {
    const t = dist[i];
    if (!Number.isFinite(t)) continue;
    const node = graph.nodes[i];
    nodeTimes.set(`${node.station}@@${node.line}`, t);

    // Record in-station transfer wait intervals for subtle transfer ripple animation
    if (parentKind[i] === 2 && parentNode[i] >= 0) {
      const startT = dist[parentNode[i]];
      if (t - startT > 0.25) {
        transferPulses.push({
          station: node.station,
          startTime: startT,
          endTime: t,
          toLine: node.line,
        });
      }
    }

    // Record physical ride durations on each line segment
    const adj = graph.edges[i];
    for (let k = 0; k < adj.length; k++) {
      const e = adj[k];
      if (e.kind !== 1) continue;
      const toNode = graph.nodes[e.to];
      if (toNode.line === node.line) {
        segmentDurations.set(`${node.line}||${node.station}||${toNode.station}`, e.weight);
      }
    }
  }

  for (const [station, nodeList] of graph.stationNodes.entries()) {
    let bestT = Infinity;
    let bestIdx = -1;
    for (const idx of nodeList) {
      if (dist[idx] < bestT) {
        bestT = dist[idx];
        bestIdx = idx;
      }
    }
    if (bestIdx !== -1 && Number.isFinite(bestT)) {
      stationTimes.set(station, bestT);
      stationTransfers.set(station, transfers[bestIdx]);
    }
  }

  return {
    origin,
    stationTimes,
    stationTransfers,
    nodeTimes,
    segmentDurations,
    transferPulses,
  };
}
