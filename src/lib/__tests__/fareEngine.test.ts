import { describe, expect, it } from 'vitest';
import rawMetroData from '../../data/metroData.json';
import type { MetroDataset, RouteLeg } from '../../types/metro';
import { calculateRouteFare } from '../fareEngine';

const DATASET = rawMetroData as unknown as MetroDataset;
const FARE_RULES = DATASET.fareRules;

function rideLeg(line: string, distMeters: number): RouteLeg {
  return {
    kind: 'ride',
    line,
    stations: ['A', 'B'],
    minutes: 5,
    distMeters,
  };
}

describe('Beijing Subway official fare calculation', () => {
  it('applies 大路网 distance brackets with 100m grace and ¥10 cap', () => {
    expect(calculateRouteFare([rideLeg('1号线', 6099)], FARE_RULES).totalFare).toBe(3);
    expect(calculateRouteFare([rideLeg('1号线', 6100)], FARE_RULES).totalFare).toBe(4);
    expect(calculateRouteFare([rideLeg('1号线', 12099)], FARE_RULES).totalFare).toBe(4);
    expect(calculateRouteFare([rideLeg('1号线', 12100)], FARE_RULES).totalFare).toBe(5);
    expect(calculateRouteFare([rideLeg('1号线', 22100)], FARE_RULES).totalFare).toBe(6);
    expect(calculateRouteFare([rideLeg('1号线', 32100)], FARE_RULES).totalFare).toBe(7);
    expect(calculateRouteFare([rideLeg('1号线', 110000)], FARE_RULES).totalFare).toBe(10);
  });

  it('combines distance across contiguous 大路网 lines', () => {
    const res = calculateRouteFare(
      [
        rideLeg('1号线', 4000),
        { kind: 'transfer', line: '1号线', toLine: '10号线', stations: ['国贸'], minutes: 3, distMeters: 0 },
        rideLeg('10号线', 4000),
      ],
      FARE_RULES
    );
    expect(res.breakdown).toHaveLength(1);
    expect(res.breakdown[0].distMeters).toBe(8000);
    expect(res.totalFare).toBe(4);
  });

  it('charges separate flat/distance fares for 首都机场线, 大兴机场线, and 有轨电车', () => {
    expect(calculateRouteFare([rideLeg('首都机场线', 21000)], FARE_RULES).totalFare).toBe(25);
    expect(calculateRouteFare([rideLeg('大兴机场线', 13000)], FARE_RULES).totalFare).toBe(10);
    expect(calculateRouteFare([rideLeg('大兴机场线', 25000)], FARE_RULES).totalFare).toBe(25);
    expect(calculateRouteFare([rideLeg('大兴机场线', 38300)], FARE_RULES).totalFare).toBe(35);
    expect(calculateRouteFare([rideLeg('西郊线', 5000)], FARE_RULES).totalFare).toBe(3);
    expect(calculateRouteFare([rideLeg('亦庄T1线', 8000)], FARE_RULES).totalFare).toBe(4);
  });

  it('combines multi-zone fares when transferring between 大路网 and 大兴机场线', () => {
    const res = calculateRouteFare(
      [rideLeg('10号线', 8000), rideLeg('大兴机场线', 38300)],
      FARE_RULES
    );
    expect(res.breakdown).toHaveLength(2);
    expect(res.totalFare).toBe(4 + 35);
  });
});
