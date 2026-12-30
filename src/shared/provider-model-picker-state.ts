import type {BotEffortLevel, BotProviderId, BotProviderSummary} from '../bot-desktop-bridge.ts';
import {findProviderModel, resolveSwitchedEffort} from '../bot-models.ts';
import type {BotProfile} from '../bot-types.ts';
import type {BotProfileUpdatePatch} from './bots-client.ts';

export type ModelPickerPreference = {
  provider: BotProviderId;
  model: string;
  effort: BotEffortLevel | null;
  thinkingEnabled: boolean;
};

export type ProviderModelPickerChange =
  | {
      kind: 'model';
      provider: BotProviderId;
      model: string;
      effort: BotEffortLevel | null;
      thinkingEnabled?: boolean;
    }
  | {kind: 'effort'; effort: BotEffortLevel}
  | {kind: 'thinking'; thinkingEnabled: boolean};

export function resolvePickerModelSelection({
  providers,
  currentProvider,
  nextProvider,
  nextModelId,
  effort,
  storedEffort,
  thinkingEnabled,
  storedThinkingEnabled,
  defaultEffortMode,
}: {
  providers: readonly BotProviderSummary[];
  currentProvider: BotProviderId;
  nextProvider: BotProviderId;
  nextModelId: string;
  effort: BotEffortLevel | null;
  storedEffort?: BotEffortLevel | null;
  thinkingEnabled: boolean;
  storedThinkingEnabled?: boolean | null;
  defaultEffortMode: 'low' | 'model-default';
}): {
  preference: ModelPickerPreference;
  change: Extract<ProviderModelPickerChange, {kind: 'model'}>;
} {
  const summary = providers.find(p => p.id === nextProvider);
  const nextCap = findProviderModel(nextProvider, nextModelId, summary?.models);
  const fallbackEffort =
    defaultEffortMode === 'low' && nextCap.efforts.some(e => e.value === 'low')
      ? 'low'
      : nextCap.defaultEffort;
  const seedEffort = storedEffort !== undefined ? storedEffort : effort;
  const nextEffort =
    nextCap.thinkingMode === 'effort'
      ? resolveSwitchedEffort(seedEffort ?? fallbackEffort, nextCap)
      : null;
  const hasStoredThinking = storedThinkingEnabled !== undefined && storedThinkingEnabled !== null;
  const defaultThinking =
    defaultEffortMode === 'model-default'
      ? (nextCap.defaultThinkingEnabled ?? true)
      : false;
  const nextThinking =
    nextCap.thinkingMode === 'boolean'
      ? (hasStoredThinking
          ? storedThinkingEnabled
          : (nextProvider === currentProvider ? thinkingEnabled : defaultThinking))
      : undefined;

  return {
    preference: {
      provider: nextProvider,
      model: nextCap.id,
      effort: nextEffort,
      thinkingEnabled: nextThinking ?? false,
    },
    change: {
      kind: 'model',
      provider: nextProvider,
      model: nextCap.id,
      effort: nextEffort,
      ...(nextThinking !== undefined ? {thinkingEnabled: nextThinking} : {}),
    },
  };
}

export function botPatchFromModelPickerChange(change: ProviderModelPickerChange): BotProfileUpdatePatch {
  if (change.kind === 'effort') {
    return {effort: change.effort};
  }
  if (change.kind === 'thinking') {
    return {thinkingEnabled: change.thinkingEnabled};
  }
  return {
    agent: change.provider,
    model: change.model,
    effort: change.effort,
    ...(change.thinkingEnabled !== undefined ? {thinkingEnabled: change.thinkingEnabled} : {}),
  };
}

export function resolveQueuedBotModelPatch({
  latestBot,
  providers,
  change,
}: {
  latestBot: Pick<BotProfile, 'agent' | 'model' | 'effort' | 'reasoningEffort' | 'thinkingEnabled'>;
  providers: readonly BotProviderSummary[];
  change: ProviderModelPickerChange;
}): BotProfileUpdatePatch {
  if (change.kind !== 'model') {
    return botPatchFromModelPickerChange(change);
  }
  const {change: freshChange} = resolvePickerModelSelection({
    providers,
    currentProvider: latestBot.agent || 'codex',
    nextProvider: change.provider,
    nextModelId: change.model,
    effort: latestBot.effort ?? null,
    storedEffort: latestBot.effort ?? latestBot.reasoningEffort ?? null,
    thinkingEnabled: Boolean(latestBot.thinkingEnabled),
    storedThinkingEnabled: latestBot.thinkingEnabled ?? null,
    defaultEffortMode: 'model-default',
  });
  return botPatchFromModelPickerChange(freshChange);
}

export function computePopoverHorizontalLayout({
  rect,
  boundsLeft,
  boundsRight,
  align,
}: {
  rect: {left: number; right: number};
  boundsLeft: number;
  boundsRight: number;
  align: 'left' | 'right';
}): {maxWidth: number; shiftX: number} {
  const availW = Math.max(180, Math.floor(boundsRight - boundsLeft));
  const currentW = Math.max(0, rect.right - rect.left);
  const width = Math.min(currentW, availW);
  const effectiveLeft =
    currentW > availW
      ? (align === 'right' ? rect.right - width : rect.left)
      : rect.left;
  const effectiveRight = effectiveLeft + width;

  let shiftX = 0;
  if (effectiveLeft < boundsLeft) {
    shiftX = Math.min(boundsLeft - effectiveLeft, boundsRight - effectiveRight);
  } else if (effectiveRight > boundsRight) {
    shiftX = Math.max(boundsRight - effectiveRight, boundsLeft - effectiveLeft);
  }
  return {maxWidth: availW, shiftX: Math.round(shiftX)};
}

export function createSerialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T,>(task: () => Promise<T>): Promise<T> => {
    const next = tail.then(task, task);
    tail = next.then(() => undefined, () => undefined);
    return next;
  };
}

export function createBotProfileQueue<T extends {id: string}>(invalidate: () => void) {
  const enqueue = createSerialQueue();
  const pending = new Map<string, {remaining: number; latest?: T; pendingProfileInvalidate: boolean}>();
  const committedAt = new Map<string, number>();
  let generation = 0;

  return {
    // A workspace read may finish after several queued PATCHes, including while other workspace data loads.
    captureRead() {
      const startedAt = generation;
      return (current: T[], incoming: T[]) => incoming.map(profile => {
        const id = profile.id;
        if (!pending.has(id) && (committedAt.get(id) ?? 0) <= startedAt) return profile;
        return current.find(bot => bot.id === id) ?? pending.get(id)?.latest ?? profile;
      });
    },
    update(id: string, save: (latest?: T) => Promise<T | undefined>) {
      const batch = pending.get(id) ?? {remaining: 0, pendingProfileInvalidate: false};
      batch.remaining++;
      pending.set(id, batch);
      return enqueue(async () => {
        try {
          const updated = await save(batch.latest);
          if (!updated) return;
          batch.latest = updated;
          committedAt.set(id, ++generation);
          batch.pendingProfileInvalidate = true;
        } finally {
          if (--batch.remaining === 0) {
            pending.delete(id);
            if (batch.pendingProfileInvalidate) invalidate();
          }
        }
      });
    },
  };
}
