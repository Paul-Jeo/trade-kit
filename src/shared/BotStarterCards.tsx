import type {BotStarterPrompt} from '../bot-role-templates.ts';
import {LinearChevronRightIcon} from './LinearIcons.tsx';
export {resolveStarterCards, type StarterCardContext} from './bot-trace-summary.ts';

export function BotStarterCards({
  cards,
  compact = false,
  disabled = false,
  onSelect,
}: {
  cards: readonly [BotStarterPrompt, BotStarterPrompt, BotStarterPrompt];
  compact?: boolean;
  disabled?: boolean;
  onSelect: (prompt: string) => void;
}) {
  return (
    <section
      className={`bot-starter-wrap${compact ? ' is-compact' : ''}`}
      aria-label="试试这样用"
      data-starter-cards="true"
    >
      <span className="bot-starter-heading">试试这样用</span>
      <div className="bot-starter-list">
        {cards.slice(0, 3).map(card => (
          <button
            key={card.id}
            type="button"
            className="bot-starter-card"
            data-starter-card="true"
            disabled={disabled}
            onClick={() => onSelect(card.prompt)}
          >
            <span className="bot-starter-card-title">{card.title}</span>
            <LinearChevronRightIcon size={13} className="bot-starter-card-arrow"/>
          </button>
        ))}
      </div>
    </section>
  );
}
