/**
 * ホーム。今月やることを上から3つ並べる。
 *
 * 状態（未着手・要確認・済み）は色と文で両方出す。色だけだと
 * 明るい屋外や色覚の違いで伝わらない。
 */

import { chevronIcon, type Ctx, type ViewName } from '../app';
import { el } from '../dom';

interface StepSpec {
  readonly index: number;
  readonly label: string;
  readonly state: string;
  readonly tone: 'idle' | 'current' | 'done' | 'blocked';
  readonly to: ViewName;
  readonly disabled?: boolean;
}

function periodLabel(period: string): string {
  const [year, month] = period.split('-');
  return `${year}年${Number(month)}月`;
}

/** 'YYYY-MM' を月単位でずらす。 */
export function shiftPeriod(period: string, delta: number): string {
  const [year, month] = period.split('-').map(Number);
  const date = new Date(year ?? 2000, (month ?? 1) - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** 勤務表を取り込んである月（新しい順）。 */
function periodsWithData(ctx: Ctx): string[] {
  return [...new Set(ctx.db.confirmed.map((c) => c.period))].sort().reverse();
}

/**
 * 月の切り替え。前の月・次の月へ1つずつ動けるほか、取り込んである月へ直接移れる。
 * 来月の勤務表を先に作るときも、過去の月を直すときもここから。
 */
function renderPeriodSwitch(ctx: Ctx, period: string): HTMLElement {
  const go = (next: string): void => ctx.go('home', { period: next, runId: null });
  const known = periodsWithData(ctx);
  const options = [...new Set([...known, period, shiftPeriod(period, 1)])].sort().reverse();
  return el('div', { class: 'period-switch' },
    el('button', {
      class: 'btn btn--quiet btn--small',
      type: 'button',
      text: '‹ 前の月',
      'aria-label': `${periodLabel(shiftPeriod(period, -1))}にする`,
      onclick: () => go(shiftPeriod(period, -1)),
    }),
    el('select', {
      class: 'period-switch__select',
      'aria-label': '作業する月',
      onchange: (event: Event) => go((event.currentTarget as HTMLSelectElement).value),
    }, ...options.map((p) => el('option', {
      value: p,
      selected: p === period,
      text: `${periodLabel(p)}${known.includes(p) ? '' : '（まだ無し）'}`,
    }))),
    el('button', {
      class: 'btn btn--quiet btn--small',
      type: 'button',
      text: '次の月 ›',
      'aria-label': `${periodLabel(shiftPeriod(period, 1))}にする`,
      onclick: () => go(shiftPeriod(period, 1)),
    }));
}

export function renderHome(root: HTMLElement, ctx: Ctx): void {
  const db = ctx.db;
  const period = ctx.state.period;
  const confirmedDays = new Set(
    db.confirmed.filter((c) => c.period === period).map((c) => c.day),
  ).size;
  const runs = db.runs.filter((r) => r.period === period);
  // 読み取り中の勤務表は、その月を見ているときだけ出す。
  const review = ctx.state.review?.periodKey === period ? ctx.state.review : null;

  const steps: StepSpec[] = [
    {
      index: 1,
      label: '勤務表を読み込む',
      state: review
        ? `読み取り済み（${review.rows.length}人）`
        : confirmedDays > 0
          ? `${confirmedDays}日ぶん取り込み済み`
          : 'PDFを選ぶ',
      tone: review || confirmedDays > 0 ? 'done' : 'current',
      to: 'import',
    },
    {
      index: 2,
      label: '確認して確定する',
      state: review
        ? review.blockCount > 0
          ? `未解決が ${review.blockCount} 件`
          : '確認待ち'
        : confirmedDays > 0
          ? '確定済み'
          : '先に読み込んでください',
      tone: review
        ? review.blockCount > 0 ? 'blocked' : 'current'
        : confirmedDays > 0 ? 'done' : 'idle',
      to: 'review',
      disabled: !review,
    },
    {
      index: 3,
      label: '業務を割り振る',
      state: runs.length > 0
        ? `${runs.length}件の結果`
        : confirmedDays > 0
          ? '実行できます'
          : '先に確定してください',
      tone: runs.length > 0 ? 'done' : confirmedDays > 0 ? 'current' : 'idle',
      to: 'assign',
      disabled: confirmedDays === 0,
    },
  ];

  root.append(
    el(
      'div',
      { class: 'period' },
      el('span', { class: 'period__value', text: periodLabel(period) }),
      el('span', {
        class: 'period__note',
        text: db.staff.length > 0 ? `職員 ${db.staff.length}人` : 'はじめての取り込み',
      }),
    ),
    renderPeriodSwitch(ctx, period),
    el('p', {
      class: 'card__body',
      style: 'margin-bottom:var(--step-5)',
      text: confirmedDays > 0 || review
        ? '上から順にやれば終わります。'
        : `${periodLabel(period)}の勤務表PDFを読み込むと始められます。`,
    }),
    el('div', { class: 'steps' }, ...steps.map((step) => renderStep(step, ctx))),
  );

  if (db.rules.length > 0) {
    root.append(
      el('h2', { class: 'section-title', text: '学習したこと' }),
      el(
        'div',
        { class: 'card' },
        el('p', {
          class: 'card__body',
          text: `${db.rules.filter((r) => r.enabled).length}件のルールが割り振りに効いています。`,
        }),
        el(
          'div',
          { class: 'actions', style: 'margin-top:var(--step-3)' },
          el('button', {
            class: 'btn btn--quiet btn--small',
            type: 'button',
            text: '設定で見る',
            onclick: () => ctx.go('settings'),
          }),
        ),
      ),
    );
  }

  root.append(
    el('p', {
      class: 'footnote',
      text: 'データはこの端末のブラウザにだけ保存されます。',
    }),
  );
}

function renderStep(step: StepSpec, ctx: Ctx): HTMLElement {
  const toneClass = step.tone === 'idle' ? '' : ` step--${step.tone}`;
  return el(
    'button',
    {
      class: `step${toneClass}`,
      type: 'button',
      disabled: step.disabled === true,
      onclick: () => ctx.go(step.to),
    },
    el('span', {
      class: 'step__mark',
      text: step.tone === 'done' ? '✓' : String(step.index),
      'aria-hidden': 'true',
    }),
    el(
      'span',
      { class: 'step__main' },
      el('span', { class: 'step__label', text: step.label }),
      el('span', { class: 'step__state', text: step.state }),
    ),
    el('span', { class: 'step__chevron' }, chevronIcon()),
  );
}
