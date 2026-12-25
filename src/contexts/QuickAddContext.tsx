import React, { createContext, useContext, useState } from 'react';
import { Plus } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { TransactionFormModal, TxnPrefill } from '../components/transactions/TransactionFormModal';
import { emitDataChanged } from '../lib/events';

interface QuickAddOptions { date?: string; prefill?: TxnPrefill }

const QuickAddContext = createContext<(opts?: QuickAddOptions) => void>(() => {});
const FabHiddenContext = createContext<(hidden: boolean) => void>(() => {});

/** Opens the global "add transaction" flow, optionally prefilled (a date, or e.g. a card payment). */
export const useQuickAdd = () => useContext(QuickAddContext);
/** Hides the + button, e.g. while a bulk-action bar takes its place. */
export const useHideFab = () => useContext(FabHiddenContext);

export const QuickAddProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState<string | undefined>();
  const [prefill, setPrefill] = useState<TxnPrefill | null>(null);
  const [fabHidden, setFabHidden] = useState(false);
  // The + button belongs to the Transactions page only; other pages are for looking
  const onTransactions = useLocation().pathname.startsWith('/transactions');

  const openAdd = (opts?: QuickAddOptions) => {
    setDate(opts?.date);
    setPrefill(opts?.prefill ?? null);
    setOpen(true);
  };

  return (
    <QuickAddContext.Provider value={openAdd}>
    <FabHiddenContext.Provider value={setFabHidden}>
      {children}

      {/* Floating add button — bottom right, above the tab bar on phones */}
      {onTransactions && !fabHidden && <button
        onClick={() => openAdd()}
        className="fixed fab-position w-14 h-14 bg-primary-container text-on-primary-container rounded-2xl shadow-lg flex items-center justify-center transition-all hover:brightness-110 active:scale-95 z-40"
        title="Add transaction"
        aria-label="Add transaction"
      >
        <Plus size={24} />
      </button>}

      <TransactionFormModal
        isOpen={open}
        onClose={() => setOpen(false)}
        onSaved={emitDataChanged}
        defaultDate={date}
        prefill={prefill}
      />
    </FabHiddenContext.Provider>
    </QuickAddContext.Provider>
  );
};
