// Measure source only. The approved ceilings live in design-baseline.mjs and
// must never be learned from the checkout being inspected.
import {parseSync} from 'vite';

const COLOR = /\b(?:rgba?|hsla?|oklch|color-mix|(?:repeating-)?(?:linear|radial|conic)-gradient)(?=\s*\()/gi;
const SPACING = /^(?:(?:margin|padding)(?:-(?:top|right|bottom|left|(?:inline|block)(?:-start|-end)?))?|(?:row-|column-)?gap)$/;
const TIME = /(?:^|[^\w.])(?:\d*\.)?\d+m?s\b/gi;
const PALETTE = /--tone-|\bcrm-(?:pill|dot)\b/g;
const JARGON = /BotScope|SOUL\.md|MEMORY\.md|幂等|BotID|ChatID|Webhook|\btokens\b/gi;
const VISUAL = /^(?:color|background|backgroundColor|border|borderColor|boxShadow|fontSize)$/;
const SIDEBARS = new Set(['src/app/GlobalBotSidebar.tsx', 'src/chat/ChatBotTab.tsx']);
const PROMPT = /starter|quick[-_]?intent|prompt[-_]?pill/i;

function grid(value) {
  if (/^(?:0|auto|inherit|-1px|var\(--(?:sp-[1-4]|head-h|sidebar-w)\))$/.test(value)) return true;
  return /^-?\d+(?:\.\d+)?px$/i.test(value) && parseFloat(value) % 8 === 0;
}

function scanCss(file, {selectors, declarations}, {hit, inspect, palette}) {
  for (const selector of selectors) palette(selector);
  for (const {selector, text} of declarations) {
    const colon = text.indexOf(':');
    if (colon < 0) continue;
    const key = text.slice(0, colon).trim();
    const prop = key.toLowerCase();
    const value = text.slice(colon + 1).replace(/!\s*important\s*$/i, '').trim();
    if (key.startsWith('--')) hit('R2 property ' + key);
    inspect(value);
    // Trade Guide has five pre-existing references. Pin them to the original
    // selectors and values, not a transferable permission for the whole page.
    palette(text, selector);
    if (prop === 'box-shadow' && !/^(?:none|var\(--shadow-(?:pop|paper)\))$/.test(value)) {
      hit('R3 box-shadow');
    }
    if (prop === 'font-size' && !/^(?:inherit|var\(--fs-(?:12|14|16|20)\))$/.test(value)) {
      hit('R4 font-size ' + value);
    }
    if (prop === 'font-weight' && !/^(?:400|500|600|normal|inherit)$/.test(value)) {
      // #93 removed one 550 and introduced another on a different selector.
      hit(`R4 font-weight ${value} on ${selector}`);
    }
    if (SPACING.test(prop) && !value.split(/\s+/).every(grid)) hit('R5 ' + prop);
    if (file !== 'src/styles/theme/tokens.css' && /^(?:transition|animation)(?:-duration|-delay)?$/.test(prop)) {
      for (const _ of value.matchAll(TIME)) hit('R10 ' + prop);
    }
  }
}

function walk(node, visit, parent) {
  if (!node?.type || visit(node, parent) === false) return;
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) walk(item, visit, node);
    } else if (child?.type) walk(child, visit, node);
  }
}

function literal(node) {
  if (node.type === 'TemplateElement') return node.value.cooked ?? node.value.raw;
  if (node.type === 'Literal' || node.type === 'JSXText') return typeof node.value === 'string' ? node.value : '';
  return '';
}

// Only inspect strings that can reach the rendered value. Don't treat event
// handlers, conditions, property names or nested JSX attributes as visible copy.
function visible(node, check) {
  if (!node) return;
  switch (node.type) {
    case 'JSXExpressionContainer':
    case 'TSAsExpression':
    case 'TSNonNullExpression':
      return visible(node.expression, check);
    case 'ConditionalExpression':
      visible(node.consequent, check);
      return visible(node.alternate, check);
    case 'LogicalExpression':
      if (node.operator !== '&&') visible(node.left, check);
      return visible(node.right, check);
    case 'BinaryExpression':
      if (node.operator !== '+') return;
      visible(node.left, check);
      return visible(node.right, check);
    case 'TemplateLiteral':
      for (const item of [...node.quasis, ...node.expressions]) visible(item, check);
      return;
    case 'ArrayExpression':
      for (const item of node.elements) visible(item, check);
      return;
    default:
      if (literal(node)) check(literal(node));
  }
}

function checkSidebar(node, source, hit) {
  const text = n => source.slice(n.start, n.end);
  if (node.type === 'ImportDeclaration' || node.type === 'ImportExpression') {
    const names = new Set([node.source.value, ...(node.specifiers ?? []).flatMap(s => [s.imported?.name, s.local.name])]);
    for (const name of names) if (name && PROMPT.test(name)) hit('R9 ' + name);
  }
  if (node.type !== 'JSXElement') return;
  const opening = node.openingElement;
  const tag = text(opening.name);
  if (PROMPT.test(tag)) hit('R9 ' + tag);
  const classes = opening.attributes.find(a => a.name?.name === 'className');
  if (!classes) return;
  const value = text(classes);
  if (PROMPT.test(value)) hit('R9 prompt cards');
  if (!/gbot-empty|(?:prompt|intent|suggestion).*(?:grid|cards)/i.test(value)) return;
  let buttons = 0;
  let repeated = false;
  walk(node, child => {
    if (child.type === 'CallExpression' && child.callee.property?.name === 'map') repeated = true;
    if (child.type === 'JSXOpeningElement' && /^(?:button|Btn|IconBtn|\w*Button)$/.test(text(child.name))) buttons++;
  });
  if (buttons > 1 || (buttons && repeated)) hit('R9 gbot-empty prompt grid');
}

function scanTsx(file, source, {hit, inspect, palette}) {
  const {program, errors} = parseSync(file, source);
  if (errors.length) hit('R7 cannot parse JSX: ' + errors[0].message);
  const copy = text => {
    for (const [word] of text.matchAll(JARGON)) hit('R9 ' + word);
  };
  walk(program, (node, parent) => {
    if (SIDEBARS.has(file)) checkSidebar(node, source, hit);
    const str = literal(node);
    if (str) {
      palette(str, parent?.type === 'TemplateLiteral' ? source.slice(parent.start, parent.end) : str);
      if (/var\(/i.test(str)) inspect(str, false);
    }
    if (node.type === 'JSXText' || (node.type === 'JSXExpressionContainer' && parent.type !== 'JSXAttribute')) {
      visible(node, copy);
    }
    if (node.type === 'JSXOpeningElement' && file !== 'src/shared/ui.tsx') {
      const tag = node.name.name;
      if (['button', 'input', 'select', 'textarea'].includes(tag)) hit('R7 ' + tag);
    }
    if (node.source?.value === '@phosphor-icons/react' ||
        (node.type === 'CallExpression' && node.callee.name === 'require' && node.arguments[0]?.value === '@phosphor-icons/react')) {
      hit('R8 @phosphor-icons/react');
      for (const _ of node.specifiers ?? []) hit('R8 Phosphor bindings');
    }
    if (node.type !== 'JSXAttribute') return;
    const name = node.name.name;
    if (['title', 'label', 'placeholder', 'aria-label'].includes(name)) visible(node.value, copy);
    if (name === 'role' && file !== 'src/shared/ui.tsx') {
      visible(node.value, val => { if (val === 'dialog') hit('R7 dialog'); });
    }
    if (name === 'weight') visible(node.value, val => { if (val === 'fill') hit('R8 fill'); });
    if (name === 'style') {
      walk(node.value, child => {
        if (child.type === 'Property') {
          const prop = child.key.name ?? literal(child.key);
          if (prop.startsWith('--')) hit('R2 property ' + prop);
          if (VISUAL.test(prop)) hit('R3 inline ' + prop);
        }
        const val = literal(child);
        if (val) inspect(val, true, false);
      });
    }
  });
}

export function measureDesign(file, source, css) {
  const counts = {};
  const references = [];
  const hit = metric => { counts[metric] = (counts[metric] ?? 0) + 1; };
  function inspect(value, colors = true, vars = true) {
    if (colors) {
      for (const [fn] of value.matchAll(COLOR)) hit('R3 ' + fn.toLowerCase());
    }
    if (vars) {
      for (const [, name] of value.matchAll(/\bvar\(\s*(--[\w-]+)\s*[,)]/gi)) references.push(name);
    }
  }
  function palette(value, context) {
    for (const [name] of value.matchAll(PALETTE)) {
      let key = 'R6 ' + name;
      if (file === 'src/styles/theme/trade-guide.css') key += ' ' + context + ' ' + value;
      if (file === 'src/overview/OverviewPage.tsx') key += ' ' + context;
      hit(key);
    }
  }
  const hooks = {hit, inspect, palette};
  if (css) scanCss(file, css, hooks);
  else scanTsx(file, source, hooks);
  return {counts, references};
}
