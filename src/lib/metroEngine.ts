import type {
  MetroDataset,
  MetroLine,
  MetroStation,
  ModelParams,
  PlannedRoute,
  RouteLeg,
  ShortestPathResult,
} from '../types/metro';
import { calculateRouteFare } from './fareEngine';

export interface GraphEdge {
  to: number;
  weight: number;
  walkMinutes: number;
  waitMinutes: number;
  distMeters: number;
  kind: 1 | 2 | 3; // 1 = ride, 2 = transfer, 3 = virtual transfer
}

export interface TransitGraph {
  dataset: MetroDataset;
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

function directedTransferKey(station: string, fromLine: string, toLine: string): string {
  return `${station}||${fromLine}->${toLine}`;
}

function getLineWaitMinutes(line: MetroLine | undefined, params: ModelParams): number {
  if (!line || params.waitFactor <= 0) return 0;
  const headway = params.usePeakHeadway
    ? (line.peakHeadwayMinutes ?? line.headwayMinutes ?? 4)
    : (line.headwayMinutes ?? 5);
  return headway * params.waitFactor;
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
    transferLookup.set(directedTransferKey(t.station, t.fromLine, t.toLine), {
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

  const addEdge = (
    u: number,
    v: number,
    weight: number,
    distMeters: number,
    kind: 1 | 2 | 3,
    walkMinutes = 0,
    waitMinutes = 0
  ) => {
    const adj = edges[u];
    for (let i = 0; i < adj.length; i++) {
      if (adj[i].to === v) {
        if (weight < adj[i].weight) {
          adj[i].weight = weight;
          adj[i].distMeters = distMeters;
          adj[i].kind = kind;
          adj[i].walkMinutes = walkMinutes;
          adj[i].waitMinutes = waitMinutes;
        }
        return;
      }
    }
    adj.push({ to: v, weight, walkMinutes, waitMinutes, distMeters, kind });
  };

  // 1. Add line ride segments (respecting directed one-way segments such as Capital Airport Express loop)
  for (const line of dataset.lines) {
    lineMap.set(line.name, line);
    const speedKmh = Math.max(12, line.designSpeed * params.speedFactor);
    const metersPerMin = (speedKmh * 1000) / 60;

    for (const seg of line.segments) {
      const fromSt = seg[0];
      const toSt = seg[1];
      const distMeters = seg[2];
      const isDirected = seg[3] === 1;
      const minutes = distMeters / metersPerMin + params.dwellMinutes;
      const u = getNode(fromSt, line.name);
      const v = getNode(toSt, line.name);
      addEdge(u, v, minutes, distMeters, 1);
      if (!isDirected) {
        addEdge(v, u, minutes, distMeters, 1);
      }
    }
  }

  // 2. Add directed in-station transfers (walk time * transferScale + expected platform wait time)
  for (const [station, nodeList] of stationNodes.entries()) {
    if (nodeList.length <= 1) continue;
    for (let i = 0; i < nodeList.length; i++) {
      for (let j = 0; j < nodeList.length; j++) {
        if (i === j) continue;
        const u = nodeList[i];
        const v = nodeList[j];
        const fromLine = nodes[u].line;
        const toLine = nodes[v].line;
        const rec =
          transferLookup.get(directedTransferKey(station, fromLine, toLine)) ??
          transferLookup.get(directedTransferKey(station, toLine, fromLine));
        const baseWalk = rec ? rec.minutes : dataset.meta.defaultTransferMinutes;
        const walkMinutes = Math.max(0.25, baseWalk * params.transferScale);
        const waitMinutes = getLineWaitMinutes(lineMap.get(toLine), params);
        const weight = Math.max(0.5, walkMinutes + waitMinutes);
        addEdge(u, v, weight, 0, 2, walkMinutes, waitMinutes);
      }
    }
  }

  // 3. Add virtual out-of-station transfers (both directions, adding destination line wait time)
  for (const vt of dataset.virtualTransfers) {
    const uKey = `${vt.fromStation}@@${vt.fromLine}`;
    const vKey = `${vt.toStation}@@${vt.toLine}`;
    const u = nodeIndex.get(uKey);
    const v = nodeIndex.get(vKey);
    if (u === undefined || v === undefined) continue;
    const walkMinutes = Math.max(1, vt.minutes * params.transferScale);
    const waitToV = getLineWaitMinutes(lineMap.get(vt.toLine), params);
    const waitToU = getLineWaitMinutes(lineMap.get(vt.fromLine), params);
    addEdge(u, v, walkMinutes + waitToV, 0, 3, walkMinutes, waitToV);
    addEdge(v, u, walkMinutes + waitToU, 0, 3, walkMinutes, waitToU);
  }

  return { dataset, nodes, stationNodes, edges, transferLookup, lineMap, stationMap };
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
  const stationBestNode = new Map<string, number>();
  const nodeTimes = new Map<string, number>();
  const segmentDurations = new Map<string, number>();
  const transferPulses: ShortestPathResult['transferPulses'] = [];
  const virtualTransferPulses: ShortestPathResult['virtualTransferPulses'] = [];

  for (let i = 0; i < n; i++) {
    const t = dist[i];
    if (!Number.isFinite(t)) continue;
    const node = graph.nodes[i];
    nodeTimes.set(`${node.station}@@${node.line}`, t);

    // Record in-station transfer wait intervals along the shortest-path tree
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

    // Record out-of-station virtual transfer walks strictly along the shortest-path tree
    if (parentKind[i] === 3 && parentNode[i] >= 0) {
      const prevNode = graph.nodes[parentNode[i]];
      const startT = dist[parentNode[i]];
      if (t - startT > 0.25) {
        virtualTransferPulses.push({
          fromStation: prevNode.station,
          toStation: node.station,
          startTime: startT,
          endTime: t,
        });
      }
    }

    // Record physical directed ride durations on each line segment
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
      stationBestNode.set(station, bestIdx);
    }
  }

  return {
    origin,
    stationTimes,
    stationTransfers,
    stationBestNode,
    nodeTimes,
    parentNode,
    parentKind,
    segmentDurations,
    transferPulses,
    virtualTransferPulses,
  };
}

/**
 * Reconstructs the exact shortest path (grouped by line legs, transfers, distance, and fare)
 * from the Dijkstra result's origin to any reachable destination station.
 */
export function reconstructRoute(
  graph: TransitGraph,
  result: ShortestPathResult,
  destination: string
): PlannedRoute | null {
  if (!destination || destination === result.origin) return null;
  const endNode = result.stationBestNode.get(destination);
  if (endNode === undefined) return null;

  // Backtrack node indices
  const nodeChain: number[] = [];
  let cur = endNode;
  const guard = graph.nodes.length + 2;
  let steps = 0;
  while (cur !== -1 && steps++ < guard) {
    nodeChain.push(cur);
    cur = result.parentNode[cur];
  }
  nodeChain.reverse();
  if (nodeChain.length < 2) return null;

  const legs: RouteLeg[] = [];
  let totalDistMeters = 0;
  let transferCount = 0;

  for (let i = 0; i < nodeChain.length - 1; i++) {
    const u = nodeChain[i];
    const v = nodeChain[i + 1];
    const uNode = graph.nodes[u];
    const vNode = graph.nodes[v];
    const edge = graph.edges[u].find((e) => e.to === v);
    if (!edge) continue;

    if (edge.kind === 1) {
      totalDistMeters += edge.distMeters;
      const lastLeg = legs[legs.length - 1];
      if (lastLeg && lastLeg.kind === 'ride' && lastLeg.line === uNode.line) {
        lastLeg.stations.push(vNode.station);
        lastLeg.minutes += edge.weight;
        lastLeg.distMeters += edge.distMeters;
      } else {
        legs.push({
          kind: 'ride',
          line: uNode.line,
          stations: [uNode.station, vNode.station],
          minutes: edge.weight,
          distMeters: edge.distMeters,
        });
      }
    } else if (edge.kind === 2) {
      transferCount++;
      const rec =
        graph.transferLookup.get(directedTransferKey(uNode.station, uNode.line, vNode.line)) ??
        graph.transferLookup.get(directedTransferKey(uNode.station, vNode.line, uNode.line));
      legs.push({
        kind: 'transfer',
        line: uNode.line,
        toLine: vNode.line,
        stations: [uNode.station],
        minutes: edge.weight,
        walkMinutes: edge.walkMinutes,
        waitMinutes: edge.waitMinutes,
        distMeters: 0,
        stairs: rec?.stairs ?? null,
      });
    } else if (edge.kind === 3) {
      transferCount++;
      legs.push({
        kind: 'virtual-transfer',
        line: uNode.line,
        toLine: vNode.line,
        stations: [uNode.station, vNode.station],
        minutes: edge.weight,
        walkMinutes: edge.walkMinutes,
        waitMinutes: edge.waitMinutes,
        distMeters: 0,
      });
    }
  }

  const totalMinutes = result.stationTimes.get(destination) ?? 0;
  const fare = calculateRouteFare(legs, graph.dataset.fareRules);

  return {
    origin: result.origin,
    destination,
    totalMinutes,
    totalDistMeters,
    transferCount,
    legs,
    fare,
  };
}
