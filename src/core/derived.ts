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
import { freeHalves } from './shiftCode';
import { SLOT, type Plan, type Slot, type Task } from './types';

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

/**
 * その時間帯がフリー（F）の人。業務は割り振らないが、洗面や午前・午後フリーには入る。
 * 1日フリーの人も、日/F の午後も。昼と夕方には入れない。
 */
function freeStaff(day: number, slot: Slot, plan: Plan): string[] {
  const half = slot === SLOT.MORNING || slot === SLOT.AM ? 'am' : slot === SLOT.PM ? 'pm' : null;
  if (!half) return [];
  return (plan.attendance.get(day) ?? [])
    .filter((entry) => entry.status !== 'absent' && !entry.driver && freeHalves(entry.code)[half])
    .map((entry) => entry.staffId);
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
  const busy = new Set(taken
    .filter((a) => a.day === day && a.staffId && plan.tasksById.get(a.taskId)?.slot === task.slot)
    .map((a) => a.staffId));
  const here = [
    ...presentStaff(plan.workingByDay.get(day) ?? [], day, task.slot, plan.presence),
    ...freeStaff(day, task.slot, plan),
  ];
  return [...new Set(here)]
    .filter((staffId) => !busy.has(staffId))
    .filter((staffId) => task.derive === 'free' || plan.capable.get(task.taskId)?.has(staffId) === true);
}

export function deriveAssignments(plan: Plan, assignments: readonly SeatAssignment[]): SeatAssignment[] {
  const derived: SeatAssignment[] = [];
  const push = (day: number, taskId: string, staffIds: readonly string[]): void => {
    staffIds.forEach((staffId, index) => derived.push({ day, taskId, index, staffId }));
  };

  // 「残り全員」は、ほかの決まり方の人が出そろってから数える。
  const rest = plan.derivedTasks.filter((t) => t.derive === 'rest' || t.derive === 'free');
  const others = plan.derivedTasks.filter((t) => t.derive !== 'rest' && t.derive !== 'free');

  for (const day of businessDays(plan)) {
    const weekday = weekdayOf(plan.year, plan.month, day);
    for (const task of others) {
      if (!taskAppliesTo(task.appliesTo, weekday)) continue;
      if (task.derive === 'fixed') push(day, task.taskId, fixedSeats(task, day, plan));
      else push(day, task.taskId, followSeats(task, day, assignments, plan));
    }
    for (const task of rest) {
      if (!taskAppliesTo(task.appliesTo, weekday)) continue;
      push(day, task.taskId, restSeats(task, day, [...assignments, ...derived], plan));
    }
  }
  return derived;
}
