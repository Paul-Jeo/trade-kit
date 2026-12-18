import {useRef, useState} from 'react';
import type {CrmActiveTier, CrmProfile} from '../crm-domain.ts';
import {uid, type Customer} from '../domain.ts';
import type {CustomerInput as Draft} from '../customers.ts';
import {useConfirmDiscard, useUnsavedChanges} from '../shared/UnsavedChanges.tsx';

export type CrmProfileDraft = {
  tier: CrmActiveTier | '';
  owner: string;
  nextFollowup: string;
  nextAction: string;
  cityPort: string;
  cycle: string;
  needs: string;
  latestSummary: string;
  doNotContact: boolean;
};

export const EMPTY_CRM_BASE: CrmProfileDraft = {
  tier: '',
  owner: '',
  nextFollowup: '',
  nextAction: '',
  cityPort: '',
  cycle: '',
  needs: '',
  latestSummary: '',
  doNotContact: false,
};

const emptyMasterDraft = (): Draft => ({
  name: '',
  address: '',
  contact: '',
  phone: '',
  registration: '',
  email: '',
  note: '',
});

const emptyNewCrmDraft = (): CrmProfileDraft => ({
  ...EMPTY_CRM_BASE,
  tier: 'B',
});

export function toMasterDraft(customer: Customer): Draft {
  const {name, address, contact, phone, registration, email, note, language, currency} = customer;
  const draft: Draft = {name, address, contact, phone, registration, email, note};
  if (language) draft.language = language;
  if (currency) draft.currency = currency;
  return draft;
}

export function toCrmDraft(profile?: CrmProfile): CrmProfileDraft {
  if (!profile) return {...EMPTY_CRM_BASE};
  return {
    tier: profile.tier ?? '',
    owner: profile.owner ?? '',
    nextFollowup: (profile.nextFollowup ?? '').slice(0, 10),
    nextAction: profile.nextAction ?? '',
    cityPort: profile.cityPort ?? '',
    cycle: profile.cycle ?? '',
    needs: profile.needs ?? '',
    latestSummary: profile.latestSummary ?? '',
    doNotContact: Boolean(profile.doNotContact),
  };
}

export function cleanMasterDraft(draft: Draft): Draft {
  const value: Draft = {
    name: draft.name.trim(),
    address: draft.address,
    contact: draft.contact,
    phone: draft.phone,
    registration: draft.registration,
    email: draft.email,
    note: draft.note,
  };
  if (draft.language) value.language = draft.language;
  if (draft.currency) value.currency = draft.currency;
  return value;
}

export type CustomerDraft = ReturnType<typeof useCustomerDraft>;

export function useCustomerDraft(customers: Customer[], profiles: readonly CrmProfile[]) {
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [masterEdit, setMasterEdit] = useState<{base: Draft; draft: Draft} | null>(null);
  const [crmEdit, setCrmEdit] = useState<{base: CrmProfileDraft; draft: CrmProfileDraft} | null>(null);
  const [duplicate, setDuplicate] = useState<Customer | null>(null);
  const pendingCreateIdRef = useRef<string | null>(null);
  const inFlightMasterRef = useRef<{base: Draft; submitted: Draft} | null>(null);
  const inFlightCrmRef = useRef<{base: CrmProfileDraft; submitted: CrmProfileDraft} | null>(null);
  const confirmDiscard = useConfirmDiscard();

  const current = drawerId && drawerId !== 'new' ? customers.find(c => c.id === drawerId) : undefined;
  const currentProfile = drawerId && drawerId !== 'new' ? profiles.find(p => p.customerId === drawerId) : undefined;

  const masterDraft = masterEdit?.draft ?? (drawerId === 'new' ? emptyMasterDraft() : current ? toMasterDraft(current) : null);
  const crmDraft = crmEdit?.draft ?? (drawerId === 'new' ? emptyNewCrmDraft() : currentProfile ? toCrmDraft(currentProfile) : drawerId ? {...EMPTY_CRM_BASE} : null);

  const latestMasterDraftRef = useRef<Draft | null>(masterDraft);
  const latestCrmDraftRef = useRef<CrmProfileDraft | null>(crmDraft);
  latestMasterDraftRef.current = masterDraft;
  latestCrmDraftRef.current = crmDraft;

  const masterDirty = Boolean(masterEdit);
  const crmDirty = Boolean(crmEdit);
  const dirty = masterDirty || crmDirty;
  useUnsavedChanges(dirty);

  function ensurePendingCreateId(): string {
    if (!pendingCreateIdRef.current) pendingCreateIdRef.current = uid();
    return pendingCreateIdRef.current;
  }

  function reset(id: string | null) {
    setDrawerId(id);
    setMasterEdit(null);
    setCrmEdit(null);
    setDuplicate(null);
    pendingCreateIdRef.current = id === 'new' ? uid() : null;
    inFlightMasterRef.current = null;
    inFlightCrmRef.current = null;
  }

  function resetMasterIfUnchanged(submitted: Draft) {
    setDuplicate(null);
    const latest = latestMasterDraftRef.current;
    if (!latest || JSON.stringify(latest) === JSON.stringify(submitted)) {
      setMasterEdit(null);
    } else {
      setMasterEdit({base: submitted, draft: latest});
    }
  }

  function resetCrmIfUnchanged(submitted: CrmProfileDraft) {
    const latest = latestCrmDraftRef.current;
    if (!latest || JSON.stringify(latest) === JSON.stringify(submitted)) {
      setCrmEdit(null);
    } else {
      setCrmEdit({base: submitted, draft: latest});
    }
  }

  function beginMasterSave(submitted: Draft, base?: Draft) {
    inFlightMasterRef.current = {
      base: base ?? masterEdit?.base ?? (drawerId === 'new' ? emptyMasterDraft() : submitted),
      submitted,
    };
  }

  function endMasterSave(submitted: Draft, saved: boolean) {
    const prev = inFlightMasterRef.current;
    inFlightMasterRef.current = null;
    if (saved) {
      resetMasterIfUnchanged(submitted);
    } else if (prev) {
      const latest = latestMasterDraftRef.current;
      if (latest) setMasterEdit({base: prev.base, draft: latest});
    }
  }

  function beginCrmSave(submitted: CrmProfileDraft, base?: CrmProfileDraft) {
    inFlightCrmRef.current = {
      base: base ?? crmEdit?.base ?? (drawerId === 'new' ? emptyNewCrmDraft() : submitted),
      submitted,
    };
  }

  function endCrmSave(submitted: CrmProfileDraft, saved: boolean) {
    const prev = inFlightCrmRef.current;
    inFlightCrmRef.current = null;
    if (saved) {
      resetCrmIfUnchanged(submitted);
    } else if (prev) {
      const latest = latestCrmDraftRef.current;
      if (latest && JSON.stringify(latest) !== JSON.stringify(prev.base)) {
        setCrmEdit({base: prev.base, draft: latest});
      } else {
        setCrmEdit(null);
      }
    }
  }

  function clearInFlightSaves() {
    inFlightMasterRef.current = null;
    inFlightCrmRef.current = null;
  }

  function promoteNewToExisting(createdId: string, submittedMaster: Draft, pendingCrm?: CrmProfileDraft) {
    pendingCreateIdRef.current = null;
    inFlightMasterRef.current = null;
    setDrawerId(createdId);
    resetMasterIfUnchanged(submittedMaster);
    const latestCrm = latestCrmDraftRef.current;
    if (pendingCrm) {
      inFlightCrmRef.current = {base: {...EMPTY_CRM_BASE}, submitted: pendingCrm};
      setCrmEdit({base: {...EMPTY_CRM_BASE}, draft: latestCrm ?? pendingCrm});
    } else {
      inFlightCrmRef.current = null;
      if (latestCrm && JSON.stringify(latestCrm) !== JSON.stringify(EMPTY_CRM_BASE)) {
        setCrmEdit({base: {...EMPTY_CRM_BASE}, draft: latestCrm});
      } else {
        setCrmEdit(null);
      }
    }
  }

  async function openDrawer(id: string | null) {
    if (drawerId === id || (dirty && !(await confirmDiscard()))) return false;
    reset(id);
    return true;
  }

  function setMasterDraft(value: Draft) {
    const inFlight = inFlightMasterRef.current;
    const base = masterEdit?.base ?? inFlight?.base ?? masterDraft;
    latestMasterDraftRef.current = value;
    if (inFlight) {
      setMasterEdit({base: base ?? value, draft: value});
      return;
    }
    const storeValue = current ? toMasterDraft(current) : null;
    const differsFromBase = Boolean(base && JSON.stringify(value) !== JSON.stringify(base));
    const differsFromStore = Boolean(storeValue && JSON.stringify(value) !== JSON.stringify(storeValue));
    setMasterEdit(differsFromBase || differsFromStore ? {base: base ?? value, draft: value} : null);
  }

  function setCrmDraft(value: CrmProfileDraft) {
    const inFlight = inFlightCrmRef.current;
    const base = crmEdit?.base ?? inFlight?.base ?? crmDraft;
    latestCrmDraftRef.current = value;
    if (inFlight) {
      setCrmEdit({base: base ?? value, draft: value});
      return;
    }
    setCrmEdit(base && JSON.stringify(value) !== JSON.stringify(base) ? {base, draft: value} : null);
  }

  return {
    drawerId,
    current,
    currentProfile,
    masterDraft,
    crmDraft,
    masterBase: masterEdit?.base,
    crmBase: crmEdit?.base,
    masterDirty,
    crmDirty,
    dirty,
    setMasterDraft,
    setCrmDraft,
    reset,
    resetMasterIfUnchanged,
    resetCrmIfUnchanged,
    beginMasterSave,
    endMasterSave,
    beginCrmSave,
    endCrmSave,
    clearInFlightSaves,
    promoteNewToExisting,
    ensurePendingCreateId,
    openDrawer,
    duplicate,
    setDuplicate,
  };
}
