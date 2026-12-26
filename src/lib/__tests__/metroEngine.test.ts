import { describe, expect, it } from 'vitest';
import rawMetroData from '../../data/metroData.json';
import type { MetroDataset, ModelParams } from '../../types/metro';
import { buildTransitGraph, reconstructRoute, runDijkstra } from '../metroEngine';

const DATASET = rawMetroData as unknown as MetroDataset;

const DEFAULT_PARAMS: ModelParams = {
  speedFactor: DATASET.meta.defaultSpeedFactor,
  dwellMinutes: DATASET.meta.defaultDwellMinutes,
  transferScale: 1.0,
  waitFactor: 0.5,
  usePeakHeadway: false,
};

describe('metroData integrity', () => {
  it('contains valid stations with coordinates, pinyin, and initials', () => {
    expect(DATASET.lines.length).toBeGreaterThanOrEqual(28);
    expect(DATASET.stations.length).toBeGreaterThanOrEqual(420);
    expect(DATASET.meta.realMetersPerPx).toBeGreaterThan(50);
    expect(DATASET.meta.realMetersPerPx).toBeLessThan(120);

    for (const s of DATASET.stations) {
      expect(Number.isFinite(s.sx)).toBe(true);
      expect(Number.isFinite(s.sy)).toBe(true);
      expect(Number.isFinite(s.rx)).toBe(true);
      expect(Number.isFinite(s.ry)).toBe(true);
      expect(s.pinyin.length).toBeGreaterThan(0);
      expect(s.initials.length).toBeGreaterThan(0);
      expect(s.lines.length).toBeGreaterThan(0);
    }

    const xidan = DATASET.stations.find((s) => s.name === '西单');
    expect(xidan?.pinyin).toBe('xidan');
    expect(xidan?.initials).toBe('xd');
  });

  it('connects all stations across the Beijing network from 西单 without NaN or negative weights', () => {
    const graph = buildTransitGraph(DATASET, DEFAULT_PARAMS);
    for (const adj of graph.edges) {
      for (const e of adj) {
        expect(Number.isFinite(e.weight)).toBe(true);
        expect(e.weight).toBeGreaterThan(0);
      }
    }

    const res = runDijkstra(graph, '西单');
    expect(res.stationTimes.size).toBe(DATASET.stations.length);
    expect(res.stationTimes.get('西单')).toBe(0);
  });
});

describe('Capital Airport Express directed one-way terminal loop', () => {
  const graph = buildTransitGraph(DATASET, DEFAULT_PARAMS);

  it('forces 三元桥 -> 2号航站楼 to go via 3号航站楼', () => {
    const res = runDijkstra(graph, '三元桥');
    const route = reconstructRoute(graph, res, '2号航站楼');
    expect(route).not.toBeNull();
    const rideLeg = route!.legs.find((l) => l.kind === 'ride' && l.line === '首都机场线');
    expect(rideLeg).toBeDefined();
    expect(rideLeg!.stations).toEqual(['三元桥', '3号航站楼', '2号航站楼']);
  });

  it('forces 3号航站楼 -> 三元桥 to go via 2号航站楼', () => {
    const res = runDijkstra(graph, '3号航站楼');
    const route = reconstructRoute(graph, res, '三元桥');
    expect(route).not.toBeNull();
    const rideLeg = route!.legs.find((l) => l.kind === 'ride' && l.line === '首都机场线');
    expect(rideLeg).toBeDefined();
    expect(rideLeg!.stations).toEqual(['3号航站楼', '2号航站楼', '三元桥']);
  });

  it('forces 2号航站楼 -> 3号航站楼 to loop via 三元桥', () => {
    const res = runDijkstra(graph, '2号航站楼');
    const route = reconstructRoute(graph, res, '3号航站楼');
    expect(route).not.toBeNull();
    const rideLeg = route!.legs.find((l) => l.kind === 'ride' && l.line === '首都机场线');
    expect(rideLeg).toBeDefined();
    expect(rideLeg!.stations).toEqual(['2号航站楼', '三元桥', '3号航站楼']);
  });
});

describe('directed transfer asymmetry and headway waiting time', () => {
  it('preserves asymmetric corridor walk times at 复兴门 and 西直门', () => {
    const noWaitGraph = buildTransitGraph(DATASET, { ...DEFAULT_PARAMS, waitFactor: 0 });

    const findTransferEdge = (station: string, fromLine: string, toLine: string) => {
      const nodes = noWaitGraph.stationNodes.get(station) || [];
      const u = nodes.find((idx) => noWaitGraph.nodes[idx].line === fromLine);
      const v = nodes.find((idx) => noWaitGraph.nodes[idx].line === toLine);
      expect(u).toBeDefined();
      expect(v).toBeDefined();
      return noWaitGraph.edges[u!].find((e) => e.to === v);
    };

    const fxm1to2 = findTransferEdge('复兴门', '1号线', '2号线');
    const fxm2to1 = findTransferEdge('复兴门', '2号线', '1号线');
    expect(fxm1to2!.walkMinutes).toBeCloseTo(3.5, 2);
    expect(fxm2to1!.walkMinutes).toBeCloseTo(0.5, 2);
    expect(fxm1to2!.weight).toBeGreaterThan(fxm2to1!.weight);

    const xzm2to4 = findTransferEdge('西直门', '2号线', '4号线');
    const xzm4to2 = findTransferEdge('西直门', '4号线', '2号线');
    expect(xzm4to2!.walkMinutes).toBeGreaterThan(xzm2to4!.walkMinutes);
  });

  it('adds target line half-headway waiting time when waitFactor > 0', () => {
    const zeroWait = buildTransitGraph(DATASET, { ...DEFAULT_PARAMS, waitFactor: 0 });
    const halfWait = buildTransitGraph(DATASET, { ...DEFAULT_PARAMS, waitFactor: 0.5 });

    const getEdge = (g: ReturnType<typeof buildTransitGraph>, st: string, from: string, to: string) => {
      const nodes = g.stationNodes.get(st) || [];
      const u = nodes.find((i) => g.nodes[i].line === from)!;
      const v = nodes.find((i) => g.nodes[i].line === to)!;
      return g.edges[u].find((e) => e.to === v)!;
    };

    const e0 = getEdge(zeroWait, '东直门', '2号线', '首都机场线');
    const e5 = getEdge(halfWait, '东直门', '2号线', '首都机场线');
    const caeHeadway = DATASET.lines.find((l) => l.name === '首都机场线')!.headwayMinutes;
    expect(e5.waitMinutes).toBeCloseTo(caeHeadway * 0.5, 2);
    expect(e5.weight).toBeGreaterThan(e0.weight + 4);
  });
});

describe('route reconstruction and fare integration', () => {
  const graph = buildTransitGraph(DATASET, DEFAULT_PARAMS);

  it('plans a direct 1号线 trip from 西单 to 国贸 with expected fare', () => {
    const res = runDijkstra(graph, '西单');
    const route = reconstructRoute(graph, res, '国贸');
    expect(route).not.toBeNull();
    expect(route!.transferCount).toBe(0);
    expect(route!.legs).toHaveLength(1);
    expect(route!.legs[0].line).toBe('1号线');
    expect(route!.fare.totalFare).toBe(4);
  });

  it('bills 大路网 + 首都机场线 separately when travelling from 西单 to 3号航站楼', () => {
    const res = runDijkstra(graph, '西单');
    const route = reconstructRoute(graph, res, '3号航站楼');
    expect(route).not.toBeNull();
    expect(route!.fare.breakdown.length).toBeGreaterThanOrEqual(2);
    expect(route!.fare.breakdown.some((b) => b.groupName === '首都机场线' && b.fare === 25)).toBe(true);
    expect(route!.fare.totalFare).toBeGreaterThanOrEqual(28);
  });
});
