export const BOT_QUICK_FIELDS = {
  chat: ['customerId'],
  crm: ['needs', 'cityPort', 'cycle', 'nextAction'],
  orders: ['condition', 'terms'],
  kb: ['topic', 'searchAliases'],
} as const;

export type BotQuickModule = keyof typeof BOT_QUICK_FIELDS;

export interface BotQuickTarget {
  targetModule: BotQuickModule;
  objectId: string;
  companyId?: string; // Required for knowledge base entries.
}

export interface BotQuickActionRequest extends BotQuickTarget {
  managerBotId: string;
  specialistBotId: string;
  changes: Record<string, string>;
}

export interface BotFieldDiff {
  field: string;
  before: string | null;
  after: string;
  action: 'add' | 'fill_empty' | 'update' | 'conflict';
  protectedByManual: boolean;
}

export interface BotDiffPreview extends BotQuickTarget {
  previewId: string;
  expiresAt: string;
  diff: BotFieldDiff[];
}

export interface BotOrchestrationStepInput extends BotQuickTarget {
  specialistBotId: string;
  actionKind: 'inspect' | 'preview';
  changes?: Record<string, string>;
}

export interface BotCreatePlanRequest {
  opId: string;
  managerBotId: string;
  chatId: string;
  contextScopeKey?: string | null;
  goal: string;
  budgetLimit: number; // Each attempt, including a retry, consumes one unit.
  maxDepth: number;
  steps: BotOrchestrationStepInput[];
}

export interface BotOrchestrationStep {
  stepIndex: number;
  input: BotOrchestrationStepInput;
  output: {missingFields: string[]} | BotDiffPreview | null;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';
  errorMessage: string | null;
  attemptCount: number;
  retryable: boolean;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface BotOrchestrationPlan extends Omit<BotCreatePlanRequest, 'steps' | 'opId'> {
  id: string;
  status: 'draft' | 'awaiting_approval' | 'approved' | 'running' | 'partial_failed' | 'completed' | 'rejected' | 'cancelled';
  decisionId: string;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  steps: BotOrchestrationStep[];
}
