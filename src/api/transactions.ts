import api from './client';
import { Transaction, TransactionSummary, TransactionTotals } from '../types';

export interface TransactionFilters {
  account_id?: string;
  category_id?: string;
  type?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
  tag_ids?: string;
  /** Dates mean the billing date (a card's cycles) */
  by_billing?: boolean;
  limit?: number;
  offset?: number;
}

export interface SplitPayload {
  amount: number;
  category_id?: string;
  notes?: string;
  project_ids?: string[];
}

export interface TransactionPayload {
  date: string;
  time?: string | null;
  billing_date?: string | null;
  amount: number;
  type: string;
  category_id?: string;
  account_id: string;
  to_account_id?: string;
  payee: string;
  notes?: string;
  tag_ids?: string[];
  project_ids?: string[];
  splits?: SplitPayload[];
  refund_links?: { original_id: string; amount: number }[];
  for_others?: number;
  paid_back?: boolean;
}

export type BulkAction =
  | { action: 'delete' }
  | { action: 'update'; category_id?: string; add_tag_ids?: string[]; project_id?: string };

export const transactionsApi = {
  list: (filters?: TransactionFilters) =>
    api.get<Transaction[]>('/transactions', { params: filters }).then(r => r.data),
  get: (id: string) => api.get<Transaction>(`/transactions/${id}`).then(r => r.data),
  create: (data: TransactionPayload) =>
    api.post<Transaction>('/transactions', data).then(r => r.data),
  update: (id: string, data: Partial<TransactionPayload>) =>
    api.put<Transaction>(`/transactions/${id}`, data).then(r => r.data),
  delete: (id: string) => api.delete(`/transactions/${id}`).then(r => r.data),
  totals: (filters?: Omit<TransactionFilters, 'limit' | 'offset'>) =>
    api.get<TransactionTotals>('/transactions/totals', { params: filters }).then(r => r.data),
  bulk: (ids: string[], action: BulkAction) =>
    api.post<{ updated: number; skipped: number }>('/transactions/bulk', { ids, ...action }).then(r => r.data),
  summary: (month: string, account_id?: string) =>
    api.get<TransactionSummary>('/transactions/summary', { params: { month, account_id } }).then(r => r.data),
};
