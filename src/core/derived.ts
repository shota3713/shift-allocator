/**
 * ほかの結果から決まる業務の担当を起こす。
 *
 * 朝の連絡帳（その日の連絡帳係）・洗面（朝にいて何も持たない人全員）・
 * 夕方清掃（決まった人）は、公平さで選ぶものではない。割り振りの計算に乗せると
 * 「公平にするために別の人へ回す」ことが起きるので、計算の外で決める。
 *
 * 保存はしない。手修正で連絡帳係を替えたら朝の連絡帳もついて来るように、
 * 表を出すたびに割り振りの結果から起こし直す。
 */

import { taskAppliesTo } from './assign';
import { presentStaff, weekdayOf } from './plan';
import { SLOT, type AttendanceEntry, type Plan, type Slot, type Task } from './types';

export interface SeatAssignment {
  readonly day: number;
  readonly taskId: string;
  readonly index: number;
  readonly staffId: string;
}

function businessDays(plan: Plan): number[] {
  return [...plan.workingByDay.keys()].sort((a, b) => a - b);
}

/** 'follow:A,B' の元の業務。 */
export function followSources(task: Pick<Task, 'derive'>): string[] {
  if (!task.derive.startsWith('follow:')) return [];
  return task.derive.slice('follow:'.length).split(',').map((id) => id.trim()).filter(Boolean);
}

function followSeats(task: Task, day: number, assignments: readonly SeatAssignment[], plan: Plan): string[] {
  return followSources(task)
    .filter((source) => plan.tasksById.has(source))
    .map((source) => {
      const first = assignments
        .filter((a) => a.day === day && a.taskId === source)
        .sort((a, b) => a.index - b.index)[0];
      return first?.staffId ?? '';
    })
    // 元の業務がその日に無ければ（曜日の対象外など）、その人ぶんは出さない。
    .filter((staffId, _, all) => staffId !== '' || all.length === 1);
}

/**
 * 決まった人が来ている日だけ枠を出す。清掃だけの勤務（現場ではない）でも来ていれば入る。
 * 担当が未設定なら空きの枠を出して、設定を促す。
 */
function fixedSeats(task: Task, day: number, plan: Plan): string[] {
  if (!task.fixedStaffId) return [''];
  const here = (plan.attendance.get(day) ?? [])
    .some((e) => e.staffId === task.fixedStaffId && e.status !== 'absent');
  return here ? [task.fixedStaffId] : [];
}

function halfOf(slot: Slot): 'am' | 'pm' | null {
  return slot === SLOT.MORNING || slot === SLOT.AM ? 'am' : slot === SLOT.PM ? 'pm' : null;
}

function isFreeHalf(entry: AttendanceEntry, half: 'am' | 'pm'): boolean {
  return half === 'am' ? entry.freeAm === true : entry.freePm === true;
}

/**
 * その時間帯がフリーの人（勤務表の F か、設定の「いつもフリー」）。業務は割り振らないが、
 * 洗面や午前・午後フリーには入る。日/F の午後も。昼と夕方には入れない。
 */
function freeStaff(day: number, slot: Slot, plan: Plan): string[] {
  const half = halfOf(slot);
  if (!half) return [];
  return (plan.attendance.get(day) ?? [])
    .filter((entry) => entry.status !== 'absent' && !entry.driver && isFreeHalf(entry, half))
    .map((entry) => entry.staffId);
}

/** 業務が無くてもフリーの欄に出さない人。ただしその半日がフリー（F・いつもフリー）なら出す。 */
function hiddenFromFree(day: number, half: 'am' | 'pm' | 'both', plan: Plan): Set<string> {
  return new Set((plan.attendance.get(day) ?? [])
    .filter((entry) => entry.hideFromFree === true)
    .filter((entry) => half === 'both'
      ? !(isFreeHalf(entry, 'am') && isFreeHalf(entry, 'pm'))
      : !isFreeHalf(entry, half))
    .map((entry) => entry.staffId));
}

/** その時間帯に何か業務を持っている人。 */
function busyIn(day: number, slot: Slot, taken: readonly SeatAssignment[], plan: Plan): Set<string> {
  return new Set(taken
    .filter((a) => a.day === day && a.staffId && plan.tasksById.get(a.taskId)?.slot === slot)
    .map((a) => a.staffId));
}

/** 午前にも午後にもいて（現場かフリー）、どちらにも業務を持っていない人全員（1日フリー）。 */
function freeDaySeats(day: number, taken: readonly SeatAssignment[], plan: Plan): string[] {
  const inHalf = (slot: Slot): Set<string> => new Set([
    ...presentStaff(plan.workingByDay.get(day) ?? [], day, slot, plan.presence),
    ...freeStaff(day, slot, plan),
  ]);
  const am = inHalf(SLOT.AM);
  const pm = inHalf(SLOT.PM);
  const busy = new Set([...busyIn(day, SLOT.AM, taken, plan), ...busyIn(day, SLOT.PM, taken, plan)]);
  const hidden = hiddenFromFree(day, 'both', plan);
  return [...am].filter((id) => pm.has(id) && !busy.has(id) && !hidden.has(id)).sort();
}

/**
 * その時間帯にいて、まだ何も持っていない人全員。
 * 'rest'（洗面）は担当できる人だけ、'free'（午前・午後フリー）は誰でも入る。
 */
function restSeats(
  task: Task,
  day: number,
  taken: readonly SeatAssignment[],
  plan: Plan,
): string[] {
  const busy = busyIn(day, task.slot, taken, plan);
  const here = [
    ...presentStaff(plan.workingByDay.get(day) ?? [], day, task.slot, plan.presence),
    ...freeStaff(day, task.slot, plan),
  ];
  const candidates = [...new Set(here)].filter((staffId) => !busy.has(staffId));
  if (task.derive !== 'free') {
    return candidates.filter((staffId) => plan.capable.get(task.taskId)?.has(staffId) === true);
  }
  // 1日フリーの欄に出た人は、午前・午後フリーには重ねて出さない。
  const wholeDay = new Set(taken
    .filter((a) => a.day === day && plan.tasksById.get(a.taskId)?.derive === 'freeDay')
    .map((a) => a.staffId));
  const half = halfOf(task.slot);
  const hidden = half ? hiddenFromFree(day, half, plan) : new Set<string>();
  return candidates.filter((staffId) => !wholeDay.has(staffId) && !hidden.has(staffId));
}

export function deriveAssignments(plan: Plan, assignments: readonly SeatAssignment[]): SeatAssignment[] {
  const derived: SeatAssignment[] = [];
  const push = (day: number, taskId: string, staffIds: readonly string[]): void => {
    staffIds.forEach((staffId, index) => derived.push({ day, taskId, index, staffId }));
  };

  // 「残り全員」は、ほかの決まり方の人が出そろってから数える。1日フリーはその前に決める。
  const isRest = (t: Task): boolean => t.derive === 'rest' || t.derive === 'free' || t.derive === 'freeDay';
  const wholeDay = plan.derivedTasks.filter((t) => t.derive === 'freeDay');
  const rest = plan.derivedTasks.filter((t) => t.derive === 'rest' || t.derive === 'free');
  const others = plan.derivedTasks.filter((t) => !isRest(t));

  for (const day of businessDays(plan)) {
    const weekday = weekdayOf(plan.year, plan.month, day);
    for (const task of others) {
      if (!taskAppliesTo(task.appliesTo, weekday)) continue;
      if (task.derive === 'fixed') push(day, task.taskId, fixedSeats(task, day, plan));
      else push(day, task.taskId, followSeats(task, day, assignments, plan));
    }
    for (const task of wholeDay) {
      if (!taskAppliesTo(task.appliesTo, weekday)) continue;
      push(day, task.taskId, freeDaySeats(day, [...assignments, ...derived], plan));
    }
    for (const task of rest) {
      if (!taskAppliesTo(task.appliesTo, weekday)) continue;
      push(day, task.taskId, restSeats(task, day, [...assignments, ...derived], plan));
    }
  }
  return derived;
}
