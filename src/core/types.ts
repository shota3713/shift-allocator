/**
 * 振り分けの領域モデル。
 *
 * 旧版は表計算の行オブジェクトをそのまま回していたが、ここでは型を先に置く。
 * 計算（assign / feasibility）は保存層を知らず、この型だけを受け取る。
 */

import type { DifficultyLevel } from './difficulty';
import type { Presence, ShiftKind } from './shiftCode';

/**
 * 時間帯。同じ時間帯に1人が持てる業務は1つだけ（体は1つしかない）。
 * 朝は午前の前の受け入れ、夕方は午後の後の片付け。どちらも午前・午後の
 * 業務とは時間が重ならないので、別の時間帯として持つ。
 */
export const SLOT = { MORNING: 'MORNING', AM: 'AM', NOON: 'NOON', PM: 'PM', EVENING: 'EVENING' } as const;
export type Slot = (typeof SLOT)[keyof typeof SLOT];

export const SLOT_LABELS: Record<Slot, string> = {
  MORNING: '朝', AM: '午前', NOON: '昼', PM: '午後', EVENING: '夕方',
};
export const SLOT_ORDER: readonly Slot[] = ['MORNING', 'AM', 'NOON', 'PM', 'EVENING'];

export const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

export const WEEKDAY_LABELS: Record<WeekdayKey, string> = {
  sun: '日', mon: '月', tue: '火', wed: '水', thu: '木', fri: '金', sat: '土',
};

export interface Staff {
  readonly staffId: string;
  readonly name: string;
  /** 表に出す短い名前（例: タロ）。空なら name を使う。 */
  readonly displayName?: string;
  readonly job: string;
  readonly active: boolean;
  readonly note: string;
  /**
   * いつもフリーにする半日（設定で選ぶ）。勤務表の区分が現場でも、出勤した日の
   * その半日には業務を割り振らず、フリーの欄に出す。空ならしない。
   */
  readonly freeMode?: StaffFreeMode;
  /**
   * 業務が無い半日でも、午前・午後・1日フリーの欄に出さない（看護師・管理者など）。
   * 勤務表で F の人と、いつもフリーにしている半日は、これに関係なく出す。
   */
  readonly hideFromFree?: boolean;
}

export type StaffFreeMode = '' | 'am' | 'pm' | 'day';

export const STAFF_FREE_MODE_LABELS: Record<StaffFreeMode, string> = {
  '': 'しない', am: '午前フリー', pm: '午後フリー', day: '1日フリー',
};

/** 表に出す名前。短縮名があればそちら。 */
export function displayNameOf(staff: Pick<Staff, 'name' | 'displayName'>): string {
  return staff.displayName?.trim() || staff.name;
}

/**
 * 勤務区分。
 *
 * 出勤かどうかだけでは足りない。「日/F」のように半日だけ現場にいる勤務が
 * あるので、午前・午後それぞれの在所を持つ。業務を割り振るのは work の半日だけ。
 */
export interface ShiftType {
  readonly code: string;
  readonly label: string;
  readonly isWorking: boolean;
  readonly hours: number;
  readonly aliases: readonly string[];
  readonly am: Presence;
  readonly pm: Presence;
  /** 始業時刻（'7:30' など）。空なら表に出さない。 */
  readonly startTime?: string;
  /** 終業時刻（'16:30' など）。空なら始業だけを出す。 */
  readonly endTime?: string;
}

/** 業務の適用対象。曜日指定はカンマ区切りの WeekdayKey。 */
export type AppliesTo = 'all' | 'weekday' | 'weekend' | string;

export interface Task {
  readonly taskId: string;
  readonly name: string;
  readonly slot: Slot;
  /** 難易度。5段階。計算に使う重みはここから引く（weightOf）。 */
  readonly difficulty: DifficultyLevel;
  readonly headcount: number;
  /**
   * 人が足りない日に、ここまでなら人数を減らしてよいという下限。
   * 例）午前に5人しかいない日は、リハ担当を2人から1人に落として
   * 風呂3・リハ1・看護1 にする。headcount と同じなら減らさない。
   * 0 なら、ほかの業務が埋まって人が余った日だけ立てる（午前フリー・午後フリー）。
   */
  readonly minHeadcount: number;
  /**
   * 同じ時間帯の他の業務と掛け持ちしてよいか。
   * 体操のように短く済む業務だけ true にする。空いている人が優先で、
   * いないときだけ掛け持ちになる。
   */
  readonly allowSameSlot: boolean;
  /** 同じ日に持たせたくない業務。掛け持ちを許した業務の例外を書く。 */
  readonly avoidWith: readonly string[];
  /** 担当可否の初期値に使う職種。個人の設定（skills）があればそちらが勝つ。 */
  readonly eligibleJob: readonly string[];
  /**
   * 担当してほしい人の優先順。前にあるものから順に当てる。
   * 'job:看護職員' / 'kind:LATE' / 'amOnly' / 'pmOnly' が書ける。
   * 例）昼担当は 看護師 → 午前だけの人 → 遅番。
   */
  readonly preferOrder: readonly string[];
  /** 同じ値を持つ業務は、同じ人が同じ日に兼任できない。 */
  readonly exclusiveGroup: string;
  readonly appliesTo: AppliesTo;
  readonly active: boolean;
  readonly note: string;
  /**
   * 割り振りの計算に乗せず、ほかの結果から決まる業務。空文字なら通常の業務。
   *   'follow:<taskId>' その日その業務の1人目と同じ人（朝の連絡帳 = その日の連絡帳係）。
   *                     カンマで並べると、それぞれの1人目（手作業 = レクリーダーと連絡帳係）
   *   'rest'            その時間帯に現場にいて、何も持っていない人全員（洗面）
   *   'free'            その時間帯に何も持っていない人全員。担当できる人の設定は見ない（午前・午後フリー）
   *   'freeDay'         午前も午後も何も持っていない人全員（1日フリー）。この人は午前・午後フリーには出さない
   *   'fixed'           fixedStaffId の人が出勤した日に、その人（夕方清掃）
   */
  readonly derive: TaskDerive;
  /** derive が 'fixed' のときの担当。実名はリポジトリに置かず、端末で選ぶ。 */
  readonly fixedStaffId: string;
  /**
   * 最低人数（minHeadcount）の枠さえ埋まらない日に、同じ時間帯のほかの業務の人が
   * 掛け持ちで入ってよいか。手作業のように「空きにするよりは兼任で回す」業務だけ true。
   * avoidWith の業務の人には乗せない。
   */
  readonly shareWhenShort: boolean;
  /**
   * 担当できる人が来ていれば、最低人数を超えても headcount まで必ず埋める（バイタルは
   * 看護師2人）。ほかの業務より先に当てるので、看護師が連絡帳などに取られない。
   * 担当できる人が足りない日だけ、来ている人数まで減らす。
   */
  readonly fillWhenCapable?: boolean;
}

export type TaskDerive = '' | 'rest' | 'free' | 'freeDay' | 'fixed' | `follow:${string}`;

export function isDerivedTask(task: Pick<Task, 'derive'>): boolean {
  return task.derive !== '';
}

/**
 * 最低人数を超える枠か（手作業の2人目・リハの2人目・フリー）。
 * 人が足りなければ立てない枠なので、ほかの業務の決まった枠より後に当てる。
 */
export function isSpareSeat(
  task: Pick<Task, 'minHeadcount' | 'fillWhenCapable'> | undefined,
  index: number,
): boolean {
  return task !== undefined && !task.fillWhenCapable && index >= task.minHeadcount;
}

export const RULE_TYPE = {
  AVOID: 'avoid',
  PREFER: 'prefer',
  DAY_AVOID: 'day_avoid',
} as const;
export type RuleType = (typeof RULE_TYPE)[keyof typeof RULE_TYPE];

/** 手修正から学んだ好み。ソフト制約としてコストに効く。 */
export interface LearnedRule {
  readonly ruleId: string;
  readonly type: RuleType;
  /** 対象の職員。 */
  readonly subject: string;
  /** 対象の業務。空なら全業務。 */
  readonly object: string;
  /** day_avoid のときの曜日。 */
  readonly scope: string;
  readonly weight: number;
  readonly evidenceCount: number;
  readonly enabled: boolean;
  readonly updatedAt: string;
}

/** 埋めるべき枠。headcount のぶんだけ index 違いで並ぶ。 */
export interface SlotRequest {
  readonly day: number;
  readonly weekday: WeekdayKey;
  readonly taskId: string;
  readonly slot: Slot;
  readonly index: number;
  readonly weight: number;
}

export interface Assignment {
  readonly day: number;
  readonly weekday: WeekdayKey;
  readonly taskId: string;
  /** 同じ業務に複数人必要なときの何人目か。0起点。 */
  readonly index: number;
  /** 埋まらなかった枠は空文字。 */
  readonly staffId: string;
}

/** 振り分けの前提一式。ここまで組めれば計算は純粋関数でできる。 */
export interface Plan {
  readonly periodKey: string;
  readonly year: number;
  readonly month: number;
  readonly slots: readonly SlotRequest[];
  readonly tasks: readonly Task[];
  readonly tasksById: ReadonlyMap<string, Task>;
  /** staffId → 出勤する日の集合。 */
  readonly workingByStaff: ReadonlyMap<string, ReadonlySet<number>>;
  /** 日 → その日出勤する staffId。 */
  readonly workingByDay: ReadonlyMap<number, readonly string[]>;
  readonly staffIds: readonly string[];
  readonly staffJob: ReadonlyMap<string, string>;
  /** staffId → 表に出す名前（短縮名があればそちら）。OJT・応援の人も入る。 */
  readonly staffNames: ReadonlyMap<string, string>;
  /** staffId → 日 → その日の在所。半日単位の可否はここだけで決まる。 */
  readonly presence: ReadonlyMap<string, ReadonlyMap<number, DayPresence>>;
  /**
   * taskId → 担当できる staffId。職種の初期値と個人の設定を合わせた結果。
   * ほかから決まる業務（derivedTasks）の分も入る。
   */
  readonly capable: ReadonlyMap<string, ReadonlySet<string>>;
  readonly rules: readonly LearnedRule[];
  /** ほかの結果から決まる業務（朝の連絡帳・洗面・夕方清掃）。slots には入らない。 */
  readonly derivedTasks: readonly Task[];
  /** 表に並べる業務の順。設定の並び順（割り振る業務と、ほかから決まる業務を混ぜた順）。 */
  readonly taskOrder: readonly string[];
  /**
   * 日 → その日に来ている人の一覧。フリー・清掃・SSヘルプの人も入る。
   * 「誰が何時から来るか」を表に出すためのもので、割り振りの可否は presence で決める。
   */
  readonly attendance: ReadonlyMap<number, readonly AttendanceEntry[]>;
}

/** ある日に来る（来る予定だった）人。 */
export interface AttendanceEntry {
  readonly staffId: string;
  readonly name: string;
  /** 当日の勤務区分コード。当日いなくなった人は予定のコード。 */
  readonly code: string;
  readonly kind: ShiftKind;
  readonly startTime: string;
  readonly endTime: string;
  /** ドライバー（職種か、送迎の区分）。出勤の欄で別の行にまとめる。 */
  readonly driver: boolean;
  /**
   * planned: 勤務表どおり / changed: 当日の配置で区分を変えた /
   * added: 予定になかったが当日来た / absent: 予定はあったが当日いない /
   * guest: OJT・応援
   */
  readonly status: 'planned' | 'changed' | 'added' | 'absent' | 'guest';
  /** OJT・応援の別。guest のときだけ。 */
  readonly role: string;
  /** 午前・午後がフリーか（勤務表の F か、いつもフリーの設定）。業務は割り振らない。 */
  readonly freeAm?: boolean;
  readonly freePm?: boolean;
  /** 業務が無くてもフリーの欄に出さない人（設定）。 */
  readonly hideFromFree?: boolean;
}

/** ある人のある日の在所。 */
export interface DayPresence {
  readonly code: string;
  readonly am: boolean;
  readonly noon: boolean;
  readonly pm: boolean;
  readonly kind: ShiftKind;
  /** 午前だけ現場にいる。昼担当の優先対象。 */
  readonly amOnly: boolean;
}

/**
 * コスト関数の重み。
 *
 * 業務別の重みを総負担より大きくしてあるのは、「リハ・入浴・レクが
 * それぞれ均等に回ること」が目的だから。実データ（22人・26営業日）では
 * この値でリーダー3業務の月間回数の最大差が 2/1/2 回に収まる。
 */
export interface AssignSettings {
  readonly weightFairnessTotal: number;
  readonly weightFairnessTask: number;
  readonly weightLearnedRule: number;
  /** 業務ごとの「担当してほしい人」の優先順をどれだけ効かせるか。 */
  readonly weightPreference: number;
  readonly improvementPasses: number;
}

export const DEFAULT_SETTINGS: AssignSettings = {
  weightFairnessTotal: 10.0,
  weightFairnessTask: 20.0,
  weightLearnedRule: 4.0,
  weightPreference: 8.0,
  improvementPasses: 5000,
};

/** 既定の seed。乱数を使わないのは、学習の効果を比較できるようにするため。 */
export const DEFAULT_SEED = 20260912;
