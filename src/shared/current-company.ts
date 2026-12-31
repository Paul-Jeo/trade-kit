import {createContext, useContext} from 'react';
import {normalizeCompanyId, findCompany} from '../companies.ts';
import type {CompanyProfile, Data} from '../domain.ts';

// The company in use is remembered per browser; the server does not know who is using it.
const KEY = 'trade-kit-current-company';
export const CURRENT_COMPANY_CHANGED_EVENT = 'trade-kit-company-changed' as const;
export function readCurrentCompany() { try { return normalizeCompanyId(localStorage.getItem(KEY) ?? ''); } catch { return ''; } }
export function saveCurrentCompany(id: string) { try { if (id) localStorage.setItem(KEY, normalizeCompanyId(id)); else localStorage.removeItem(KEY); } catch { /* storage may be blocked */ } }
// A remembered company that was disabled or no longer exists sends the user back to the picker.
export function resolveCurrentCompany(data: Data, id: string): {company?: CompanyProfile; notice: string} {
  const company = id ? findCompany(data, id) : undefined;
  if (company && !company.disabled) return {company, notice: ''};
  return {notice: id ? '上次用的公司已停用，请重新选择' : ''};
}
export const CompanyContext = createContext<{company: CompanyProfile; switchCompany: () => void}>(null!);
export const useCompany = () => useContext(CompanyContext);
