/**
 * フリーの設定。職員ごとに2つ選ぶ。
 *
 * - いつもフリー: 出勤した日のその半日（午前・午後・1日）には業務を割り振らず、
 *   フリーの欄に出す。勤務表の区分が「日」でも効く。
 * - フリーの欄に出す: 業務が無い半日に、午前・午後・1日フリーの欄へ名前を出すか。
 *   看護師や管理者のように、業務が無くても F と書かない人は外す。
 */

import type { Ctx } from '../app';
import { el, toast } from '../dom';
import { STAFF_FREE_MODE_LABELS, displayNameOf, type Staff, type StaffFreeMode } from '../../core/types';

const MODES: readonly StaffFreeMode[] = ['', 'am', 'pm', 'day'];

export function renderFreeSettings(root: HTMLElement, ctx: Ctx): void {
  const db = ctx.db;
  root.append(el('h2', { class: 'section-title', text: 'フリー' }));
  if (db.staff.length === 0) {
    root.append(el('div', { class: 'card' },
      el('p', { class: 'card__body', text: '勤務表を取り込むと、ここで職員ごとにフリーの扱いを選べます。' })));
    return;
  }
  const forced = db.staff.filter((s) => (s.freeMode ?? '') !== '').length;
  const hidden = db.staff.filter((s) => s.hideFromFree === true).length;
  root.append(
    el('p', { class: 'card__body',
      text: '「いつもフリー」を選んだ人は、出勤した日のその時間に業務を割り振らず、フリーの欄に出します。'
        + '「フリー欄に出す」を外した人は、業務が無くてもフリーの欄に名前を出しません（勤務表で F の日は出します）。' }),
    el('p', { class: 'card__body', style: 'margin-bottom:var(--step-3)',
      text: `いつもフリー ${forced}人 / フリー欄に出さない ${hidden}人` }),
    el('div', { class: 'rows' }, ...db.staff.filter((s) => s.active).map((s) => renderRow(s, ctx))),
  );
}

function renderRow(person: Staff, ctx: Ctx): HTMLElement {
  const name = displayNameOf(person);
  const save = (patch: Partial<Staff>, message: string): void => {
    ctx.update((current) => ({
      ...current,
      staff: current.staff.map((s) => (s.staffId === person.staffId ? { ...s, ...patch } : s)),
    }));
    toast(message);
  };
  const mode = el('select', {
    'aria-label': `${name} のいつもフリー`,
    onchange: (event: Event) => {
      const value = (event.currentTarget as HTMLSelectElement).value as StaffFreeMode;
      save({ freeMode: value }, value
        ? `${name} はいつも${STAFF_FREE_MODE_LABELS[value]}にします。割り振り直すと効きます。`
        : `${name} のいつもフリーをやめました。割り振り直すと効きます。`);
    },
  }, ...MODES.map((m) => el('option', {
    value: m,
    selected: (person.freeMode ?? '') === m,
    text: m ? `いつも${STAFF_FREE_MODE_LABELS[m]}` : 'いつもフリーにはしない',
  })));
  const listed = el('input', {
    type: 'checkbox',
    checked: person.hideFromFree !== true,
    'aria-label': `${name} をフリー欄に出す`,
    onchange: (event: Event) => {
      const on = (event.currentTarget as HTMLInputElement).checked;
      save({ hideFromFree: !on }, on
        ? `${name} を、業務が無いときフリーの欄に出します。`
        : `${name} は、業務が無くてもフリーの欄に出しません。`);
    },
  });
  return el('div', { class: 'row row--free' },
    el('div', { class: 'row__main' },
      el('span', { class: 'row__title', text: name }),
      el('span', { class: 'row__note', text: person.job })),
    el('div', { class: 'row--free__controls' },
      mode,
      el('label', { class: 'free-listed' }, listed, el('span', { text: 'フリー欄に出す' }))));
}
