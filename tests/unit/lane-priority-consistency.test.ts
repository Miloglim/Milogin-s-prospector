import { describe, expect, it } from 'vitest';
import { LEAD_LANE_PRIORITY, lanePriorityCase } from '../../server/core/lead-source-pool';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore -- plain ESM data module used by the lead-hunt scripts
import { LANES, rotateCities } from '../../tools/lead-hunt/lanes.mjs';

describe('lane priority stays in sync', () => {
  it('lead-hunt lanes match the server priority table', () => {
    for (const [key, lane] of Object.entries(LANES as Record<string, { priority: number }>)) {
      expect(LEAD_LANE_PRIORITY[key], `lane ${key}`).toBe(lane.priority);
    }
  });

  it('builds an ordering clause that puts primary lanes first', () => {
    const sql = lanePriorityCase('lane');
    expect(sql.startsWith('CASE lane')).toBe(true);
    expect(sql).toContain("WHEN 'eu' THEN 1");
    expect(sql).toContain("WHEN 'latam' THEN 1");
    expect(sql.endsWith('ELSE 9 END')).toBe(true);
  });

  it('rotates the city window by date instead of always taking the first ones', () => {
    const cities = [['A', 'AA'], ['B', 'BB'], ['C', 'CC']];
    const monday = rotateCities(cities, 2, new Date('2026-12-07T09:00:00+08:00'));
    const tuesday = rotateCities(cities, 2, new Date('2026-12-08T09:00:00+08:00'));
    expect(monday).not.toEqual(tuesday);
    expect(monday.length).toBe(2);
    expect(new Set([...monday, ...tuesday]).size).toBeGreaterThan(2);
  });
});
