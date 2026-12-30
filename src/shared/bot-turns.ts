import type {BotChatTurnEvent} from '../bot-desktop-bridge.ts';
import {formatVelaToolLabel} from '../bot-tools.ts';

export interface ScopedRunningTurn {
  chatId: string;
  scopeKey: string;
  turnGen: number;
  runId: string | null;
  status: string;
  streamText: string;
  bridgeGeneration: number | null;
  toolCalls: NonNullable<BotChatTurnEvent['toolCall']>[];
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
      const turn = {chatId, scopeKey, status, turnGen: ++generation, runId: null, streamText: '', bridgeGeneration: null, toolCalls: []};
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
        const tc = {...event.toolCall, label: event.toolCall.label || formatVelaToolLabel(event.toolCall.name)};
        turn.status = tc.status === 'running' ? `正在${tc.label}…` : `${tc.label}${tc.status === 'error' ? '（失败）' : '完成'}`;
        const index = turn.toolCalls.findIndex(item => item.name === tc.name && item.status === 'running');
        turn.toolCalls = index < 0 ? [...turn.toolCalls.slice(-5), tc] : turn.toolCalls.map((item, i) => i === index ? tc : item);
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
