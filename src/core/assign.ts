/**
 * 業務の振り分けエンジン。
 *
 * 確定済みの勤務日（誰がいつ出勤するか）を所与として、その枠の中で
 * 時間帯ごとの業務・担当を公平に割り振る。
 *
 * ハード制約（絶対に破らない）:
 *   - その時間帯に現場にいない人には割り当てない（1日フリー・午後フリーを含む）
 *   - 担当できない業務は割り当てない（職種の初期値 + 個人ごとの設定）
 *   - 同じ時間帯に1人が持てる業務は1つだけ
 *   - 同じ exclusiveGroup の業務を、同じ人が同じ日に持たない
 *
 * ソフト制約（コスト関数で最小化）:
 *   - 総負担の偏り / 業務ごとの回数の偏り / 担当してほしい人の優先順 / 学習ルール
 *
 * 設計上の制約: 同じ入力 + 同じ設定 + 同じ seed なら必ず同じ結果になること。
 * これがないと「修正を学習した効果」を検証できない。
 */

import { weightOf } from './difficulty';
import {
  RULE_TYPE,
  isSpareSeat,
  type Assignment,
  type DayPresence,
  type AssignSettings,
  type LearnedRule,
  type Plan,
  type Slot,
  type SlotRequest,
  type Task,
  type WeekdayKey,
} from './types';

interface Load {
  total: number;
  byTask: Map<string, number>;
}

/**
 * その業務を担当できる人か。
 * 判断はすべて Plan.capable に集約してある（職種の初期値 + 個人の設定）。
 */
export function isEligible(staffId: string, task: Task | undefined, plan: Plan): boolean {
  if (!task) return false;
  return plan.capable.get(task.taskId)?.has(staffId) === true;
}

/**
 * その時間帯に現場にいるか。
 * 「出勤している」では足りない。1日フリー（F）も、午後フリー（日/F）も
 * 勤務表では出勤の行に並ぶが、その半日に業務は載せられない。
 */
export function isPresent(staffId: string, day: number, slot: Slot, plan: Plan): boolean {
  const here = plan.presence.get(staffId)?.get(day);
  return here ? presentInSlot(here, slot) : false;
}

/** その在所で、その時間帯に現場にいるか。朝は午前、夕方は午後の在所で決める。 */
export function presentInSlot(here: DayPresence, slot: Slot): boolean {
  if (slot === 'AM' || slot === 'MORNING') return here.am;
  if (slot === 'PM' || slot === 'EVENING') return here.pm;
  return here.noon;
}

/**
 * 「担当してほしい人」の優先順の何番目か。小さいほど望ましい。
 * 当てはまらない人は末尾扱いにする（禁止ではない。いなければ回ってくる）。
 */
export function preferenceTier(staffId: string, task: Task, day: number, plan: Plan): number {
  if (task.preferOrder.length === 0) return 0;
  const here = plan.presence.get(staffId)?.get(day);
  const job = plan.staffJob.get(staffId) ?? '';

  for (let i = 0; i < task.preferOrder.length; i += 1) {
    const token = task.preferOrder[i] as string;
    if (token.startsWith('job:') && token.slice(4) === job) return i;
    if (token.startsWith('kind:') && here && token.slice(5) === here.kind) return i;
    if (token === 'amOnly' && here?.amOnly === true) return i;
    if (token === 'pmOnly' && here && here.pm && !here.am) return i;
  }
  return task.preferOrder.length;
}

/** その業務がその曜日に発生するか。 */
export function taskAppliesTo(appliesTo: string, weekday: WeekdayKey): boolean {
  if (!appliesTo || appliesTo === 'all') return true;
  if (appliesTo === 'weekday') return weekday !== 'sat' && weekday !== 'sun';
  if (appliesTo === 'weekend') return weekday === 'sat' || weekday === 'sun';
  return appliesTo.split(',').map((s) => s.trim()).includes(weekday);
}

/**
 * その日の他の割り当てとぶつかるか。
 *
 * 原則は「同じ時間帯に1人が持てる業務は1つ」。体操のように短く済む業務だけ
 * allowSameSlot で例外にし、それでも組ませたくない相手は avoidWith に書く。
 */
function conflictsWith(task: Task, otherTask: Task): boolean {
  if (otherTask.taskId === task.taskId) return true;
  if (task.avoidWith.includes(otherTask.taskId)) return true;
  if (otherTask.avoidWith.includes(task.taskId)) return true;
  if (task.exclusiveGroup && otherTask.exclusiveGroup === task.exclusiveGroup) return true;
  return otherTask.slot === task.slot && !task.allowSameSlot && !otherTask.allowSameSlot;
}

/** その人の同じ日の割り当てのうち、この枠とぶつかるものの位置。 */
function conflictingIndices(
  staffId: string,
  slot: { day: number; taskId: string },
  assignments: readonly Assignment[],
  plan: Plan,
  excludeIndex: number,
): number[] {
  const task = plan.tasksById.get(slot.taskId);
  if (!task) return [];
  const found: number[] = [];
  for (let k = 0; k < assignments.length; k += 1) {
    if (k === excludeIndex) continue;
    const other = assignments[k];
    if (!other || other.staffId !== staffId || other.day !== slot.day) continue;
    const otherTask = plan.tasksById.get(other.taskId);
    if (otherTask && conflictsWith(task, otherTask)) found.push(k);
  }
  return found;
}

function hasConflict(
  staffId: string,
  slot: { day: number; taskId: string },
  assignments: readonly Assignment[],
  plan: Plan,
  excludeIndex: number,
): boolean {
  if (!plan.tasksById.has(slot.taskId)) return true;
  return conflictingIndices(staffId, slot, assignments, plan, excludeIndex).length > 0;
}

/** その人がその日その時間帯に、もう何か持っているか。掛け持ちの判定に使う。 */
export function isBusyInSlot(
  staffId: string,
  day: number,
  slot: Slot,
  assignments: readonly Assignment[],
  plan: Plan,
  excludeIndex: number,
): boolean {
  for (let k = 0; k < assignments.length; k += 1) {
    if (k === excludeIndex) continue;
    const other = assignments[k];
    if (!other || other.staffId !== staffId || other.day !== day) continue;
    if (plan.tasksById.get(other.taskId)?.slot === slot) return true;
  }
  return false;
}

/** ハード制約をすべて満たすか。 */
export function canAssign(
  staffId: string,
  slot: { day: number; taskId: string },
  assignments: readonly Assignment[],
  plan: Plan,
  excludeIndex: number,
): boolean {
  const task = plan.tasksById.get(slot.taskId);
  if (!task) return false;
  if (!isPresent(staffId, slot.day, task.slot, plan)) return false;
  if (!isEligible(staffId, task, plan)) return false;
  if (hasConflict(staffId, slot, assignments, plan, excludeIndex)) return false;
  return true;
}

/**
 * 公平さは週ごとに測る（月曜始まり。週ごとの表と同じ区切り）。
 * 月全体でそろえると、ある週は同じ人に入浴が続き、別の週にまとめて外れる、
 * ということが起きる。現場は週の表で見るので、週の中でそろえる。
 */
export function weekOfDay(plan: Pick<Plan, 'year' | 'month'>, day: number): number {
  const first = new Date(plan.year, plan.month - 1, 1).getDay();
  const lead = (first + 6) % 7; // 月曜を 0 として、1日が何日目か
  return Math.floor((day - 1 + lead) / 7);
}

/** 月全体の負担を数えるときの「週」の番号。 */
const WHOLE_MONTH = -1;

/**
 * 月全体のそろい具合をどれだけ効かせるか（週の何倍か）。週でそろえたうえで、
 * 毎週の「1回多い人」が同じ人に重ならないよう、月でも弱めにそろえる。
 */
const MONTH_SHARE = 0.7;

/** 負担を数える単位。人 × 週（WHOLE_MONTH なら月全体）。 */
function loadKey(staffId: string, week: number): string {
  return `${staffId}#${week}`;
}

function initLoad(): Map<string, Load> {
  return new Map<string, Load>();
}

function loadOf(load: Map<string, Load>, staffId: string, week: number): Load {
  const key = loadKey(staffId, week);
  let entry = load.get(key);
  if (!entry) {
    entry = { total: 0, byTask: new Map() };
    load.set(key, entry);
  }
  return entry;
}

interface WeekIndex {
  /** 人 × 週 の出勤日数。 */
  readonly workdays: ReadonlyMap<string, number>;
  /** 週ごとの、その週に出勤している人。 */
  readonly staff: ReadonlyMap<number, readonly string[]>;
  /** 週ごとの、業務ごとに担当できる人（その週に出勤している人の中で）。 */
  readonly eligible: ReadonlyMap<number, ReadonlyMap<string, readonly string[]>>;
}

/** 局所改善でコストを何千回も測るので、週の区切りは Plan ごとに一度だけ数える。 */
const weekIndexCache = new WeakMap<Plan, WeekIndex>();

function weekIndex(plan: Plan): WeekIndex {
  const cached = weekIndexCache.get(plan);
  if (cached) return cached;
  const workdays = new Map<string, number>();
  const byWeek = new Map<number, Set<string>>();
  for (const [staffId, days] of plan.workingByStaff) {
    workdays.set(loadKey(staffId, WHOLE_MONTH), days.size);
    for (const day of days) {
      const week = weekOfDay(plan, day);
      workdays.set(loadKey(staffId, week), (workdays.get(loadKey(staffId, week)) ?? 0) + 1);
      const set = byWeek.get(week) ?? new Set<string>();
      set.add(staffId);
      byWeek.set(week, set);
    }
  }
  const staff = new Map([...byWeek].map(([week, set]) => [week, [...set].sort()]));
  staff.set(WHOLE_MONTH, [...plan.workingByStaff.keys()].sort());
  const eligible = new Map([...staff].map(([week, ids]) => [week, new Map(plan.tasks.map((task) =>
    [task.taskId, ids.filter((id) => isEligible(id, task, plan))]))]));
  const index = { workdays, staff, eligible };
  weekIndexCache.set(plan, index);
  return index;
}

/** その週の出勤日数。公平性はすべてこれで割った「1日あたり」で測る。 */
function workdaysOf(plan: Plan, staffId: string, week: number): number {
  return weekIndex(plan).workdays.get(loadKey(staffId, week)) ?? 0;
}

/** 学習ルールによる加点・減点。 */
function rulePenalty(
  staffId: string,
  slot: { taskId: string; weekday: WeekdayKey },
  rules: readonly LearnedRule[],
): number {
  let penalty = 0;
  for (const rule of rules) {
    if (rule.subject !== staffId) continue;
    if (rule.object && rule.object !== slot.taskId) continue;

    if (rule.type === RULE_TYPE.AVOID) penalty += rule.weight;
    else if (rule.type === RULE_TYPE.PREFER) penalty -= rule.weight;
    else if (rule.type === RULE_TYPE.DAY_AVOID && rule.scope === slot.weekday) penalty += rule.weight;
  }
  return penalty;
}

/**
 * 枠1つに対する候補者のコスト。小さいほど望ましい。
 *
 * 総負担も業務ごとの回数も、必ず出勤日数で割ってから比べる。
 * 生の回数で揃えると、出勤日数の少ない人ほど1日あたりの負担が重くなり、
 * 「均等に振り分ける」という目的と逆の結果になる。
 */
function candidateScore(
  staffId: string,
  slot: SlotRequest,
  load: Map<string, Load>,
  plan: Plan,
  settings: AssignSettings,
): number {
  const rates = (week: number): { total: number; task: number } => {
    const entry = load.get(loadKey(staffId, week));
    const workdays = workdaysOf(plan, staffId, week) || 1;
    return {
      total: (entry?.total ?? 0) / workdays,
      task: (entry?.byTask.get(slot.taskId) ?? 0) / workdays,
    };
  };
  const week = rates(weekOfDay(plan, slot.day));
  const month = rates(WHOLE_MONTH);
  const task = plan.tasksById.get(slot.taskId);
  const tier = task ? preferenceTier(staffId, task, slot.day, plan) : 0;

  return settings.weightFairnessTotal * (week.total + MONTH_SHARE * month.total)
    + settings.weightFairnessTask * (week.task + MONTH_SHARE * month.task)
    + settings.weightPreference * tier
    + settings.weightLearnedRule * rulePenalty(staffId, slot, plan.rules);
}

/** 候補を、いま出せる中で最も上の優先順の人だけに絞る。 */
function bestTierOnly(
  candidates: readonly string[],
  task: Task,
  day: number,
  plan: Plan,
): string[] {
  if (task.preferOrder.length === 0) return [...candidates];
  let best = Number.POSITIVE_INFINITY;
  for (const staffId of candidates) {
    const tier = preferenceTier(staffId, task, day, plan);
    if (tier < best) best = tier;
  }
  return candidates.filter((staffId) => preferenceTier(staffId, task, day, plan) === best);
}

/** その割り当ての優先順。入れ替えで順位を落とさないための判定に使う。 */
function tierOf(assignment: Assignment, plan: Plan, staffId: string): number {
  const task = plan.tasksById.get(assignment.taskId);
  if (!task || !staffId) return 0;
  return preferenceTier(staffId, task, assignment.day, plan);
}

/** 決定論的な擬似乱数。同じ seed なら同じ列を返す。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 貪欲時のタイブレーク。氏名順の偏りを避けつつ決定論を保つ。 */
function tieBreak(seed: number, slotIndex: number, staffId: string): number {
  let h = seed ^ slotIndex;
  for (let i = 0; i < staffId.length; i += 1) {
    h = Math.imul(h ^ staffId.charCodeAt(i), 0x01000193) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

function variance(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / values.length;
}

/** 全体コスト。局所改善の受理判定に使う。 */
export function totalCost(
  assignments: readonly Assignment[],
  plan: Plan,
  settings: AssignSettings,
): number {
  const load = initLoad();
  let rulePart = 0;
  let preferencePart = 0;

  for (const a of assignments) {
    if (!a.staffId || !plan.workingByStaff.has(a.staffId)) continue;
    const task = plan.tasksById.get(a.taskId);
    for (const week of [weekOfDay(plan, a.day), WHOLE_MONTH]) {
      const entry = loadOf(load, a.staffId, week);
      entry.total += task ? weightOf(task.difficulty) : 1;
      entry.byTask.set(a.taskId, (entry.byTask.get(a.taskId) ?? 0) + 1);
    }
    rulePart += rulePenalty(a.staffId, { taskId: a.taskId, weekday: a.weekday }, plan.rules);
    if (task) preferencePart += preferenceTier(a.staffId, task, a.day, plan);
  }

  // 週ごとに、その週に来ている人の「1日あたり負担」と、業務ごとの
  // 「1日あたり回数」のばらつきを測って足す。担当できない人の 0 回は混ぜない。
  let totalVariance = 0;
  let taskVariance = 0;
  const index = weekIndex(plan);
  for (const [week, staffIds] of index.staff) {
    const rate = (id: string, pick: (entry: Load) => number): number => {
      const entry = load.get(loadKey(id, week));
      return (entry ? pick(entry) : 0) / (workdaysOf(plan, id, week) || 1);
    };
    // 月全体は弱めに（MONTH_SHARE）。週の数で足し上がる週のぶんとつり合うよう、週の数を掛ける。
    const share = week === WHOLE_MONTH ? MONTH_SHARE * Math.max(1, index.staff.size - 1) : 1;
    totalVariance += share * variance(staffIds.map((id) => rate(id, (e) => e.total)));
    for (const task of plan.tasks) {
      const eligible = index.eligible.get(week)?.get(task.taskId) ?? [];
      if (eligible.length === 0) continue;
      taskVariance += share * variance(eligible.map((id) => rate(id, (e) => e.byTask.get(task.taskId) ?? 0)))
        * weightOf(task.difficulty);
    }
  }

  // 未割り当ての枠は強く嫌う。
  const unfilled = assignments.filter((a) => !a.staffId).length;

  // 掛け持ちも数える。局所改善が「分散が下がるから」と掛け持ちを
  // 増やしてしまうのを止めるため。
  const seen = new Set<string>();
  let doubled = 0;
  for (const a of assignments) {
    if (!a.staffId) continue;
    const taskSlot = plan.tasksById.get(a.taskId)?.slot;
    if (!taskSlot) continue;
    const key = `${a.staffId}#${a.day}#${taskSlot}`;
    if (seen.has(key)) doubled += 1;
    else seen.add(key);
  }

  return settings.weightFairnessTotal * totalVariance
    + settings.weightFairnessTask * taskVariance
    + settings.weightPreference * preferencePart
    + settings.weightPreference * doubled
    + settings.weightLearnedRule * rulePart
    + unfilled * 1000;
}

/**
 * 埋まらなかった枠を、1人の入れ替えで埋める。
 *
 * 貪欲は「担当できる人が少ない順」に当てるので、連絡帳のように書ける人が多い
 * 業務は後回しになる。その間に、連絡帳を書ける人が手作業などに取られると、
 * 人は足りているのに連絡帳だけが空く（看護師はバイタル、リーダーは連絡帳を持てない）。
 * そこで、空いた枠に入れる人の「ぶつかる割り当て」をほかの空いている人へ渡せるなら渡す。
 */
function repairUnfilled(result: Assignment[], plan: Plan): void {
  for (let i = 0; i < result.length; i += 1) {
    const slot = result[i] as Assignment;
    const task = plan.tasksById.get(slot.taskId);
    if (slot.staffId || !task) continue;
    const working = plan.workingByDay.get(slot.day) ?? [];

    working.some((staffId) => {
      if (!isPresent(staffId, slot.day, task.slot, plan) || !isEligible(staffId, task, plan)) return false;
      const blocking = conflictingIndices(staffId, slot, result, plan, i);
      if (blocking.length !== 1) return false;
      const k = blocking[0] as number;
      const other = result[k] as Assignment;

      return working.some((substitute) => {
        if (substitute === staffId) return false;
        const trial = [...result];
        trial[k] = { ...other, staffId: substitute };
        trial[i] = { ...slot, staffId };
        if (!canAssign(substitute, other, trial, plan, k) || !canAssign(staffId, slot, trial, plan, i)) return false;
        result[k] = trial[k] as Assignment;
        result[i] = trial[i] as Assignment;
        return true;
      });
    });
  }
}

/** 貪欲割り当て。各枠でその時点の負担が最も軽い候補を選ぶ。 */
function greedyAssign(plan: Plan, settings: AssignSettings, seed: number): Assignment[] {
  const load = initLoad();
  const result: Assignment[] = [];
  // 最低人数を超える枠（手作業の2人目・フリーなど）は plan.slots の最後に並ぶ。
  // その手前で穴埋めをして、決まった枠の空きを先に埋め切る。
  const firstSpare = plan.slots.findIndex((slot) => isSpareSeat(plan.tasksById.get(slot.taskId), slot.index));
  const repairAt = firstSpare === -1 ? plan.slots.length : firstSpare;

  plan.slots.forEach((slot, slotIndex) => {
    if (slotIndex === repairAt) repairUnfilled(result, plan);
    // 未確定の枠も先に置く。hasConflict が走査できるようにするため。
    result.push({
      day: slot.day, taskId: slot.taskId, index: slot.index, staffId: '', weekday: slot.weekday,
    });
    const here = result.length - 1;

    const allowed = (plan.workingByDay.get(slot.day) ?? []).filter(
      (staffId) => canAssign(staffId, slot, result, plan, here),
    );
    if (allowed.length === 0) return;

    // 優先順は公平さより先に効かせる。「昼担当は看護師か午前だけの人、
    // いなければ遅番」という決め方は、上の順位の人がいる限り下へ降りない。
    // 公平さは同じ順位の中だけで効かせる。
    const task = plan.tasksById.get(slot.taskId);
    let candidates = task ? bestTierOnly(allowed, task, slot.day, plan) : allowed;

    // 掛け持ちを許した業務（体操）は、空いている人がいる限りその人に回す。
    // 掛け持ちは最後の手段で、公平さの都合で先に選ばれてはいけない。
    if (task?.allowSameSlot) {
      const free = candidates.filter(
        (staffId) => !isBusyInSlot(staffId, slot.day, task.slot, result, plan, here),
      );
      if (free.length > 0) candidates = free;
    }

    let bestStaff = '';
    let bestScore = Number.POSITIVE_INFINITY;
    for (const staffId of candidates) {
      const score = candidateScore(staffId, slot, load, plan, settings)
        + tieBreak(seed, slotIndex, staffId) * 0.0001;
      if (score < bestScore) {
        bestScore = score;
        bestStaff = staffId;
      }
    }

    for (const week of [weekOfDay(plan, slot.day), WHOLE_MONTH]) {
      const entry = loadOf(load, bestStaff, week);
      entry.total += slot.weight;
      entry.byTask.set(slot.taskId, (entry.byTask.get(slot.taskId) ?? 0) + 1);
    }
    result[here] = {
      day: slot.day, taskId: slot.taskId, index: slot.index, staffId: bestStaff, weekday: slot.weekday,
    };
  });
  if (repairAt === plan.slots.length) repairUnfilled(result, plan);

  return result;
}

/**
 * 局所改善。2つの割り当ての担当者を入れ替えてコストが下がるなら採用する。
 * 決定論的な擬似乱数で候補を選ぶので、seed が同じなら結果も同じ。
 */
function improve(
  assignments: readonly Assignment[],
  plan: Plan,
  settings: AssignSettings,
  seed: number,
): Assignment[] {
  let current = [...assignments];
  let currentCost = totalCost(current, plan, settings);
  const rng = mulberry32(seed);
  const n = current.length;
  if (n < 2) return current;

  for (let pass = 0; pass < settings.improvementPasses; pass += 1) {
    const i = Math.floor(rng() * n);
    const j = Math.floor(rng() * n);
    if (i === j) continue;

    const a = current[i] as Assignment;
    const b = current[j] as Assignment;
    if (!a.staffId || !b.staffId || a.staffId === b.staffId) continue;
    if (!canAssign(b.staffId, a, current, plan, i)) continue;
    if (!canAssign(a.staffId, b, current, plan, j)) continue;

    // 公平さのために優先順を下げない。ここを許すと「看護師がいるのに
    // 別の人が昼担当」という入れ替えが、分散を下げる名目で通ってしまう。
    const before = tierOf(a, plan, a.staffId) + tierOf(b, plan, b.staffId);
    const after = tierOf(a, plan, b.staffId) + tierOf(b, plan, a.staffId);
    if (after > before) continue;

    const candidate = [...current];
    candidate[i] = { ...a, staffId: b.staffId };
    candidate[j] = { ...b, staffId: a.staffId };

    const candidateCost = totalCost(candidate, plan, settings);
    if (candidateCost < currentCost - 1e-9) {
      current = candidate;
      currentCost = candidateCost;
    }
  }

  return current;
}

/** 掛け持ちで入ってよいか。ぶつかる相手が「同じ時間帯のほかの業務」だけなら入れる。 */
function canShare(
  staffId: string,
  seat: Assignment,
  assignments: readonly Assignment[],
  plan: Plan,
  excludeIndex: number,
): boolean {
  const task = plan.tasksById.get(seat.taskId);
  if (!task) return false;
  if (!isPresent(staffId, seat.day, task.slot, plan) || !isEligible(staffId, task, plan)) return false;
  return conflictingIndices(staffId, seat, assignments, plan, excludeIndex).every((k) => {
    const other = plan.tasksById.get((assignments[k] as Assignment).taskId);
    return other !== undefined
      && other.slot === task.slot
      && other.taskId !== task.taskId
      && !task.avoidWith.includes(other.taskId)
      && !other.avoidWith.includes(task.taskId)
      && !(task.exclusiveGroup && other.exclusiveGroup === task.exclusiveGroup);
  });
}

/**
 * 埋まらなかった枠の後始末。
 *
 * 人数の見積もり（plan.ts の fitHeadcounts）は人数と担当できるかだけを見るので、
 * 「連絡帳とリーダーは同じ人にしない」のような同じ日の決まりで、実際には
 * 入れる人が残らない枠ができる。そのまま「空き」で出すと、現場では人が
 * 足りないのか割り振りの都合なのか分からない。そこで:
 *   - 最低人数を超える枠（手作業の2人目、フリー）は、埋まらなければ立てない
 *   - 最低人数の枠が埋まらず、掛け持ちを許した業務（手作業）なら、同じ時間帯の
 *     ほかの業務の人に兼任してもらう
 * それでも埋まらない枠だけが「空き」で残る。
 */
function settleShortSeats(assignments: readonly Assignment[], plan: Plan): Assignment[] {
  const result = [...assignments];
  const groups = new Map<string, number[]>();
  result.forEach((a, i) => {
    const key = `${a.day}#${a.taskId}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });

  const drop = new Set<number>();
  for (const indices of groups.values()) {
    const task = plan.tasksById.get((result[indices[0] as number] as Assignment).taskId);
    if (!task) continue;
    const empty = indices.filter((i) => !(result[i] as Assignment).staffId);
    let filled = indices.length - empty.length;

    for (const i of empty) {
      const seat = result[i] as Assignment;
      if (filled >= task.minHeadcount) {
        drop.add(i);
        continue;
      }
      if (!task.shareWhenShort) continue;
      const helper = (plan.workingByDay.get(seat.day) ?? [])
        .filter((staffId) => canShare(staffId, seat, result, plan, i))
        .sort((a, b) => sameDayLoad(result, a, seat.day) - sameDayLoad(result, b, seat.day) || (a < b ? -1 : 1))[0];
      if (!helper) continue;
      result[i] = { ...seat, staffId: helper };
      filled += 1;
    }
  }
  return result.filter((_, i) => !drop.has(i));
}

/** その人がその日に持っている業務の数。掛け持ちを頼む人は、手の空いている人から。 */
function sameDayLoad(assignments: readonly Assignment[], staffId: string, day: number): number {
  return assignments.filter((a) => a.staffId === staffId && a.day === day).length;
}

export interface AssignResult {
  readonly assignments: readonly Assignment[];
  readonly cost: number;
  readonly seed: number;
}

/** 振り分けを実行する。保存はしない（呼び出し側の仕事）。 */
export function runAssignment(plan: Plan, settings: AssignSettings, seed: number): AssignResult {
  const greedy = greedyAssign(plan, settings, seed);
  const improved = improve(greedy, plan, settings, seed);
  const kept = settleShortSeats(improved, plan);
  return {
    assignments: kept,
    cost: Math.round(totalCost(kept, plan, settings) * 1000) / 1000,
    seed,
  };
}
