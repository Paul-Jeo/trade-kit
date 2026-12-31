import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {
  auditDesignRatchet, auditDesignAntiPatterns, auditUndefinedCssVars, auditDecorativeEmojis, auditCssHexRatchet,
} from '../scripts/check-design-ratchet.mjs';

const guide = 'src/styles/theme/trade-guide.css';
const overview = 'src/overview/OverviewPage.tsx';
const sidebar = 'src/app/GlobalBotSidebar.tsx';
const tab = 'src/chat/ChatBotTab.tsx';
const sheet = 'src/styles/kb-workbench.css';
const panel = 'src/kb/ReviewPanel.tsx';
const read = file => readFileSync(file, 'utf8');

// Batch the negative probes in a virtual workspace. Require the specific rule,
// file and reason so an unrelated failure (e.g. R1) cannot satisfy a test.
const overrides = new Map([
  [sheet, `@media (width > 1px) {
    section {
      color: var(--invented-token, #fff);
      --injected: var(--brand);
      box-shadow: 0 1px 2px var(--brand);
      background: rgba(17, 17, 19, 0.28);
      outline: rgb(1 2 3); fill: hsl(0 0% 0%); stroke: hsla(0,0%,0%,0);
      background: linear-gradient(red, blue), radial-gradient(red, blue), conic-gradient(red, blue);
      background-color: oklch(1 0 0);
      border-color: color-mix(in srgb, var(--ink), var(--bg));
      font-size: 13px; font-weight: 550;
      padding: 8px 12px; gap: 6px; margin-inline-end: 0.75rem;
      transition: background-color 0.12s ease;
      animation-duration: 80ms;
    }
  }`],
  [guide, read(guide).trimEnd() + '\narticle {color: var(--tone-sky-bg)}\n'],
  [overview, read(overview) + '\nconst extra = <button className="crm-pill" />;'],
  [panel, `import {Warning} from '@phosphor-icons/react';
    export const panel = <div role={'dialog'} style={{'--custom': 'x', backgroundColor: 'red', fontSize: 13} as CSSProperties}>
      <span style={{color, background: 'red', border: 0, borderColor: 'var(--fake, red)', boxShadow: 'none'}} />
      <Warning weight="fill" />
      <button>BotScope</button><input type="text" placeholder={'幂等'} />
      <select aria-label="BotID" /><textarea title="ChatID" />
      <Input label={ok ? 'SOUL.md' : 'MEMORY.md'} />
      <p>{'Webhook'} 100 tokens</p>
    </div>;`],
  [sidebar, read(sidebar) + '\nconst extra = <BotStarterCards />;'],
  [tab, read(tab) + `
    import {QuickIntentList as List} from './actions';
    const more = <div className="gbot-empty">{items.map(item => <Btn>{item}</Btn>)}</div>;`],
]);

let failures;
function rejected(rule, file, ...reasons) {
  failures ??= auditDesignRatchet(overrides);
  const messages = failures.filter(v => v.includes('[' + rule + ']') && v.includes(file));
  for (const reason of reasons) {
    assert.ok(messages.some(v => v.includes(reason)), `${rule} ${file} should report ${reason}: ${messages.join('\n')}`);
  }
}

test('the live workspace meets the v1.2.0 ceilings', () => {
  assert.deepEqual(auditDesignRatchet(), []);
});

test('R1 rejects new sheets and even one extra line in an existing sheet', () => {
  rejected('R1', sheet, 'src/shared/ui.tsx');
  rejected('R1', guide, 'lines');
});
test('R2 rejects fallback references and CSS or JSX custom property injection', () => {
  rejected('R2', sheet, '--invented-token', '--injected');
  rejected('R2', panel, '--custom', '--fake');
});
test('R3 locks color functions, shadows and inline visual properties separately', () => {
  rejected('R3', sheet, 'rgba', 'color-mix', 'box-shadow');
  rejected('R3', sheet, 'rgb ', 'hsl ', 'hsla ', 'oklch', 'linear-gradient', 'radial-gradient', 'conic-gradient');
  rejected('R3', panel, 'inline color', 'inline background ', 'backgroundColor', 'border ', 'borderColor', 'boxShadow', 'fontSize');
});
test('R3 does not spend historical hex headroom in an existing stylesheet', () => {
  const chat = 'src/styles/chat.css';
  const errors = auditCssHexRatchet(new Map([[chat, read(chat) + 'a { color: #abc; }']]));
  assert.ok(errors.some(v => v.includes(chat)));
});
test('R4 locks both size and weight', () => {
  rejected('R4', sheet, 'font-size', 'font-weight');
});
test('R5 catches mixed shorthand values, gaps and logical sides', () => {
  rejected('R5', sheet, 'padding', 'gap', 'margin-inline-end');
});
test('R6 prevents expanding legacy palette use outside CRM', () => {
  rejected('R6', guide, '--tone-');
  rejected('R6', overview, 'crm-pill');
});
test('R7 checks each native control and dialog in new and existing files', () => {
  rejected('R7', panel, 'button', 'input', 'select', 'textarea', 'dialog');
  rejected('R7', overview, 'button');
});
test('R8 rejects new Phosphor imports and solid icons independently', () => {
  rejected('R8', panel, '@phosphor-icons/react', 'fill');
});
test('R9 catches sidebar components, aliased imports, repeated prompts and visible jargon', () => {
  rejected('R9', sidebar, 'BotStarterCards');
  rejected('R9', tab, 'QuickIntentList', 'gbot-empty');
  rejected('R9', panel, 'BotScope', '幂等', 'BotID', 'ChatID', 'SOUL.md', 'MEMORY.md', 'Webhook', 'tokens');
});
test('R10 rejects literal times in motion shorthands and longhands', () => {
  rejected('R10', sheet, 'transition', 'animation-duration');
});

test('legacy debt cannot move to another weight selector, file or control type', () => {
  const result = auditDesignRatchet(new Map([
    [guide, read(guide).replace('.tg-rm-quick-link {', 'aside {')],
    [sidebar, read(sidebar).replace('  ArrowUp,', '  ArrowUp, Star,') + '\nconst extra = <Warning weight={"fill"} />;'],
    ['src/shared/Probe.fixture.tsx', 'const test = <input />;'],
    [overview, read(overview).replace(/<button\b/, '<input').replace('</button>', '</input>')],
  ]));
  for (const [file, reason] of [
    [guide, 'font-weight'], [sidebar, 'bindings'], [sidebar, 'fill'],
    ['src/shared/Probe.fixture.tsx', 'R7'], [overview, 'input 1 > ceiling 0'],
  ]) {
    assert.ok(result.some(v => v.includes(file) && v.includes(reason)), file + ' ' + reason);
  }
});

test('standalone guards reject nested fallbacks and fixed prompt groups', () => {
  const problems = auditUndefinedCssVars(new Map([
    [guide, 'a { color: var(--brand, var(--missing, var(--ink))); }'],
  ]));
  assert.ok(problems.some(v => v.includes('--missing')));
  const prompts = auditDesignAntiPatterns(new Map([
    [sidebar, '<section className="gbot-empty"><Btn/><Btn/><PromptPills/></section>'],
  ]));
  assert.ok(prompts.some(v => v.includes('PromptPills')));
  assert.ok(prompts.some(v => v.includes('gbot-empty')));
  assert.match(auditDecorativeEmojis(new Map([[panel, '✨']]))[0], /LinearIcons/);
});

test('valid primitives, hidden code, comments, tokens and grid values stay clean', () => {
  const css = `/* gap: 3px */ article { content: "rgba(0,0,0,1)"; padding: 0 var(--sp-1) 16px auto;
    margin-block: -1px 0px; gap: 8px; font-weight: 500; font-size: var(--fs-14);
    box-shadow: var(--shadow-pop); transition: opacity var(--t-quick); color: var(--ink, var(--brand)); }`;
  const jsx = `// <button>Webhook</button>
    const BotScope = 'tokens';
    const clean = <Modal title="详情"><Btn onClick={() => log('BotID')}>保存</Btn>
      <Input label="联系人" /><div style={{width: 24}} /></Modal>;`;
  assert.deepEqual(auditDesignRatchet(new Map([
    [guide, read(guide).trimEnd() + css.replaceAll('\n', ' ')],
    [panel, jsx],
    [overview, read(overview).replace(/<button\b/, '<Btn').replace('</button>', '</Btn>')],
  ])), []);
});
