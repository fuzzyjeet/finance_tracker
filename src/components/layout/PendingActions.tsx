import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, Play, CreditCard } from 'lucide-react';
import { recurringApi } from '../../api/recurring';
import { CardStatement, RecurringTransaction } from '../../types';
import { accountsApi } from '../../api/accounts';
import { useQuickAdd } from '../../contexts/QuickAddContext';
import { statementPayment } from '../transactions/TransactionFormModal';
import { emitDataChanged, onDataChanged } from '../../lib/events';

const fmt = (value: number) =>
  new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);

const shortDay = (d: string) =>
  new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** Header icon listing what needs doing: card statements left to pay, and recurring
 *  transactions that are due and waiting for approval. */
export const PendingActions: React.FC = () => {
  const navigate = useNavigate();
  const openAdd = useQuickAdd();
  const [pending, setPending] = useState<RecurringTransaction[]>([]);
  const [statements, setStatements] = useState<CardStatement[]>([]);
  const [open, setOpen]       = useState(false);
  const [posting, setPosting] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const load = () => {
    recurringApi.pending().then(setPending).catch(() => setPending([]));
    accountsApi.openStatements().then(setStatements).catch(() => setStatements([]));
  };

  useEffect(() => {
    load();
    return onDataChanged(load);
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const postNow = async (id: string) => {
    setPosting(id);
    try {
      await recurringApi.postNow(id);
      emitDataChanged();
    } finally {
      setPosting(null);
    }
  };

  const count = pending.length + statements.length;

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className={`relative w-9 h-9 rounded-lg flex items-center justify-center border transition-colors ${
          count > 0
            ? 'text-warn border-warn/30 bg-warn/10 hover:bg-warn/20'
            : 'text-on-surface-variant border-white/5 hover:bg-white/5'
        }`}
        title={count > 0 ? `${count} thing${count > 1 ? 's' : ''} to do` : 'Nothing to do'}
        aria-label="Pending actions"
      >
        <Bell size={16} />
        {count > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-warn text-xs font-bold text-black flex items-center justify-center">
            {count}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 z-50 rounded-xl border border-white/10 bg-surface-container shadow-xl">
          <div className="px-4 py-3 border-b border-white/5">
            <p className="text-sm font-semibold text-on-surface">To do</p>
            <p className="text-xs text-on-surface-variant">Card statements to pay and recurring entries that are due</p>
          </div>

          {count === 0 ? (
            <p className="px-4 py-6 text-sm text-center text-on-surface-variant">You're all caught up</p>
          ) : (
            <div className="max-h-80 overflow-y-auto py-1">
              {statements.map(st => (
                <div key={`${st.account_id}:${st.close}`} className="flex items-center gap-3 px-4 py-2.5">
                  <CreditCard size={16} className="shrink-0" style={{ color: st.overdue ? 'var(--expense)' : 'var(--warn)' }} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-on-surface truncate">{st.account_name}</p>
                    <p className="text-xs" style={{ color: st.overdue ? 'var(--expense)' : 'var(--muted)' }}>
                      {fmt(st.remaining)} left · {shortDay(st.close)} statement
                      {st.due && (st.overdue ? ` · overdue since ${shortDay(st.due)}` : ` · due ${shortDay(st.due)}`)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setOpen(false); openAdd({ prefill: statementPayment(st) }); }}
                    className="flex items-center gap-1 px-2.5 h-9 rounded-lg text-xs font-semibold bg-primary/15 text-primary hover:bg-primary/25"
                  >
                    Pay
                  </button>
                </div>
              ))}
              {pending.map(item => (
                <div key={item.id} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="text-base shrink-0">{item.category?.icon ?? '💸'}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-on-surface truncate">{item.name}</p>
                    <p className="text-xs text-on-surface-variant">Due {item.next_due_date} · {fmt(item.amount)}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => postNow(item.id)}
                    disabled={posting === item.id}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-primary/15 text-primary hover:bg-primary/25 disabled:opacity-50"
                  >
                    <Play size={11} /> Post
                  </button>
                </div>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => { setOpen(false); navigate('/recurring'); }}
            className="w-full px-4 py-2.5 text-xs font-semibold text-primary border-t border-white/5 hover:bg-white/5 text-left"
          >
            Open Recurring →
          </button>
        </div>
      )}
    </div>
  );
};
