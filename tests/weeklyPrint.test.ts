import { describe, expect, test } from 'vitest';
import type { WeekSheet } from '../src/core/weekly';
import { attendLines, isClosedColumn, packedLines, printLayout } from '../src/ui/views/weeklyPrint';

const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** 月〜土に人がいて、日曜が休みの週。業務は rows 行、1欄に names 人。 */
function sheet(rows: number, names: number): WeekSheet {
  const open = (i: number): boolean => i < 6;
  const people = (n: number): string[] => Array.from({ length: n }, (_, k) => `山田 花子${k}`);
  return {
    columns: WEEK.map((weekday, i) => ({ day: i + 1, weekday })),
    attendance: [{
      kind: 'DAY',
      label: '日勤',
      cells: WEEK.map((_, i) => (open(i)
        ? people(5).map((name) => ({ name, startTime: '8:30', endTime: '17:30', status: 'planned', role: '' }))
        : [])),
    }],
    rows: Array.from({ length: rows }, (_, r) => ({
      taskId: `t${r}`,
      name: `業務${r}`,
      slot: 'AM',
      derive: '',
      cells: WEEK.map((_, i) => (open(i) ? people(names) : null)),
    })),
    notes: WEEK.map(() => ''),
  } as unknown as WeekSheet;
}

describe('packedLines', () => {
  test('puts names side by side and breaks only between names', () => {
    expect(packedLines(['山田 太郎', '鈴木 一郎'], 12)).toBe(1);
    expect(packedLines(['山田 太郎', '鈴木 一郎', '佐藤 花子'], 12)).toBe(2);
    expect(packedLines([], 12)).toBe(1);
  });
});

describe('attendLines', () => {
  test('moves the working hours to the next line when they do not fit', () => {
    const entry = { name: '山田 太郎', startTime: '7:30', endTime: '16:30', status: 'planned', role: '' } as const;
    expect(attendLines([entry], 14)).toBe(1);
    expect(attendLines([entry], 8)).toBe(2);
  });
});

describe('printLayout', () => {
  test('narrows the days with nobody and nothing to do', () => {
    const s = sheet(10, 2);
    expect(isClosedColumn(s, 0)).toBe(false);
    expect(isClosedColumn(s, 6)).toBe(true);
    const layout = printLayout(s, 'A4');
    expect(layout.dayMm[6]).toBeLessThan((layout.dayMm[0] ?? 0) / 2);
  });

  test('keeps the table within one page and uses the full width', () => {
    for (const rows of [5, 18, 30]) {
      const layout = printLayout(sheet(rows, 3), 'A4');
      expect(layout.heightMm).toBeLessThanOrEqual(layout.availableMm);
      const width = layout.slotMm + layout.taskMm + layout.dayMm.reduce((a, b) => a + b, 0);
      expect(width).toBeCloseTo(297 - 16, 1);
    }
  });

  test('prints larger on a lighter week and on A3', () => {
    const light = printLayout(sheet(8, 1), 'A4').fontPt;
    const heavy = printLayout(sheet(24, 4), 'A4').fontPt;
    expect(light).toBeGreaterThan(heavy);
    expect(printLayout(sheet(24, 4), 'A3').fontPt).toBeGreaterThan(heavy);
  });
});
