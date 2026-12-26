import { describe, expect, it } from 'vitest';
import rawMetroData from '../../data/metroData.json';
import type { MetroDataset } from '../../types/metro';
import { buildTransitGraph, runDijkstra } from '../metroEngine';
import {
  combineIsochroneFields,
  computeIsochroneField,
  sampleIsochroneField,
} from '../isochroneEngine';

const DATASET = rawMetroData as unknown as MetroDataset;

describe('isochroneEngine scalar field and dual-origin combination', () => {
  const graph = buildTransitGraph(DATASET, {
    speedFactor: DATASET.meta.defaultSpeedFactor,
    dwellMinutes: DATASET.meta.defaultDwellMinutes,
    transferScale: 1.0,
    waitFactor: 0.5,
  });

  it('produces zero travel time at origin and generates marching-squares contours', () => {
    const res = runDijkstra(graph, '西单');
    const field = computeIsochroneField(
      DATASET.stations,
      res.stationTimes,
      'schematic',
      DATASET.meta.width,
      DATASET.meta.height,
      [],
      DATASET.meta.realMetersPerPx
    );

    const xidan = DATASET.stations.find((s) => s.name === '西单')!;
    const sampledOrigin = sampleIsochroneField(field, xidan.sx, xidan.sy);
    expect(sampledOrigin).toBeLessThan(1.5);
    expect(field.contours.get(10)!.length).toBeGreaterThan(0);
    expect(field.contours.get(30)!.length).toBeGreaterThan(0);
    expect(field.contours.get(60)!.length).toBeGreaterThan(0);
  });

  it('calibrates geographic mode with higher walking penalty per pixel than schematic', () => {
    const res = runDijkstra(graph, '西单');
    const fieldGeo = computeIsochroneField(
      DATASET.stations,
      res.stationTimes,
      'geographic',
      DATASET.meta.width,
      DATASET.meta.height,
      [],
      DATASET.meta.realMetersPerPx
    );

    // Far corner of the map should have significantly higher travel time in geographic mode
    const cornerVal = sampleIsochroneField(fieldGeo, 10, 10);
    expect(cornerVal).toBeGreaterThan(120);
  });

  it('combines dual-origin fields accurately in max (joint) and avg modes', () => {
    const resA = runDijkstra(graph, '西二旗');
    const resB = runDijkstra(graph, '国贸');
    const fieldA = computeIsochroneField(
      DATASET.stations,
      resA.stationTimes,
      'schematic',
      DATASET.meta.width,
      DATASET.meta.height
    );
    const fieldB = computeIsochroneField(
      DATASET.stations,
      resB.stationTimes,
      'schematic',
      DATASET.meta.width,
      DATASET.meta.height
    );

    const maxField = combineIsochroneFields(fieldA, fieldB, 'max');
    const avgField = combineIsochroneFields(fieldA, fieldB, 'avg');

    for (let i = 0; i < fieldA.values.length; i += 97) {
      expect(maxField.values[i]).toBeCloseTo(Math.max(fieldA.values[i], fieldB.values[i]), 4);
      expect(avgField.values[i]).toBeCloseTo((fieldA.values[i] + fieldB.values[i]) * 0.5, 4);
    }
    expect(maxField.contours.get(40)!.length).toBeGreaterThan(0);
  });
});
