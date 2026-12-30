import type {BotChatTurnEvent, BotTurnTokenUsage} from '../bot-desktop-bridge.ts';
import type {BotMessageTrace, BotMessageTraceStep} from '../bot-types.ts';
import {formatVelaToolLabel} from '../bot-tools.ts';

export interface ScopedRunningTurn {
  chatId: string;
  scopeKey: string;
  turnGen: number;
  runId: string | null;
  status: string;
  streamText: string;
  bridgeGeneration: number | null;
  startedAt: string;
  toolCalls: BotMessageTraceStep[];
}

export function buildTurnTrace(
  turn: Pick<ScopedRunningTurn, 'runId' | 'toolCalls'> | null | undefined,
  usage?: BotTurnTokenUsage | null,
): BotMessageTrace | null {
  if (!turn || (!turn.toolCalls.length && !usage)) return null;
  const now = new Date().toISOString();
  return {
    runId: turn.runId || `turn-${Date.now()}`,
    steps: turn.toolCalls.slice(0, 40).map(step => ({
      name: step.name,
      label: step.label,
      status: step.status === 'running' ? 'done' : step.status,
      startedAt: step.startedAt,
      finishedAt: step.finishedAt ?? now,
    })),
    ...(usage ? {usage} : {}),
  };
}

export function createBotTurns() {
  let turns: Record<string, ScopedRunningTurn> = {};
  let generation = 0;
  const listeners = new Set<() => void>();
  function publish(next: typeof turns) {
    turns = next;
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => turns,
    reset: () => publish({}),
    begin(chatId: string, scopeKey: string, status: string) {
      const turn: ScopedRunningTurn = {
        chatId,
        scopeKey,
        status,
        turnGen: ++generation,
        runId: null,
        streamText: '',
        bridgeGeneration: null,
        startedAt: new Date().toISOString(),
        toolCalls: [],
      };
      publish({...turns, [chatId]: turn});
      return turn;
    },
    receive(event: BotChatTurnEvent) {
      const active = turns[event.chatId];
      if (!active || (event.kind !== 'started' && event.kind !== 'status')) return;
      if (active.bridgeGeneration !== null && event.generation < active.bridgeGeneration) return;
      if (active.runId && event.runId && event.runId !== active.runId) return;
      const turn = {...active, runId: event.runId || active.runId, bridgeGeneration: event.generation};
      if (event.toolCall) {
        const ts = event.updatedAt || new Date().toISOString();
        const label = event.toolCall.label || formatVelaToolLabel(event.toolCall.name);
        turn.status = event.toolCall.status === 'running' ? `正在${label}…` : `${label}${event.toolCall.status === 'error' ? '（失败）' : '完成'}`;
        const index = turn.toolCalls.findIndex(item => item.name === event.toolCall!.name && item.status === 'running');
        if (index < 0) {
          const step: BotMessageTraceStep = {
            ...event.toolCall,
            label,
            startedAt: ts,
            ...(event.toolCall.status !== 'running' ? {finishedAt: ts} : {}),
          };
          turn.toolCalls = [...turn.toolCalls.slice(-19), step];
        } else {
          turn.toolCalls = turn.toolCalls.map((item, i) =>
            i === index
              ? {
                  ...item,
                  ...event.toolCall!,
                  label,
                  finishedAt: event.toolCall!.status === 'running' ? item.finishedAt : ts,
                }
              : item,
          );
        }
      } else if (event.text === '正在思考…') turn.status = event.text;
      else if (event.text) turn.streamText = event.text;
      publish({...turns, [event.chatId]: turn});
    },
    finish(turn: ScopedRunningTurn) {
      if (turns[turn.chatId]?.turnGen !== turn.turnGen) return;
      const next = {...turns};
      delete next[turn.chatId];
      publish(next);
    },
  };
}

export const botTurns = createBotTurns();
