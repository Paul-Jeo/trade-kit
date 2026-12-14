import {useState} from 'react';
import {CRM_STAGES, type Customer, type CustomerCrm} from '../domain.ts';
import type {CustomerInput as Draft} from '../customers.ts';
import {followLatestLog} from './drafts.ts';
import {useConfirmDiscard, useUnsavedChanges} from '../shared/UnsavedChanges.tsx';

const emptyDraft = (): Draft => ({
  name: '', address: '', contact: '', phone: '', registration: '', email: '', note: '',
  crm: {tier: 'B', stage: CRM_STAGES[0]},
});
export const toDraft = ({id, version, updated, disabled, ...draft}: Customer): Draft => draft;

export function cleanDraft(draft: Draft): Draft {
  const value = {...draft, name: draft.name.trim()};
  if (!value.language) delete value.language;
  if (!value.currency) delete value.currency;
  if (value.crm) {
    const entries = Object.entries(value.crm).filter(([, v]) => v != null && v !== '');
    value.crm = entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value;
}

export type CustomerDraft = ReturnType<typeof useCustomerDraft>;

export function useCustomerDraft(customers: Customer[]) {
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [changes, setEdit] = useState<{base: Draft; draft: Draft} | null>(null);
  const [duplicate, setDuplicate] = useState<Customer | null>(null);
  const confirmDiscard = useConfirmDiscard();
  const current = drawerId && drawerId !== 'new' ? customers.find(c => c.id === drawerId) : undefined;
  // Until the first edit, follow saved changes (including new follow-up logs) directly.
  const edit = changes && current ? followLatestLog(changes, current.crm) : changes;
  const draft = edit?.draft ?? (drawerId === 'new' ? emptyDraft() : current ? toDraft(current) : null);
  useUnsavedChanges(!!edit);

  function reset(id: string | null) {
    setDrawerId(id);
    setEdit(null);
    setDuplicate(null);
  }

  async function openDrawer(id: string | null) {
    if (drawerId === id || (edit && !(await confirmDiscard()))) return false;
    reset(id);
    return true;
  }

  function setDraft(value: Draft, base = edit?.base ?? draft) {
    setEdit(base && JSON.stringify(value) !== JSON.stringify(base) ? {base, draft: value} : null);
  }

  function applyQuickChange(id: string, patch: Partial<CustomerCrm>) {
    if (id !== drawerId || !edit) return;
    const apply = (d: Draft) => ({...d, crm: {...d.crm, ...patch}});
    setDraft(apply(edit.draft), apply(edit.base));
  }

  return {drawerId, current, draft, base: edit?.base, dirty: !!edit, setDraft, reset, openDrawer,
    duplicate, setDuplicate, applyQuickChange};
}
