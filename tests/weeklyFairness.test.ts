/**
 * 業務は週ごとに公平にする。月全体でそろっていても、ある週に同じ人へ
 * 偏ると現場では不公平に見える（週ごとの表で見るため）。
 */

import { describe, expect, test } from 'vitest';
import { runAssignment, weekOfDay } from '../src/core/assign';
import { buildPlan } from '../src/core/plan';
import { DEFAULT_SETTINGS, SLOT } from '../src/core/types';
import { databaseWith, staff, task } from './helpers';

const period = '2026-09';
// 2026年9月の平日（1日は火曜）。
const weekdays = Array.from({ length: 30 }, (_, i) => i + 1)
  .filter((day) => ![0, 6].includes(new Date(2026, 8, day).getDay()));

describe('weekOfDay', () => {
  test('counts Monday-start weeks like the weekly sheet', () => {
    const plan = { year: 2026, month: 9 };
    expect(weekOfDay(plan, 1)).toBe(0); // 火
    expect(weekOfDay(plan, 6)).toBe(0); // 日
    expect(weekOfDay(plan, 7)).toBe(1); // 月
    expect(weekOfDay(plan, 30)).toBe(4);
  });
});

describe('週ごとの公平さ', () => {
  test('同じ業務の回数を、週の中でそろえる', () => {
    const team = Array.from({ length: 5 }, (_, i) => staff(`c${i}`, `介護${i}`, '介護職員'));
    const db = databaseWith({
      period,
      staff: team,
      tasks: [
        task({ taskId: 'BATH', name: '入浴', slot: SLOT.AM, difficulty: 4, eligibleJob: ['介護職員'] }),
        task({ taskId: 'REHA', name: 'リハ', slot: SLOT.AM, difficulty: 2, eligibleJob: ['介護職員'] }),
      ],
      days: weekdays,
      // 前半に休みが集まる人と、後半に集まる人。月で見ればそろうが、週で見ると偏りやすい。
      off: { c0: [1, 2, 3], c1: [28, 29, 30] },
    });
    const plan = buildPlan(db, period);
    const { assignments } = runAssignment(plan, DEFAULT_SETTINGS, 1);

    for (let week = 0; week <= 4; week += 1) {
      const counts = team
        .filter((s) => [...(plan.workingByStaff.get(s.staffId) ?? [])].filter((d) => weekOfDay(plan, d) === week).length >= 4)
        .map((s) => assignments.filter((a) =>
          a.staffId === s.staffId && a.taskId === 'BATH' && weekOfDay(plan, a.day) === week).length);
      if (counts.length < 2) continue;
      expect(Math.max(...counts) - Math.min(...counts), `第${week + 1}週`).toBeLessThanOrEqual(1);
    }
  });
});
