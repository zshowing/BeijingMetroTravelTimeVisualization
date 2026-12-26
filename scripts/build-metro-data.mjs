import fs from 'node:fs';
import path from 'node:path';
import JSON5 from 'json5';
import { pinyin } from 'pinyin-pro';

const ROOT = process.cwd();
const CITY_DIR = path.join(ROOT, 'data', 'beijing');
const OUT_FILE = path.join(ROOT, 'src', 'data', 'metroData.json');

// Exact pixel dimensions of Beijing-Subway-Tools official.jpg that official.json5 coordinates map to
const OFFICIAL_IMG_W = 9450;
const OFFICIAL_IMG_H = 7087;
const VIRTUAL_W = 1600;
const VIRTUAL_H = 1200;

const IGNORED_FILES = new Set([
  'metadata.json5',
  'carriage_types.json5',
  'fare_rules.json5',
]);

function readJson5(filePath) {
  return JSON5.parse(fs.readFileSync(filePath, 'utf-8'));
}

function getCenterAndRadius(rawCoord, isTransfer, mapMeta) {
  if (!rawCoord) return null;
  const c =
    rawCoord.path_coords && typeof rawCoord.path_coords === 'object'
      ? rawCoord.path_coords
      : rawCoord;

  if (typeof c.x !== 'number' || typeof c.y !== 'number') {
    if (Array.isArray(c) && c.length >= 2) {
      return { x: Number(c[0]), y: Number(c[1]), r: 22 };
    }
    return null;
  }

  if (c.shape_type === 'rectangle') {
    const w =
      typeof c.w === 'number'
        ? c.w
        : typeof mapMeta.width === 'number'
          ? mapMeta.width
          : 0;
    const h =
      typeof c.h === 'number'
        ? c.h
        : typeof mapMeta.height === 'number'
          ? mapMeta.height
          : 0;
    return { x: c.x + w / 2, y: c.y + h / 2, r: Math.max(w, h) / 2 };
  }

  const defaultR =
    isTransfer && typeof mapMeta.transfer_radius === 'number'
      ? mapMeta.transfer_radius
      : typeof mapMeta.radius === 'number'
        ? mapMeta.radius
        : 0;
  const r = typeof c.r === 'number' ? c.r : defaultR;
  return { x: c.x + r, y: c.y + r, r };
}

/**
 * Exact 1:1 coordinate projection onto official.jpg (9450x7087 -> 1600x1200)
 * so every single station lands dead-center on its official map circle.
 */
function mapOfficialCoords(mapObj, transferSet) {
  const coordMap = mapObj.coordinates || {};
  const scaleX = VIRTUAL_W / OFFICIAL_IMG_W;
  const scaleY = VIRTUAL_H / OFFICIAL_IMG_H;
  const out = {};

  for (const [name, raw] of Object.entries(coordMap)) {
    const res = getCenterAndRadius(raw, transferSet.has(name), mapObj);
    if (!res || !Number.isFinite(res.x) || !Number.isFinite(res.y)) continue;
    out[name] = {
      x: Math.round(res.x * scaleX * 100) / 100,
      y: Math.round(res.y * scaleY * 100) / 100,
      r: Math.round(res.r * scaleX * 100) / 100,
    };
  }
  return out;
}

/**
 * Normalizes real-distance coordinates into 1600x1200 preserving true geographic aspect ratio.
 */
function normalizeRealCoords(mapObj, transferSet) {
  const coordMap = mapObj.coordinates || {};
  const pts = Object.entries(coordMap)
    .map(([name, c]) => ({
      name,
      pt: getCenterAndRadius(c, transferSet.has(name), mapObj),
    }))
    .filter((item) => item.pt && Number.isFinite(item.pt.x) && Number.isFinite(item.pt.y));

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const { pt } of pts) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const padX = 95;
  const padY = 85;
  const targetW = VIRTUAL_W - padX * 2;
  const targetH = VIRTUAL_H - padY * 2;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min(targetW / spanX, targetH / spanY);
  const offsetX = padX + (targetW - spanX * scale) / 2;
  const offsetY = padY + (targetH - spanY * scale) / 2;

  const normalized = {};
  for (const { name, pt } of pts) {
    normalized[name] = [
      Math.round((offsetX + (pt.x - minX) * scale) * 10) / 10,
      Math.round((offsetY + (pt.y - minY) * scale) * 10) / 10,
    ];
  }
  return normalized;
}

/**
 * Flattens nested schedule delta notation `[repeat, [...pattern]]` into minute intervals.
 */
function flattenDelta(arr) {
  const out = [];
  if (!Array.isArray(arr)) return out;
  for (const item of arr) {
    if (typeof item === 'number' && Number.isFinite(item) && item > 0) {
      out.push(item);
    } else if (
      Array.isArray(item) &&
      item.length === 2 &&
      typeof item[0] === 'number' &&
      Array.isArray(item[1])
    ) {
      for (let i = 0; i < item[0]; i++) {
        out.push(...flattenDelta(item[1]));
      }
    }
  }
  return out;
}

/**
 * Extracts typical weekday headway (median & peak p25, in minutes) from a line's timetable.
 */
function extractHeadwayStats(raw) {
  const tt = raw.timetable;
  if (!tt || typeof tt !== 'object') {
    return { headwayMinutes: 5, peakHeadwayMinutes: 3 };
  }

  const deltas = [];
  for (const stObj of Object.values(tt)) {
    if (!stObj || typeof stObj !== 'object') continue;
    for (const dirObj of Object.values(stObj)) {
      if (!dirObj || typeof dirObj !== 'object' || dirObj.derive_from) continue;
      for (const [dg, dgObj] of Object.entries(dirObj)) {
        if (!dgObj || !Array.isArray(dgObj.schedule)) continue;
        if (dg.includes('双休') || dg.includes('节假')) continue;
        for (const sch of dgObj.schedule) {
          if (sch && sch.delta) deltas.push(...flattenDelta(sch.delta));
        }
      }
    }
    if (deltas.length >= 20) break;
  }

  if (deltas.length === 0) {
    return { headwayMinutes: 5, peakHeadwayMinutes: 3 };
  }

  deltas.sort((a, b) => a - b);
  const median = deltas[Math.floor(deltas.length * 0.5)];
  const p25 = deltas[Math.floor(deltas.length * 0.25)];
  return {
    headwayMinutes: Math.max(1.5, Math.min(20, Math.round(median * 10) / 10)),
    peakHeadwayMinutes: Math.max(1.5, Math.min(20, Math.round(p25 * 10) / 10)),
  };
}

/**
 * Computes full pinyin and initials for fast zero-runtime Chinese station search.
 */
function computePinyinIndex(name) {
  const clean = name.replace(/\([^)]*\)/g, '');
  const full = pinyin(clean, { toneType: 'none', type: 'array', nonZh: 'consecutive' })
    .join('')
    .toLowerCase()
    .replace(/\s+/g, '');
  const initials = pinyin(clean, {
    pattern: 'first',
    toneType: 'none',
    type: 'array',
    nonZh: 'consecutive',
  })
    .join('')
    .toLowerCase()
    .replace(/\s+/g, '');
  return { pinyin: full, initials };
}

/**
 * Compiles fare_rules.json5 into clean runtime fare rule groups.
 */
function compileFareRules(rawFare) {
  const currency = rawFare.currency || 'CN¥';
  const groups = [];
  if (Array.isArray(rawFare.rule_groups)) {
    for (const g of rawFare.rule_groups) {
      // Skip time-of-day derived discount groups for base fare table
      if (g.derive_from || !Array.isArray(g.rules)) continue;
      groups.push({
        name: g.name,
        lines: Array.isArray(g.lines) ? g.lines : null,
        basis: g.basis === 'single' ? 'single' : 'distance',
        rules: g.rules.map((r) => ({
          fare: Number(r.fare),
          start: r.start != null ? Number(r.start) : 0,
          end: r.end != null ? Number(r.end) : null,
        })),
      });
    }
  }
  return { currency, groups };
}

function main() {
  const metadata = readJson5(path.join(CITY_DIR, 'metadata.json5'));
  const officialMap = readJson5(path.join(CITY_DIR, 'maps', 'official.json5'));
  const realMap = readJson5(path.join(CITY_DIR, 'maps', 'real_distance.json5'));
  const fareRaw = readJson5(path.join(CITY_DIR, 'fare_rules.json5'));

  const files = fs
    .readdirSync(CITY_DIR)
    .filter((f) => f.endsWith('.json5') && !IGNORED_FILES.has(f))
    .sort();

  const lines = [];
  const stationMap = new Map();

  for (const file of files) {
    const raw = readJson5(path.join(CITY_DIR, file));
    const lineName = raw.name;
    const color = raw.color || '#475569';
    const designSpeed = Number(raw.design_speed || 80);
    const loop = Boolean(raw.loop);
    const aliases = Array.isArray(raw.aliases) ? raw.aliases : [];
    const badge = raw.badge || null;
    const { headwayMinutes, peakHeadwayMinutes } = extractHeadwayStats(raw);

    const rawStations = Array.isArray(raw.stations) ? raw.stations : [];
    const stationNames = [];
    const segments = [];

    // Detect one-way terminal loop (e.g. Capital Airport Express: 三元桥 -> T3 -> T2 -> 三元桥)
    let endCircleSplitIdx = -1;
    let endCircleSplitDist = 0;
    if (raw.train_routes) {
      for (const route of Object.values(raw.train_routes)) {
        if (route && route.end_circle && route.end_circle_start && route.end_circle_split_dist) {
          const idx = rawStations.findIndex((s) => s.name === route.end_circle_start);
          if (idx > 0) {
            endCircleSplitIdx = idx;
            endCircleSplitDist = Number(route.end_circle_split_dist);
          }
        }
      }
    }

    for (let i = 0; i < rawStations.length; i++) {
      const st = rawStations[i];
      const stName = st.name;
      stationNames.push(stName);

      if (!stationMap.has(stName)) {
        stationMap.set(stName, {
          name: stName,
          lines: new Set(),
          aliases: new Set(),
          badge: null,
        });
      }
      const entry = stationMap.get(stName);
      entry.lines.add(lineName);
      if (Array.isArray(st.aliases)) {
        for (const a of st.aliases) entry.aliases.add(a);
      }
      if (st.badge_icon && !entry.badge) {
        entry.badge = st.badge_icon;
      }

      if (i > 0) {
        const dist = Number(st.dist || 1200);
        // Segments inside the one-way terminal loop (0 -> 1 -> ... -> splitIdx) are directed
        if (endCircleSplitIdx > 0 && i <= endCircleSplitIdx) {
          segments.push([rawStations[i - 1].name, stName, dist, 1]);
        } else {
          segments.push([rawStations[i - 1].name, stName, dist]);
        }
      }
    }

    if (loop && rawStations.length > 2) {
      const closeDist = Number(rawStations[0].dist || 1500);
      segments.push([rawStations[rawStations.length - 1].name, rawStations[0].name, closeDist]);
    }

    if (endCircleSplitIdx > 0 && rawStations[0]) {
      const splitStation = rawStations[endCircleSplitIdx].name;
      const firstStation = rawStations[0].name;
      if (splitStation !== firstStation) {
        // Directed outbound closing arc: splitStation -> firstStation (e.g. 三元桥 -> 3号航站楼)
        segments.push([splitStation, firstStation, endCircleSplitDist, 1]);
      }
    }

    lines.push({
      id: file.replace(/\.json5$/, ''),
      name: lineName,
      color,
      designSpeed,
      headwayMinutes,
      peakHeadwayMinutes,
      loop,
      badge,
      aliases,
      stations: stationNames,
      segments,
    });
  }

  const transferSet = new Set();
  for (const [name, entry] of stationMap.entries()) {
    if (entry.lines.size > 1) transferSet.add(name);
  }

  const officialMapped = mapOfficialCoords(officialMap, transferSet);
  const realNorm = normalizeRealCoords(realMap, transferSet);

  lines.sort((a, b) => {
    const numA = parseInt(a.name, 10);
    const numB = parseInt(b.name, 10);
    if (!Number.isNaN(numA) && !Number.isNaN(numB)) return numA - numB;
    if (!Number.isNaN(numA)) return -1;
    if (!Number.isNaN(numB)) return 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  // Preserve DIRECTED transfer times (from -> to) rather than collapsing asymmetric corridors
  const transfers = [];
  if (metadata.transfers) {
    for (const [station, items] of Object.entries(metadata.transfers)) {
      if (!Array.isArray(items)) continue;
      // Track directed (from -> to) entries first
      const dirMap = new Map();
      for (const item of items) {
        if (!item.from || !item.to) continue;
        const dirKey = `${item.from}->${item.to}`;
        const minutes = Number(item.minutes ?? 4);
        const distance = item.distance != null ? Number(item.distance) : null;
        const stairs = item.stairs != null ? Number(item.stairs) : null;
        const isSpecial = Boolean(item.apply_time);
        const prev = dirMap.get(dirKey);

        if (!prev) {
          dirMap.set(dirKey, {
            station,
            fromLine: item.from,
            toLine: item.to,
            minutes,
            distance,
            stairs,
            isSpecial,
          });
        } else if (prev.isSpecial && !isSpecial) {
          // Prefer permanent (non-time-restricted) baseline transfer rule
          dirMap.set(dirKey, {
            station,
            fromLine: item.from,
            toLine: item.to,
            minutes,
            distance,
            stairs,
            isSpecial: false,
          });
        } else if (prev.isSpecial === isSpecial) {
          // Multiple direction-specific platform entries (e.g. 郭公庄 同台 vs 跨台): take average
          // of distinct direction variants or simpler conservative median
          const avgMin = Math.round(((prev.minutes + minutes) / 2) * 100) / 100;
          dirMap.set(dirKey, {
            station,
            fromLine: item.from,
            toLine: item.to,
            minutes: avgMin,
            distance: distance ?? prev.distance,
            stairs: stairs ?? prev.stairs,
            isSpecial,
          });
        }
      }

      // If only one direction is specified in metadata.json5 (symmetric corridor), mirror it
      for (const val of Array.from(dirMap.values())) {
        const revKey = `${val.toLine}->${val.fromLine}`;
        if (!dirMap.has(revKey)) {
          dirMap.set(revKey, {
            station: val.station,
            fromLine: val.toLine,
            toLine: val.fromLine,
            minutes: val.minutes,
            distance: val.distance,
            stairs: val.stairs,
            isSpecial: val.isSpecial,
          });
        }
      }

      for (const val of dirMap.values()) {
        transfers.push({
          station: val.station,
          fromLine: val.fromLine,
          toLine: val.toLine,
          minutes: val.minutes,
          distance: val.distance,
          stairs: val.stairs,
        });
      }
    }
  }

  const virtualTransfers = [];
  if (Array.isArray(metadata.virtual_transfers)) {
    for (const vt of metadata.virtual_transfers) {
      if (!vt.from_station || !vt.to_station || !Array.isArray(vt.times)) continue;
      for (const t of vt.times) {
        virtualTransfers.push({
          fromStation: vt.from_station,
          toStation: vt.to_station,
          fromLine: t.from,
          toLine: t.to,
          minutes: Number(t.minutes ?? 8),
        });
      }
    }
  }

  const stations = [];
  for (const entry of stationMap.values()) {
    const off = officialMapped[entry.name];
    const rc = realNorm[entry.name];
    if (!off && !rc) continue;
    const lineList = Array.from(entry.lines).sort((a, b) => {
      const na = parseInt(a, 10);
      const nb = parseInt(b, 10);
      if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
      if (!Number.isNaN(na)) return -1;
      if (!Number.isNaN(nb)) return 1;
      return a.localeCompare(b, 'zh-CN');
    });
    const py = computePinyinIndex(entry.name);
    stations.push({
      name: entry.name,
      pinyin: py.pinyin,
      initials: py.initials,
      lines: lineList,
      isTransfer: lineList.length > 1,
      aliases: Array.from(entry.aliases),
      badge: entry.badge,
      sx: off ? off.x : rc[0],
      sy: off ? off.y : rc[1],
      sr: off ? off.r : 3.7,
      rx: rc ? rc[0] : off.x,
      ry: rc ? rc[1] : off.y,
    });
  }

  stations.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  // Calibrate physical real-distance map scale (meters per virtual map pixel)
  const stByName = new Map(stations.map((s) => [s.name, s]));
  const meterPerPxSamples = [];
  for (const line of lines) {
    for (const seg of line.segments) {
      const [a, b, dist] = seg;
      if (dist < 500) continue;
      const sa = stByName.get(a);
      const sb = stByName.get(b);
      if (!sa || !sb) continue;
      const px = Math.hypot(sa.rx - sb.rx, sa.ry - sb.ry);
      if (px > 5) meterPerPxSamples.push(dist / px);
    }
  }
  meterPerPxSamples.sort((a, b) => a - b);
  const realMetersPerPx =
    meterPerPxSamples.length > 0
      ? Math.round(meterPerPxSamples[Math.floor(meterPerPxSamples.length / 2)] * 100) / 100
      : 80;

  const fareRules = compileFareRules(fareRaw);

  const output = {
    meta: {
      city: metadata.city_name || '北京',
      width: VIRTUAL_W,
      height: VIRTUAL_H,
      realMetersPerPx,
      levels: [10, 20, 30, 40, 50, 60, 75, 90, 120],
      defaultSpeedFactor: 0.62,
      defaultDwellMinutes: 0.5,
      defaultTransferMinutes: 4.0,
      defaultWaitFactor: 0.5,
      stationCount: stations.length,
      lineCount: lines.length,
    },
    lines,
    stations,
    transfers,
    virtualTransfers,
    fareRules,
  };

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(output), 'utf-8');
  console.log(
    `Built ${OUT_FILE}: ${lines.length} lines, ${stations.length} stations, ${transfers.length} directed transfers, scale=${realMetersPerPx} m/px.`
  );
}

main();
