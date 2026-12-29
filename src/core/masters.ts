/**
 * マスタの初期値と、読み取り結果との差分。
 *
 * 名簿と勤務区分は手で作らせない。PDFから起こして、新しく出てきたものだけを
 * 「追加してよいか」と聞く。実名はリポジトリに持たず、端末の保存領域にだけ置く。
 */

import { normalizeName, normalizeText } from './resolve';
import type { DifficultyLevel } from './difficulty';
import { PRESENCE, readShiftCode, type Presence } from './shiftCode';
import { SLOT, type ShiftType, type Staff, type Task, type TaskDerive } from './types';
import type { ParsedShift } from '../pdf/types';

/** 休みと推定するコード。確認画面で変えられる。 */
const OFF_CODE_HINTS = ['休', '有給', '公休', '特休', '欠勤', '希望休', '有休', '代休', '欠'];

/**
 * 業務の初期値。
 *
 * 職種はあくまで初期値で、最終的な可否は「担当できる人」の設定で決める。
 * ドライバーをどの業務にも入れないのは、送迎の担当を別に決めているため。
 */
export function defaultTasks(careJobs: readonly string[]): Task[] {
  const care = [...careJobs];
  const nurse = '看護職員';
  const careAndNurse = [...care, nurse];
  const lead = 'LEAD';
  const row = (
    taskId: string,
    name: string,
    slot: Task['slot'],
    difficulty: DifficultyLevel,
    headcount: number,
    eligibleJob: readonly string[],
    options: {
      exclusiveGroup?: string;
      preferOrder?: readonly string[];
      minHeadcount?: number;
      allowSameSlot?: boolean;
      avoidWith?: readonly string[];
      derive?: TaskDerive;
      shareWhenShort?: boolean;
      fillWhenCapable?: boolean;
      note?: string;
    } = {},
  ): Task => ({
    taskId,
    name,
    slot,
    difficulty,
    headcount,
    minHeadcount: options.minHeadcount ?? headcount,
    allowSameSlot: options.allowSameSlot ?? false,
    avoidWith: [...(options.avoidWith ?? [])],
    eligibleJob: [...eligibleJob],
    preferOrder: [...(options.preferOrder ?? [])],
    exclusiveGroup: options.exclusiveGroup ?? '',
    appliesTo: 'all',
    active: true,
    note: options.note ?? '',
    derive: options.derive ?? '',
    fixedStaffId: '',
    shareWhenShort: options.shareWhenShort ?? false,
    fillWhenCapable: options.fillWhenCapable ?? false,
  });

  return [
    // 朝の受け入れ。食事と飲み物だけを割り振り、連絡帳はその日の連絡帳係、
    // 洗面はそれ以外の朝にいる人全員にする。
    row('MORNING_MEAL', '食事', SLOT.MORNING, 2, 1, careAndNurse),
    row('MORNING_DRINK', '飲み物', SLOT.MORNING, 2, 1, careAndNurse),
    row('MORNING_RENRAKU', '連絡帳（朝）', SLOT.MORNING, 1, 1, careAndNurse, {
      derive: 'follow:RENRAKU',
      note: 'その日の連絡帳係が入ります',
    }),
    row('MORNING_WASH', '洗面', SLOT.MORNING, 1, 1, careAndNurse, {
      derive: 'rest',
      note: '朝にいて、食事・飲み物・連絡帳・バイタルを持たない人全員が入ります（フリー勤務の人も入ります）',
    }),
    // バイタルは看護師2人。看護師が連絡帳係になると朝は朝の連絡帳に取られるので、
    // ほかの業務より先に看護師を当てる（fillWhenCapable）。
    row('MORNING_VITAL', 'BP（バイタル）', SLOT.MORNING, 2, 2, [nurse], {
      minHeadcount: 1,
      fillWhenCapable: true,
      note: '看護師が2人以上来ている日は2人、1人しか来ていない日は1人にします',
    }),
    // 午前は 風呂3（リーダー1＋2）・リハ2・看護1 の計6人。
    // 5人しかいない日はリハを1人に落として 風呂3・リハ1・看護1 にする。
    row('REHA_AM', 'リハ担当', SLOT.AM, 3, 2, care, {
      minHeadcount: 1,
      note: '午前に5人しかいない日は1人に減らします',
    }),
    row('NURSE_AM', '看護師', SLOT.AM, 2, 1, [nurse]),
    row('BATH', '入浴担当', SLOT.AM, 3, 2, care),
    row('BATH_LEAD', '入浴リーダー', SLOT.AM, 4, 1, care, { exclusiveGroup: lead }),
    // フリーは割り振らない。午前に業務の無い人が全員ここに並ぶ（フリー勤務の人も）。
    row('FREE_AM', '午前フリー', SLOT.AM, 1, 1, [], {
      derive: 'free',
      note: '午前に業務の無い人が全員入ります（フリー勤務の人も入ります）',
    }),
    // 午前も午後も業務の無い人は、午前・午後フリーではなくこちらにまとめる。
    row('FREE_DAY', '1日フリー', SLOT.AM, 1, 1, [], {
      derive: 'freeDay',
      note: '午前も午後も業務の無い人が全員入ります（この人は午前・午後フリーには出しません）',
    }),
    // 昼は看護師が優先。早番は最後。上の順の人が出払ってから下へ降りる。
    row('NOON', '昼担当', SLOT.NOON, 2, 3, careAndNurse, {
      preferOrder: [`job:${nurse}`, 'amOnly', 'kind:LATE', 'kind:EARLY'],
      note: '看護師 → 午前だけの人 → 遅番 → 早番 の順で当てます',
    }),
    row('RENRAKU', '連絡帳', SLOT.PM, 3, 1, careAndNurse, {
      exclusiveGroup: lead,
      note: '書ける人を「担当できる人」で絞ってください',
    }),
    row('REC_LEAD', 'レクリーダー', SLOT.PM, 4, 1, care, { exclusiveGroup: lead }),
    // 体操は短いので、午後に空いている人がいなければ掛け持ちにする。
    // ただし連絡帳とレクリーダーの人には乗せない。体操の人はそのままPMリハも持つ。
    row('TAISO', '体操', SLOT.PM, 2, 1, care, {
      allowSameSlot: true,
      avoidWith: ['RENRAKU', 'REC_LEAD'],
      note: '空いている人が優先。いなければ連絡帳・レク以外の人が兼任します。体操の人がPMリハも持ちます',
    }),
    row('REHA_PM', 'PMリハ', SLOT.PM, 3, 1, care, {
      derive: 'follow:TAISO',
      note: 'その日の体操の人が入ります',
    }),
    // 手作業はその日のレクリーダーと連絡帳係の2人が持つ。
    row('HANDWORK', '手作業', SLOT.PM, 2, 2, care, {
      derive: 'follow:REC_LEAD,RENRAKU',
      note: 'その日のレクリーダーと連絡帳の人が入ります',
    }),
    row('FREE_PM', '午後フリー', SLOT.PM, 1, 1, [], {
      derive: 'free',
      note: '午後に業務の無い人が全員入ります（日/F の人やフリー勤務の人も入ります）',
    }),
    row('EVENING_CLEAN', '夕方清掃', SLOT.EVENING, 1, 1, [], {
      derive: 'fixed',
      note: '決まった人が出勤した日に入ります。担当は業務の設定で選びます',
    }),
  ];
}

/**
 * あとから標準に加わった業務。古い保存データには一度だけ自動で足す（store/db.ts）。
 * 「まとめて足す」を押してもらう形では現場に届かなかったため。
 */
export const LATER_BUILT_INS: readonly string[] = [
  'MORNING_MEAL', 'MORNING_DRINK', 'MORNING_RENRAKU', 'MORNING_WASH', 'MORNING_VITAL',
  'FREE_AM', 'FREE_PM', 'EVENING_CLEAN', 'FREE_DAY',
];

/** 組み込みの業務の旧い名前。保存データがこの名前のままなら、いまの名前に直す。 */
export const RENAMED_BUILT_INS: Readonly<Record<string, readonly string[]>> = {
  MORNING_VITAL: ['バイタル'],
};

/** 休みを表す組み込みの区分。空欄はここに落ちる。 */
export function defaultShiftTypes(): ShiftType[] {
  return [{
    code: 'OFF',
    label: '休み',
    isWorking: false,
    hours: 0,
    aliases: ['休', '公休', ''],
    am: PRESENCE.OFF,
    pm: PRESENCE.OFF,
  }];
}

export interface NewStaffProposal {
  readonly name: string;
  readonly job: string;
  readonly team: string;
}

export interface JobChangeProposal {
  readonly staffId: string;
  readonly name: string;
  readonly from: string;
  readonly to: string;
}

export interface NewCodeProposal {
  readonly code: string;
  readonly count: number;
  /** 出勤とみなすかの初期値。人が確認して決める。 */
  readonly isWorking: boolean;
  /** 午前・午後それぞれの在所の初期値。 */
  readonly am: Presence;
  readonly pm: Presence;
  /** 初期値の根拠。読み解けなかったときはその旨を出す。 */
  readonly basis: string;
}

export interface MasterChanges {
  readonly newStaff: readonly NewStaffProposal[];
  readonly jobChanges: readonly JobChangeProposal[];
  readonly newCodes: readonly NewCodeProposal[];
}

/** 名簿・勤務区分に無いものを洗い出す。まだ書き込まない。 */
export function planMasterChanges(
  parsed: ParsedShift,
  staff: readonly Staff[],
  aliases: readonly { rawText: string; staffId: string }[],
  shiftTypes: readonly ShiftType[],
): MasterChanges {
  const byName = new Map<string, Staff>();
  for (const s of staff) byName.set(normalizeName(s.name), s);
  const aliasKeys = new Set(aliases.map((a) => normalizeName(a.rawText)));

  const newStaff: NewStaffProposal[] = [];
  const jobChanges: JobChangeProposal[] = [];
  for (const row of parsed.rows) {
    const key = normalizeName(row.name);
    if (!key) continue;
    const known = byName.get(key);
    if (!known && !aliasKeys.has(key)) {
      if (!newStaff.some((n) => normalizeName(n.name) === key)) {
        newStaff.push({ name: row.name, job: row.job, team: row.team });
      }
    } else if (known && row.job && known.job !== row.job) {
      jobChanges.push({ staffId: known.staffId, name: known.name, from: known.job, to: row.job });
    }
  }

  const knownCodes = new Set<string>();
  for (const t of shiftTypes) {
    knownCodes.add(normalizeText(t.code));
    for (const a of t.aliases) if (a) knownCodes.add(normalizeText(a));
  }

  const counts = new Map<string, number>();
  for (const row of parsed.rows) {
    for (const cell of row.cells) {
      const code = (cell.code ?? '').trim();
      if (code === '') continue;
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
  }

  const newCodes: NewCodeProposal[] = [...counts.entries()]
    .filter(([code]) => !knownCodes.has(normalizeText(code)))
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([code, count]) => {
      const looksOff = OFF_CODE_HINTS.some((hint) => code === hint || code.startsWith(hint));
      const meaning = readShiftCode(code);
      const am = looksOff ? PRESENCE.OFF : meaning.am;
      const pm = looksOff ? PRESENCE.OFF : meaning.pm;
      return {
        code,
        count,
        isWorking: am === PRESENCE.WORK || pm === PRESENCE.WORK,
        am,
        pm,
        basis: looksOff
          ? '休みを表す語で始まるため'
          : meaning.assumed
            ? `「${meaning.base}」の形が分からないので1日現場と仮定`
            : meaning.label,
      };
    });

  return { newStaff, jobChanges, newCodes };
}

/** 氏名から職員IDを作る。端末内で一意ならよい。 */
export function staffIdFor(name: string, existing: readonly Staff[]): string {
  const base = `st_${normalizeName(name).slice(0, 8)}`;
  let candidate = base;
  let n = 1;
  const used = new Set(existing.map((s) => s.staffId));
  while (used.has(candidate)) {
    n += 1;
    candidate = `${base}_${n}`;
  }
  return candidate;
}
