/**
 * 週ごとの表を紙に刷るときの割り付け。1週を必ず1枚に収めたうえで、
 * いちばん大きく刷れる字の大きさと、列の幅を決める。
 *
 * 字の大きさが決まると1日の欄に入る字数が決まり、字数が決まると欄の中の
 * 行数（＝表の高さ）が決まる。高さは字の大きさに比例しないので、式では解かず、
 * 大きい字から順に試して、ページに収まる最初の大きさを使う。
 *
 * ここの数字（行送り・余白・列の幅）は、印刷用の CSS（weekly.css）に変数として
 * そのまま渡す。見積もりと実物を必ずそろえるため、CSS 側に数字を書かない。
 */

import type { WeekRow, WeekSheet } from '../../core/weekly';
import type { PaperSize } from '../../store/db';

/** 用紙（横向き）の大きさと、その用紙で使う字の上限。単位は mm と pt。 */
const PAPERS: Record<PaperSize, { width: number; height: number; maxPt: number }> = {
  A4: { width: 297, height: 210, maxPt: 14 },
  A3: { width: 420, height: 297, maxPt: 18 },
};

/**
 * 紙の白い縁（上下左右）。ブラウザの余白は 0 にして、ここで取る（weekly.ts の @page）。
 * 多くのプリンタは紙の端 3〜4mm に刷れないので、それより少し広く取る。
 */
export const EDGE_MM = 5;
/** 表の上の題名の高さと、表との間。 */
export const HEAD_MM = 7;
export const HEAD_GAP_MM = 1.5;
/** 見出しの下の「勤務時間」の一覧の字の大きさ（pt）と行送り。 */
export const HOURS_PT = 9;
export const HOURS_LINE = 1.3;
/** 備考の欄の行数。書き足せるように広く取る。 */
export const NOTE_LINES = 8;

/** 行送り（字の高さの何倍で次の行へ進むか）。 */
export const LINE_HEIGHT = 1.2;
/** 欄の内側の余白（em）。上下と左右。 */
export const PAD_Y_EM = 0.3;
export const PAD_X_EM = 0.35;
/** 時間帯（朝・午前…）の列の幅（em）。2字が横に並ぶ幅。 */
export const SLOT_COL_EM = 2.8;
/** 休みの日（その日に出勤も業務も無い）の列の幅（em）。「13（日）」が1行に入る幅。 */
export const CLOSED_COL_EM = 5;
/**
 * 業務の列の幅の上限・下限（em）。業務の名前の長さに合わせる。名前は括弧などで
 * 見積もりより広がることがあるので、0.6em 足して折り返さないようにする。
 */
const TASK_COL_MIN_EM = 5;
const TASK_COL_MAX_EM = 9;

/** 字の大きさを試す範囲と刻み（pt）。 */
const MIN_PT = 5;
const STEP_PT = 0.25;
/**
 * 見積もりに対する控え。線の太さや、ブラウザ・フォントによる字の幅の違いで
 * 実物が伸びるぶん。
 */
const SAFETY = 0.95;
/** 1行ごとに足す線の太さ（mm）。罫線と、時間帯の塊の頭の太線をならした値。 */
const RULE_MM = 0.45;

const PT_TO_MM = 25.4 / 72;

/** 文字の幅を em で数える。全角は1、半角は少し広めに 0.6（等幅の数字に合わせる）。 */
export function textWidth(text: string): number {
  return [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) < 0x100 ? 0.6 : 1), 0);
}

export interface PrintLayout {
  /** 本文の字の大きさ（pt）。 */
  readonly fontPt: number;
  /** 列の幅（mm）。時間帯・業務・日ごと（sheet.columns の順）。 */
  readonly slotMm: number;
  readonly taskMm: number;
  readonly dayMm: readonly number[];
  /** 見積もった表の高さ（mm）と、使える高さ（mm）。確かめ用。 */
  readonly heightMm: number;
  readonly availableMm: number;
}

/**
 * 休みの日の列か。その日に出勤の人も業務も備考も無ければ、名前を書く場所は
 * 要らないので細くして、ほかの日に幅を回す。
 */
export function isClosedColumn(sheet: WeekSheet, index: number): boolean {
  if (sheet.columns[index]?.day === null) return true;
  const anyone = sheet.attendance.some((row) => (row.cells[index]?.length ?? 0) > 0);
  const anyTask = sheet.rows.some((row) => row.cells[index] !== null && row.cells[index] !== undefined);
  const note = (sheet.notes[index] ?? '').trim() !== '';
  return !anyone && !anyTask && !note;
}

/** 名前の横に付ける勤務の記号の幅（em）。記号は本文の 0.85 倍の字で、名前との間を少し空ける。 */
export function codeWidth(code: string): number {
  return code ? 0.25 + textWidth(code) * 0.85 : 0;
}

/** 名前と勤務の記号を合わせた幅（em）。 */
function seatWidth(name: string, code: string): number {
  return name ? textWidth(name) + codeWidth(code) : textWidth('空き');
}

/** 名前を「・」で区切って横に詰めたときの行数。名前の途中では折り返さない。 */
export function packedLines(names: readonly string[], widthEm: number, codes: readonly string[] = []): number {
  if (names.length === 0) return 1;
  let lines = 1;
  let used = 0;
  names.forEach((name, i) => {
    const w = seatWidth(name, codes[i] ?? '') + (i < names.length - 1 ? 1 : 0);
    if (used > 0 && used + w > widthEm) {
      lines += 1;
      used = 0;
    }
    // 1人で欄の幅を越える名前は、その中で折り返す。
    lines += Math.max(1, Math.ceil(w / widthEm)) - 1;
    used = w > widthEm ? w % widthEm : used + w;
  });
  return lines;
}

function wrapLines(text: string, widthEm: number): number {
  return text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(textWidth(line) / widthEm)), 0);
}

function rowLines(row: WeekRow, widthsEm: readonly number[]): number {
  return Math.max(1, ...row.cells.map((names, i) =>
    (names ? packedLines(names, widthsEm[i] ?? 1, row.codes[i] ?? []) : 1)));
}

/** 見出しの下の「勤務時間」の一覧の高さ（mm）。紙の幅に収まらなければ折り返す。 */
export function hoursMm(sheet: WeekSheet, paper: PaperSize): number {
  if (sheet.hours.length === 0) return 0;
  const em = HOURS_PT * PT_TO_MM;
  const text = `勤務時間 ${sheet.hours.map((h) => `${h.code} ${h.hours}`).join('　')}`;
  const lines = Math.ceil(textWidth(text) * em / (PAPERS[paper].width - EDGE_MM * 2) + 0.15);
  return lines * HOURS_LINE * em + HEAD_GAP_MM;
}

/** その字の大きさで刷ったときの、表の高さ（mm）と列の幅。 */
function measure(sheet: WeekSheet, paper: PaperSize, fontPt: number): Omit<PrintLayout, 'availableMm'> {
  const em = fontPt * PT_TO_MM;
  const tableMm = PAPERS[paper].width - EDGE_MM * 2;

  const labels = sheet.rows.map((r) => r.name);
  const labelEm = Math.max(0, ...labels.map(textWidth));
  const taskEm = Math.min(TASK_COL_MAX_EM, Math.max(TASK_COL_MIN_EM, labelEm + PAD_X_EM * 2 + 0.6));
  const slotMm = SLOT_COL_EM * em;
  const taskMm = taskEm * em;

  const closed = sheet.columns.map((_, i) => isClosedColumn(sheet, i));
  const closedMm = CLOSED_COL_EM * em;
  const openCount = closed.filter((c) => !c).length;
  const openMm = openCount > 0
    ? (tableMm - slotMm - taskMm - closedMm * (closed.length - openCount)) / openCount
    : closedMm;
  const dayMm = closed.map((c) => (c ? closedMm : openMm));
  // 欄の中で字を置ける幅（em）。左右の余白と縦線を除く。
  const innerEm = dayMm.map((mm) => mm / em - PAD_X_EM * 2 - 0.1);
  const taskInnerEm = taskEm - PAD_X_EM * 2;

  const rowMm = (lines: number): number => (lines * LINE_HEIGHT + PAD_Y_EM * 2) * em + RULE_MM;
  const labelLines = (label: string): number => Math.max(1, Math.ceil(textWidth(label) / taskInnerEm));

  let heightMm = rowMm(1); // 日付の見出し
  for (const row of sheet.rows) {
    heightMm += rowMm(Math.max(labelLines(row.name), rowLines(row, innerEm)));
  }
  // 備考は書き足せるように広く取る。
  const noteLines = Math.max(NOTE_LINES, ...sheet.notes.map((note, i) => (note ? wrapLines(note, innerEm[i] ?? 1) : 1)));
  heightMm += rowMm(noteLines);

  return { fontPt, slotMm, taskMm, dayMm, heightMm };
}

/** 1週を1枚に収めて、いちばん大きく刷れる字と列の幅を返す。 */
export function printLayout(sheet: WeekSheet, paper: PaperSize): PrintLayout {
  const { height, maxPt } = PAPERS[paper];
  // 表の外枠（1pt）の上下ぶんも除く。
  const availableMm = height - EDGE_MM * 2 - HEAD_MM - HEAD_GAP_MM - hoursMm(sheet, paper) - 1;
  for (let pt = maxPt; pt > MIN_PT; pt -= STEP_PT) {
    const layout = measure(sheet, paper, pt);
    if (layout.heightMm <= availableMm * SAFETY) return { ...layout, availableMm };
  }
  return { ...measure(sheet, paper, MIN_PT), availableMm };
}
