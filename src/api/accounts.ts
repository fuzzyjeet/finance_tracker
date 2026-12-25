import api from './client';
import { Account, CardStatement } from '../types';
import { localISODate } from '../lib/dates';

export const accountsApi = {
  list: () => api.get<Account[]>('/accounts').then(r => r.data),
  get: (id: string) => api.get<Account>(`/accounts/${id}`).then(r => r.data),
  create: (data: Omit<Account, 'id' | 'balance' | 'created_at'>) =>
    api.post<Account>('/accounts', data).then(r => r.data),
  update: (id: string, data: Partial<Omit<Account, 'id' | 'balance' | 'created_at'>>) =>
    api.put<Account>(`/accounts/${id}`, data).then(r => r.data),
  /** A card's closed billing cycles, newest first, with what was owed and paid */
  statements: (id: string, count = 12) =>
    api.get<CardStatement[]>(`/accounts/${id}/statements`, { params: { today: localISODate(), count } }).then(r => r.data),
  /** Each card's latest statement that still has something left to pay */
  openStatements: () =>
    api.get<CardStatement[]>('/accounts/statements/open', { params: { today: localISODate() } }).then(r => r.data),
  delete: (id: string) => api.delete(`/accounts/${id}`).then(r => r.data),
  /** Looks up a bank's logo from its website, e.g. "paypal.com" */
  findLogo: (domain: string) =>
    api.get<{ domain: string; logo: string }>('/logos', { params: { domain } }).then(r => r.data),
};
