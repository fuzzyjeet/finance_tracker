import React, { useCallback, useEffect, useState } from 'react';
import { format, parseISO, differenceInCalendarDays } from 'date-fns';
import { ChevronLeft, ChevronRight, Pencil, Plus, ArrowLeftRight, CheckCircle2, AlertCircle } from 'lucide-react';
import { transactionsApi } from '../../api/transactions';
import { Transaction, Account, CardStatement } from '../../types';
import { accountsApi } from '../../api/accounts';
import { useTransactionEditor } from '../transactions/useTransactionEditor';
import { AccountIcon, formatAmount, typeLabel } from '../../pages/Accounts';
import { onDataChanged, emitDataChanged } from '../../lib/events';
import { TransactionFormModal, TxnPrefill, statementPayment } from '../transactions/TransactionFormModal';
import { localISODate } from '../../lib/dates';
import { usePayeeLogos } from '../../lib/payeeLogos';
import { billingCycle, calendarMonth } from '../../lib/billingCycle';

const cardStyle = { background: 'var(--surface-low)', border: '1px solid rgba(255,255,255,0.05)' };

/** How an entry changed this account's balance. */
function effect(t: Transaction, accountId: string) {
  if (t.type === 'transfer') return t.to_account_id === accountId ? t.amount : -t.amount;
  return t.type === 'expense' ? -t.amount : t.amount;
}

/** What came in and went out of the account, by kind. */
function flows(list: Transaction[], accountId: string) {
  const f = { income: 0, refunds: 0, transfersIn: 0, spent: 0, transfersOut: 0 };
  for (const t of list) {
    if (t.type === 'transfer') {
      if (t.to_account_id === accountId) f.transfersIn += t.amount; else f.transfersOut += t.amount;
    } else if (t.type === 'expense') f.spent += t.amount;
    else if (t.type === 'refund') {
      // The unlinked part of a refund counts as income, as in the Transactions totals
      const surplus = t.refund_surplus ?? 0;
      f.refunds += t.amount - surplus;
      f.income += surplus;
    }
    else f.income += t.amount;
  }
  return { ...f, in: f.income + f.refunds + f.transfersIn, out: f.spent + f.transfersOut };
}

const shortDay = (d: string) => format(parseISO(d), 'd MMM');

/** A card's standing today: what's owed on it, how much of that is from statements (and whether
 *  they're paid), and how much is new since the last statement and not due yet. */
function CardStanding({ owed, last, money, onPay, onSetDue }: {
  owed: number;
  last?: CardStatement;
  money: (v: number) => string;
  onPay: (st: CardStatement) => void;
  onSetDue: () => void;
}) {
  const unpaid = last && last.remaining > 0.005 ? last.remaining : 0;
  const fresh = owed - unpaid;  // charges since the last statement, less anything paid on top
  const row = (label: React.ReactNode, value: string, color = 'var(--text-2)') => (
    <div className="flex items-center justify-between gap-3 text-xs">
      <span className="min-w-0" style={{ color: 'var(--muted)' }}>{label}</span>
      <span className="tabular-nums font-semibold shrink-0" style={{ color }}>{value}</span>
    </div>
  );
  const tone = !unpaid ? 'var(--income)' : last!.overdue ? 'var(--expense)' : 'var(--warn)';
  const status = !last
    ? null
    : !unpaid
      ? `All statements paid${last.status === 'nothing_owed' ? '' : ` (last one closed ${shortDay(last.close)})`}`
      : last.overdue
        ? `${money(unpaid)} overdue since ${shortDay(last.due!)}`
        : last.due
          ? `${money(unpaid)} due ${shortDay(last.due)}`
          : `${money(unpaid)} left on the ${shortDay(last.close)} statement`;
  return (
    <div className="mx-4 mb-3 rounded-xl px-3 py-2.5 space-y-1.5"
      style={{ background: 'var(--surface)', border: `1px solid ${unpaid ? `color-mix(in srgb, ${tone} 35%, transparent)` : 'rgba(255,255,255,0.06)'}` }}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs" style={{ color: 'var(--muted)' }}>{owed >= -0.005 ? 'Owed on the card' : 'Card is in credit'}</p>
          <p className="text-lg font-bold tabular-nums" style={{ color: owed > 0.005 ? 'var(--expense)' : 'var(--income)' }}>
            {money(Math.abs(owed))}
          </p>
        </div>
        {unpaid > 0 && (
          <button type="button" onClick={() => onPay(last!)} className="shrink-0 h-10 px-3 rounded-lg text-sm font-semibold"
            style={{ background: 'rgb(var(--accent-rgb) / 0.15)', color: 'var(--accent)' }}>
            Pay {money(unpaid)}
          </button>
        )}
      </div>
      {last && Math.abs(owed) > 0.005 && <>
        {unpaid > 0 && row('From statements', money(unpaid), tone)}
        {row(`New since ${shortDay(last.close)}, not due yet`, fresh >= 0 ? money(fresh) : `−${money(-fresh)}`)}
      </>}
      {status && (
        <p className="flex items-center gap-1.5 text-xs pt-0.5" style={{ color: tone }}>
          {unpaid ? <AlertCircle size={13} /> : <CheckCircle2 size={13} />}
          {status}
        </p>
      )}
      {unpaid > 0 && !last!.due && (
        <button type="button" onClick={onSetDue} className="text-xs h-8 font-semibold" style={{ color: 'var(--accent)' }}>
          Add when payment is due
        </button>
      )}
    </div>
  );
}

/** One closed cycle's statement: what was owed, when it's due, what's been paid, and a way to pay the rest. */
function StatementPanel({ st, title, money, onPay, onSetDue }: {
  st: CardStatement;
  title: string;
  money: (v: number) => string;
  onPay: () => void;
  onSetDue?: () => void;
}) {
  const left = st.remaining > 0.005;
  const tone = st.overdue ? 'var(--expense)' : left ? 'var(--warn)' : st.status === 'paid' ? 'var(--income)' : 'var(--muted)';
  const lastPaid = st.payments[st.payments.length - 1];
  const status =
    st.status === 'nothing_owed' ? (st.owed < -0.005 ? `Nothing to pay: the card was ${money(-st.owed)} in credit` : 'Nothing to pay')
    : st.status === 'paid' ? `Paid${st.payments.length === 1 ? ` on ${shortDay(lastPaid.date)}` : ''}${st.overpaid > 0.005 ? `, ${money(st.overpaid)} more than owed` : ''}`
    : st.status === 'partly_paid' ? `Paid ${money(st.paid)}, ${money(st.remaining)} still unpaid`
    : 'Not paid yet';
  return (
    <div className="mx-4 mb-3 rounded-xl px-3 py-2.5" style={{ background: 'var(--surface)', border: `1px solid ${left ? `color-mix(in srgb, ${tone} 35%, transparent)` : 'rgba(255,255,255,0.06)'}` }}>
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <p className="text-xs" style={{ color: 'var(--muted)' }}>{title}</p>
          <p className="text-base font-semibold tabular-nums" style={{ color: 'var(--text)' }}>
            {st.owed > 0.005 ? money(st.owed) : money(0)}
            {st.due && st.owed > 0.005 && (
              <span className="text-xs font-normal" style={{ color: st.overdue ? 'var(--expense)' : 'var(--muted)' }}>
                {st.overdue ? ' · was due ' : ' · due '}{shortDay(st.due)}
              </span>
            )}
          </p>
        </div>
        {left && (
          <button type="button" onClick={onPay} className="shrink-0 h-10 px-3 rounded-lg text-sm font-semibold"
            style={{ background: 'rgb(var(--accent-rgb) / 0.15)', color: 'var(--accent)' }}>
            Pay {money(st.remaining)}
          </button>
        )}
      </div>
      <p className="flex items-center gap-1.5 text-xs mt-1" style={{ color: tone }}>
        {left ? <AlertCircle size={13} /> : st.status === 'paid' ? <CheckCircle2 size={13} /> : null}
        {st.overdue ? `Overdue: ${status.charAt(0).toLowerCase()}${status.slice(1)}` : status}
      </p>
      {!st.due && st.owed > 0.005 && onSetDue && (
        <button type="button" onClick={onSetDue} className="text-xs mt-1 h-8 font-semibold" style={{ color: 'var(--accent)' }}>
          Add when payment is due
        </button>
      )}
    </div>
  );
}

/** One account inside the Accounts page: balance, sub-accounts and its entries month by month
 *  (a credit card with a closing day: billing cycle by billing cycle). */
export const AccountDetail: React.FC<{
  account: Account;
  accounts: Account[];
  backLabel: string;
  onBack: () => void;
  onOpen: (id: string) => void;
  onEdit: () => void;
  onAddSub: () => void;
}> = ({ account, accounts, backLabel, onBack, onOpen, onEdit, onAddSub }) => {
  // 0 = the period today is in; -1 the one before. A new cycle starts by itself once the closing day passes
  const [offset, setOffset] = useState(0);
  const [today, setToday] = useState(localISODate);
  const [txns, setTxns] = useState<Transaction[] | null>(null);
  const editor = useTransactionEditor();
  // Adding from here: a plain entry on this account, or a card payment ready to confirm
  const [adding, setAdding] = useState<TxnPrefill | null>(null);
  const [statements, setStatements] = useState<CardStatement[]>([]);
  const logoFor = usePayeeLogos();

  // A different account starts on the current period again
  useEffect(() => { setOffset(0); }, [account.id]);
  // Keep "today" fresh while the app stays open (or comes back from the background)
  useEffect(() => {
    const tick = () => setToday(localISODate());
    const id = window.setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, []);

  const closeDay = account.type === 'credit_card' ? account.billing_cycle_day ?? null : null;
  const period = closeDay ? billingCycle(today, closeDay, offset) : calendarMonth(today, offset);

  const load = useCallback(async () => {
    setTxns(null);
    // A card's entries count on their billing date (their own date unless billed on another day)
    const [list, sts] = await Promise.all([
      transactionsApi.list({
        account_id: account.id,
        date_from: period.from,
        date_to: period.to,
        by_billing: !!closeDay,
        limit: 5000,
      }).catch(() => []),
      closeDay ? accountsApi.statements(account.id, 24).catch(() => []) : Promise.resolve([]),
    ]);
    setTxns(list);
    setStatements(sts);
  }, [account.id, period.from, period.to, closeDay]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => onDataChanged(load), [load]);

  const parent = account.parent_id ? accounts.find(a => a.id === account.parent_id) : undefined;
  const children = accounts.filter(a => a.parent_id === account.id);
  const total = account.balance + children.reduce((s, c) => s + c.balance, 0);
  const money = (v: number) => formatAmount(v, account.currency);
  const shift = (n: number) => setOffset(o => Math.min(0, o + n));
  const title = closeDay
    ? `${shortDay(period.from)} – ${shortDay(period.to)}`
    : format(parseISO(period.from), 'MMMM yyyy');
  const left = differenceInCalendarDays(parseISO(period.to), parseISO(today));
  const status = !closeDay ? null
    : offset === 0 ? (left === 0 ? 'Current cycle · closes today' : `Current cycle · closes in ${left} ${left === 1 ? 'day' : 'days'}`)
    : `Closed ${format(parseISO(period.to), 'd MMM yyyy')}`;

  const flow = flows(txns ?? [], account.id);
  const change = flow.in - flow.out;
  // The parts behind In and Out, only those there are; one part alone just says what it is
  const breakdown = (parts: [string, number][]) => {
    const some = parts.filter(([, v]) => v > 0.005);
    return some.map(([label, v]) => (
      <p key={label} className="text-xs tabular-nums truncate" style={{ color: 'var(--muted)' }}>
        {label}{some.length > 1 && ` ${money(v)}`}
      </p>
    ));
  };
  const days = new Map<string, Transaction[]>();
  // A card's entries go under the day they were billed, the day that puts them in the cycle
  const dayOf = (t: Transaction) => (closeDay ? t.billing_date || t.date : t.date);
  const ordered = closeDay ? [...(txns ?? [])].sort((a, b) => dayOf(b).localeCompare(dayOf(a))) : txns ?? [];
  for (const t of ordered) days.set(dayOf(t), [...(days.get(dayOf(t)) ?? []), t]);

  return (
    // Room at the bottom so the + button doesn't cover the last entry
    <div className="pb-20 lg:pb-0">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1 h-10 -ml-2 pr-3 pl-1 rounded-lg text-sm font-semibold"
        style={{ color: 'var(--accent)' }}
      >
        <ChevronLeft size={20} /> {backLabel}
      </button>

      <section className="rounded-xl px-4 py-4 mt-1" style={cardStyle}>
        <div className="flex items-start gap-3">
          <AccountIcon account={account} size="lg" />
          <div className="flex-1 min-w-0">
            <h1 className="font-headline text-xl font-bold truncate" style={{ color: 'var(--text)' }}>{account.name}</h1>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              {typeLabel(account.type)} · {account.currency}
              {account.is_active === false && ' · Inactive'}
            </p>
          </div>
          <button
            type="button"
            onClick={onEdit}
            aria-label="Edit account"
            className="w-10 h-10 -mr-2 -mt-1 flex items-center justify-center rounded-lg shrink-0"
            style={{ color: 'var(--muted)' }}
          >
            <Pencil size={18} />
          </button>
        </div>
        <p className="text-3xl font-bold tabular-nums mt-3" style={{ color: total < 0 ? 'var(--expense)' : 'var(--text)' }}>{money(total)}</p>
        {children.length > 0 && (
          <p className="text-xs mt-0.5 tabular-nums" style={{ color: 'var(--text-2)' }}>
            {money(account.balance)} not in sub-accounts
          </p>
        )}
        {parent && (
          <button type="button" onClick={() => onOpen(parent.id)} className="text-xs mt-1 h-8 font-semibold" style={{ color: 'var(--accent)' }}>
            Part of {parent.name} ›
          </button>
        )}

        {!parent && (
          <div className="mt-3 pt-2" style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
            {children.map(c => (
              <button
                key={c.id}
                type="button"
                onClick={() => onOpen(c.id)}
                className="w-full flex items-center gap-3 min-h-[44px] text-left"
                style={{ opacity: c.is_active === false ? 0.6 : 1 }}
              >
                <AccountIcon account={c} size="sm" />
                <span className="flex-1 min-w-0 text-sm truncate" style={{ color: 'var(--text)' }}>
                  {c.name}{c.is_active === false ? ' (inactive)' : ''}
                </span>
                <span className="text-sm tabular-nums" style={{ color: c.balance < 0 ? 'var(--expense)' : 'var(--text)' }}>{money(c.balance)}</span>
                <ChevronRight size={16} style={{ color: 'var(--faint)' }} />
              </button>
            ))}
            <button type="button" onClick={onAddSub} className="flex items-center gap-1.5 h-10 text-sm font-semibold" style={{ color: 'var(--accent)' }}>
              <Plus size={16} /> Sub-account
            </button>
          </div>
        )}
      </section>

      {/* Entries, one calendar month (or, for a card, one billing cycle) at a time */}
      <section className="rounded-xl mt-4 overflow-hidden" style={cardStyle}>
        <div className="flex items-center justify-between px-2 py-2">
          <button type="button" onClick={() => shift(-1)} aria-label={closeDay ? 'Previous cycle' : 'Previous month'} className="w-10 h-10 flex items-center justify-center rounded-lg" style={{ color: 'var(--text-2)' }}>
            <ChevronLeft size={20} />
          </button>
          <button type="button" onClick={() => setOffset(0)} className="min-h-10 px-2 text-center" title={closeDay ? 'Back to the current cycle' : 'Back to this month'}>
            <span className="block text-[15px] font-semibold" style={{ color: 'var(--text)' }}>{title}</span>
            {status && <span className="block text-xs" style={{ color: offset === 0 ? 'var(--accent)' : 'var(--muted)' }}>{status}</span>}
          </button>
          <button type="button" onClick={() => shift(1)} disabled={offset >= 0} aria-label={closeDay ? 'Next cycle' : 'Next month'}
            className="w-10 h-10 flex items-center justify-center rounded-lg disabled:opacity-30" style={{ color: 'var(--text-2)' }}>
            <ChevronRight size={20} />
          </button>
        </div>
        {account.type === 'credit_card' && !closeDay && (
          <button type="button" onClick={onEdit} className="block w-full px-4 pb-2 text-left text-xs" style={{ color: 'var(--muted)' }}>
            Showing calendar months. <span style={{ color: 'var(--accent)' }}>Add the card's closing day</span> to see billing cycles.
          </button>
        )}
        {closeDay && (() => {
          // A closed cycle shows its statement (the current one has the card's standing below instead)
          const st = offset < 0 ? statements.find(x => x.close === period.to) : undefined;
          if (!st) return null;
          return (
            <StatementPanel
              st={st}
              title="Statement"
              money={money}
              onPay={() => setAdding(statementPayment(st))}
              onSetDue={onEdit}
            />
          );
        })()}
        <div className="grid grid-cols-2 gap-3 px-4 pb-3">
          <div className="min-w-0">
            <p className="text-xs" style={{ color: 'var(--muted)' }}>In</p>
            <p className="text-base font-semibold tabular-nums truncate" style={{ color: 'var(--income)' }}>+{money(flow.in)}</p>
            {txns && breakdown([['Income', flow.income], ['Refunds', flow.refunds], [account.type === 'credit_card' ? 'Payments' : 'Transfers in', flow.transfersIn]])}
          </div>
          <div className="min-w-0 text-right">
            <p className="text-xs" style={{ color: 'var(--muted)' }}>Out</p>
            <p className="text-base font-semibold tabular-nums truncate" style={{ color: 'var(--expense)' }}>−{money(flow.out)}</p>
            {txns && breakdown([['Spent', flow.spent], ['Transfers out', flow.transfersOut]])}
          </div>
        </div>
        {account.type === 'credit_card' ? (
          // A card: where it stands now (owed, unpaid statements, what's new), on the current period only
          offset === 0 && (
            <CardStanding
              owed={-account.balance}
              last={statements[0]}
              money={money}
              onPay={st => setAdding(statementPayment(st))}
              onSetDue={onEdit}
            />
          )
        ) : txns && txns.length > 0 && (
          <p className="flex items-center justify-between px-4 pb-3 -mt-1 text-xs" style={{ color: 'var(--muted)' }}>
            <span>Balance change</span>
            <span className="font-semibold tabular-nums" style={{ color: change >= 0 ? 'var(--income)' : 'var(--expense)' }}>
              {change >= 0 ? '+' : '−'}{money(Math.abs(change))}
            </span>
          </p>
        )}

        {!txns ? (
          <div className="flex items-center justify-center h-32">
            <div className="animate-spin w-7 h-7 border-4 rounded-full" style={{ borderColor: 'var(--accent)', borderTopColor: 'transparent' }} />
          </div>
        ) : txns.length === 0 ? (
          <p className="px-4 pb-4 text-sm" style={{ color: 'var(--text-2)' }}>{closeDay ? 'No entries in this cycle.' : 'No entries this month.'}</p>
        ) : (
          [...days.entries()].map(([date, list]) => (
            <div key={date}>
              {(() => {
                const d = flows(list, account.id);
                return (
                  <div className="flex items-center justify-between gap-3 px-4 py-1.5 text-xs font-semibold" style={{ color: 'var(--muted)', background: 'rgba(255,255,255,0.02)', borderTop: '1px solid rgba(255,255,255,0.04)' }}>
                    <span>{format(new Date(date + 'T00:00:00'), 'EEE d MMM')}</span>
                    <span className="flex gap-2.5 tabular-nums">
                      {d.in > 0.005 && <span style={{ color: 'var(--income)' }}>+{money(d.in)}</span>}
                      {d.out > 0.005 && <span style={{ color: 'var(--expense)' }}>−{money(d.out)}</span>}
                    </span>
                  </div>
                );
              })()}
              {list.map(t => {
                const v = effect(t, account.id);
                const logo = t.type === 'transfer' ? null : logoFor(t.payee);
                const other = t.type === 'transfer'
                  ? (t.to_account_id === account.id ? `From ${t.account_name}` : `To ${t.to_account_name ?? ''}`)
                  : t.splits?.length ? `${t.splits.length} splits` : t.category?.name ?? 'No category';
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => editor.open(t)}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-left active:bg-white/5"
                    style={{ borderTop: '1px solid rgba(255,255,255,0.03)' }}
                  >
                    <span className="w-8 h-8 rounded-lg flex items-center justify-center text-base shrink-0 overflow-hidden"
                      style={{ background: logo ? 'var(--text)' : t.category ? `color-mix(in srgb, ${t.category.color} 14%, transparent)` : 'rgba(255,255,255,0.05)' }}>
                      {t.type === 'transfer' ? <ArrowLeftRight size={14} style={{ color: 'var(--transfer)' }} />
                        : logo ? <img src={logo} alt="" className="w-full h-full object-contain p-[2px]" loading="lazy" />
                        : t.category?.icon ?? '💸'}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-medium truncate" style={{ color: 'var(--text)' }}>{t.payee || '—'}</span>
                      <span className="block text-xs truncate" style={{ color: 'var(--muted)' }}>
                        {other}
                        {/* Billed on another day than it happened: show the other date */}
                        {t.billing_date && t.billing_date !== t.date
                          ? (closeDay ? ` · bought ${shortDay(t.date)}` : ` · billed ${shortDay(t.billing_date)}`)
                          : ''}
                        {t.notes ? ` · ${t.notes}` : ''}
                      </span>
                    </span>
                    <span className="text-sm font-semibold tabular-nums shrink-0"
                      style={{ color: t.type === 'transfer' ? 'var(--transfer)' : v < 0 ? 'var(--expense)' : 'var(--income)' }}>
                      {v < 0 ? '−' : '+'}{money(Math.abs(v))}
                    </span>
                  </button>
                );
              })}
            </div>
          ))
        )}
      </section>

      {/* Add an entry straight to this account */}
      <button
        type="button"
        onClick={() => setAdding({})}
        className="fixed fab-position w-14 h-14 bg-primary-container text-on-primary-container rounded-2xl shadow-lg flex items-center justify-center transition-all hover:brightness-110 active:scale-95 z-40"
        title={`Add transaction to ${account.name}`}
        aria-label={`Add transaction to ${account.name}`}
      >
        <Plus size={24} />
      </button>
      <TransactionFormModal
        isOpen={!!adding}
        onClose={() => setAdding(null)}
        onSaved={emitDataChanged}
        defaultAccountId={account.id}
        prefill={adding}
      />

      {editor.element}
    </div>
  );
};
