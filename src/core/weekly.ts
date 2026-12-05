/**
 * 割り振りの結果を、週ごとの表に組み直す。PDFに書き出すときの形。
 *
 * 紙で貼り出すと「今週だれが何か」を横に見たい。日ごとのカードを
 * そのまま並べると1か月で何十ページにもなるので、1週1ページの
 * 「業務 × 曜日」の表にする。週は月曜始まり。月の外の日は空の列で埋めて、
 * どの週も同じ位置に同じ曜日が来るようにする。
 */

import { deriveAssignments } from './derived';
import { weekdayOf } from './plan';
import { SHIFT_KIND_LABELS, shiftCodeBase, type ShiftKind } from './shiftCode';
import {
  SLOT_ORDER,
  isDerivedTask,
  type AttendanceEntry,
  type Plan,
  type Slot,
  type TaskDerive,
  type WeekdayKey,
} from './types';

export const WEEK_START: WeekdayKey = 'mon';
const WEEK_ORDER: readonly WeekdayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export interface WeeklyAssignment {
  readonly day: number;
  readonly taskId: string;
  readonly index: number;
  readonly staffId: string;
}

export interface WeekColumn {
  /** 月の外なら null。 */
  readonly day: number | null;
  readonly weekday: WeekdayKey;
}

export interface WeekRow {
  readonly taskId: string;
  readonly name: string;
  readonly slot: Slot;
  /** ほかの結果から決まる業務か。洗面のように人数が多い欄は詰めて並べる。 */
  readonly derive: TaskDerive;
  /**
   * 列ごとの担当者名。何人目の順。
   * null はその日に枠がない（休業日・対象外の曜日）。空文字は埋まらなかった枠。
   */
  readonly cells: readonly (readonly string[] | null)[];
  /**
   * cells と同じ並びで、その人のその日の勤務の記号（早・日・遅・看・日/F など）。
   * 出勤の欄を置かないので、名前の横に付けて誰が何時に来るかを読めるようにする。
   */
  readonly codes: readonly (readonly string[] | null)[];
}

/** 勤務の記号と、その記号の勤務時間（「早 7:30〜16:30」）。 */
export interface ShiftHours {
  readonly code: string;
  readonly hours: string;
}

/** 出勤の欄の1人ぶん。 */
export interface AttendanceCell {
  readonly name: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly status: AttendanceEntry['status'];
  readonly role: string;
}

/** 出勤の欄の1行。勤務区分（早番・日勤・遅番…）ごとに分ける。 */
export interface AttendanceRow {
  /** 'ABSENT' は予定はあったが当日いない人、'DRIVER' はドライバー。 */
  readonly kind: AttendanceGroup;
  readonly label: string;
  /** 月の外は null。 */
  readonly cells: readonly (readonly AttendanceCell[] | null)[];
}

export interface WeekSheet {
  readonly columns: readonly WeekColumn[];
  /** 誰が何時から来るか。勤務区分ごとの行。 */
  readonly attendance: readonly AttendanceRow[];
  readonly rows: readonly WeekRow[];
  /** その週の表に出てくる勤務の記号と時間。早く来る順。 */
  readonly hours: readonly ShiftHours[];
  /** 列ごとの備考。月の外は null、書いていない日は空文字。 */
  readonly notes: readonly (string | null)[];
}

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

function weekColumns(year: number, month: number): WeekColumn[][] {
  const last = daysInMonth(year, month);
  const lead = WEEK_ORDER.indexOf(weekdayOf(year, month, 1));
  const cells: (number | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: last }, (_, i) => i + 1),
  ];
  const weeks: WeekColumn[][] = [];
  for (let start = 0; start < cells.length; start += 7) {
    weeks.push(WEEK_ORDER.map((weekday, i) => ({ day: cells[start + i] ?? null, weekday })));
  }
  return weeks;
}

export type AttendanceGroup = ShiftKind | 'ABSENT' | 'DRIVER';

/**
 * 出勤の行の並び。早く来る区分から。ドライバーは送迎の担当なので介助の人と
 * 混ぜずに別の行にする。SSヘルプと当日いない人は下にまとめる。
 */
const ATTENDANCE_ORDER: readonly AttendanceGroup[] = [
  'EARLY', 'NURSE', 'DAY', 'AM_ONLY', 'PM_ONLY', 'LATE', 'DRIVER', 'FREE', 'SS_HELP', 'ABSENT',
];

export function attendanceGroup(entry: AttendanceEntry): AttendanceGroup {
  if (entry.status === 'absent') return 'ABSENT';
  return entry.driver ? 'DRIVER' : entry.kind;
}

const GROUP_LABELS: Partial<Record<AttendanceGroup, string>> = {
  ABSENT: '当日不在',
  DRIVER: 'ドライバー',
  // 勤務区分のフリー（F）は、業務の「午前フリー・午後フリー」と取り違えやすいので言い分ける。
  FREE: 'フリー勤務',
};

/** 名前の横に付ける勤務の記号。事業所の番号を落とした本体（「早」「日/F」など）。 */
export function shiftLabel(code: string): string {
  return shiftCodeBase(code);
}

/** 勤務時間を「7:30〜16:30」の形に。終業が無ければ始業だけ。 */
export function formatHours(startTime: string, endTime: string): string {
  if (startTime && endTime) return `${startTime}〜${endTime}`;
  return startTime;
}

/**
 * 業務割り振り表の出勤の欄に載せる人。ドライバーは送迎の担当を別に決めていて
 * 業務も持たないので、紙には出さない（行が増えるぶん字が小さくなって見にくい）。
 * 当日の配置の画面には残す。
 */
function sheetAttendance(plan: Plan, day: number): AttendanceEntry[] {
  return (plan.attendance.get(day) ?? []).filter((entry) => !entry.driver);
}

/** その週に1人でもいる区分だけ行にする。空の行が並ぶと紙が足りなくなる。 */
function buildAttendanceRows(plan: Plan, columns: readonly WeekColumn[]): AttendanceRow[] {
  const inWeek = columns.flatMap((c) => (c.day === null ? [] : sheetAttendance(plan, c.day)));
  const kinds = new Set(inWeek.map(attendanceGroup));
  return ATTENDANCE_ORDER.filter((kind) => kinds.has(kind)).map((kind) => ({
    kind,
    label: GROUP_LABELS[kind] ?? SHIFT_KIND_LABELS[kind as ShiftKind],
    cells: columns.map((column) => {
      if (column.day === null) return null;
      return sheetAttendance(plan, column.day)
        .filter((entry) => attendanceGroup(entry) === kind)
        .map((entry) => ({
          name: entry.name,
          startTime: entry.startTime,
          endTime: entry.endTime,
          status: entry.status,
          role: entry.role,
        }));
    }),
  }));
}

/** 結果に出てくる業務を、時間帯 → 設定の並び順で並べる。 */
function orderedTaskIds(plan: Plan, assignments: readonly WeeklyAssignment[]): string[] {
  const present = new Set(assignments.map((a) => a.taskId));
  const known = plan.taskOrder.filter((id) => present.has(id));
  const unknown = [...present].filter((id) => !plan.tasksById.has(id)).sort();
  const slotRank = (id: string): number => SLOT_ORDER.indexOf(plan.tasksById.get(id)?.slot ?? 'PM');
  return [...known, ...unknown]
    .map((id, order) => ({ id, order }))
    .sort((a, b) => slotRank(a.id) - slotRank(b.id) || a.order - b.order)
    .map((entry) => entry.id);
}

export function buildWeeklySheets(
  plan: Plan,
  assignments: readonly WeeklyAssignment[],
  notes: ReadonlyMap<number, string> = new Map(),
): WeekSheet[] {
  // 朝の連絡帳・洗面・フリー・夕方清掃は、割り振りの結果からその場で起こす。
  // 古い結果に残っているそれらの割り当て（以前は割り振っていたフリーなど）は使わない。
  const assigned = assignments.filter((a) => {
    const task = plan.tasksById.get(a.taskId);
    return !task || !isDerivedTask(task);
  });
  const all = [...assigned, ...deriveAssignments(plan, assigned)];
  const entryOf = (day: number, staffId: string): AttendanceEntry | undefined =>
    (plan.attendance.get(day) ?? []).find((e) => e.staffId === staffId);
  const byCell = new Map<string, WeeklyAssignment[]>();
  for (const a of all) {
    const key = `${a.taskId}#${a.day}`;
    byCell.set(key, [...(byCell.get(key) ?? []), a]);
  }

  const taskIds = orderedTaskIds(plan, all);

  return weekColumns(plan.year, plan.month).map((columns) => {
    const seatsOf = (taskId: string, day: number | null): WeeklyAssignment[] | null => {
      if (day === null) return null;
      const seats = byCell.get(`${taskId}#${day}`);
      return seats ? [...seats].sort((a, b) => a.index - b.index) : null;
    };
    const rows = taskIds.map((taskId) => {
      const task = plan.tasksById.get(taskId);
      return {
        taskId,
        name: task?.name ?? taskId,
        slot: task?.slot ?? 'PM',
        derive: task?.derive ?? '',
        cells: columns.map((column) => seatsOf(taskId, column.day)
          ?.map((a) => (a.staffId ? plan.staffNames.get(a.staffId) ?? a.staffId : '')) ?? null),
        codes: columns.map((column) => seatsOf(taskId, column.day)
          ?.map((a) => (a.staffId && column.day !== null ? shiftLabel(entryOf(column.day, a.staffId)?.code ?? '') : '')) ?? null),
      };
    });

    // 表に出てくる人の勤務の記号と時間を、見出しの下に一覧で出す。
    const hours = new Map<string, { hours: string; start: string }>();
    for (const column of columns) {
      if (column.day === null) continue;
      for (const a of all) {
        if (a.day !== column.day || !a.staffId) continue;
        const entry = entryOf(column.day, a.staffId);
        if (!entry || !entry.startTime) continue;
        const code = shiftLabel(entry.code);
        if (!hours.has(code)) hours.set(code, { hours: formatHours(entry.startTime, entry.endTime), start: entry.startTime });
      }
    }
    const minutes = (time: string): number => {
      const [h, m] = time.split(':').map(Number);
      return (h ?? 0) * 60 + (m ?? 0);
    };

    return {
      columns,
      attendance: buildAttendanceRows(plan, columns),
      rows,
      hours: [...hours.entries()]
        .sort((a, b) => minutes(a[1].start) - minutes(b[1].start) || (a[0] < b[0] ? -1 : 1))
        .map(([code, value]) => ({ code, hours: value.hours })),
      notes: columns.map((column) => (column.day === null ? null : notes.get(column.day) ?? '')),
    };
  });
}
