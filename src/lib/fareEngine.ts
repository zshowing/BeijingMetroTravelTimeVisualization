import type {
  FareBreakdownItem,
  FareEstimate,
  FareRuleGroup,
  FareRulesConfig,
  RouteLeg,
} from '../types/metro';

function findRuleGroupForLine(rules: FareRulesConfig, lineName: string): FareRuleGroup | null {
  let defaultGroup: FareRuleGroup | null = null;
  for (const group of rules.groups) {
    if (group.lines === null) {
      defaultGroup = group;
    } else if (group.lines.includes(lineName)) {
      return group;
    }
  }
  return defaultGroup;
}

function evaluateGroupFare(group: FareRuleGroup, distMeters: number): number {
  if (group.basis === 'single') {
    return group.rules[0]?.fare ?? 0;
  }
  for (const bracket of group.rules) {
    const geStart = distMeters >= bracket.start;
    const leEnd = bracket.end === null || distMeters <= bracket.end;
    if (geStart && leEnd) {
      return bracket.fare;
    }
  }
  return group.rules[group.rules.length - 1]?.fare ?? 0;
}

/**
 * Computes Beijing Subway fare for a planned route using official fare_rules.json5 brackets.
 * Contiguous main-network (大路网) legs combine distance into a single ticket, while
 * separately ticketed lines (首都机场线 / 大兴机场线 / 西郊线 / 亦庄T1线) are billed separately.
 */
export function calculateRouteFare(
  legs: RouteLeg[],
  fareRules: FareRulesConfig
): FareEstimate {
  const breakdown: FareBreakdownItem[] = [];
  let currentGroup: FareRuleGroup | null = null;
  let currentDist = 0;

  const flush = () => {
    if (!currentGroup) return;
    const fare = evaluateGroupFare(currentGroup, currentDist);
    breakdown.push({
      groupName: currentGroup.name,
      distMeters: currentDist,
      fare,
    });
    currentGroup = null;
    currentDist = 0;
  };

  for (const leg of legs) {
    if (leg.kind !== 'ride') continue;
    const group = findRuleGroupForLine(fareRules, leg.line);
    if (!group) continue;

    if (currentGroup && currentGroup.name === group.name && group.basis === 'distance') {
      currentDist += leg.distMeters;
    } else {
      flush();
      currentGroup = group;
      currentDist = leg.distMeters;
    }
  }
  flush();

  const totalFare = breakdown.reduce((sum, item) => sum + item.fare, 0);
  return {
    totalFare,
    currency: fareRules.currency || 'CN¥',
    breakdown,
  };
}
