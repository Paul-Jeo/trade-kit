import {lstatSync, readdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {botDirectory, botPath} from './boundaries.mjs';
import {checkedDirectory, digest, readDocument} from './bot-home.mjs';

const roots = {
  Antigravity: '.gemini/config/skills', Agents: '.agents/skills', Codex: '.codex/skills',
  Claude: '.claude/skills', CodeBuddy: '.codebuddy/skills', Kimi: '.kimi/skills',
};

function frontmatter(text) {
  const header = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').match(/^---\n([\s\S]*?)\n---(?:\n|$)/)?.[1];
  if (!header) return null;
  const fields = {};
  for (const [, key, value] of header.matchAll(/^(name|description):[ \t]*([^\n]*(?:\n[ \t]+[^\n]*)*)/gm)) {
    fields[key] = value.replace(/^[>|][-+]?\s*/, '').trim().replace(/^(['"])(.*)\1$/, '$2').replace(/\s+/g, ' ');
  }
  return fields.name && fields.description ? fields : null;
}

function scanReferences(folder) {
  const refs = [];
  let dir, entries;
  try {
    dir = checkedDirectory(botPath(folder, 'references'));
    entries = readdirSync(dir).sort();
  } catch { return refs; }
  for (const name of entries) {
    if (refs.length >= 16) break;
    if (!/^[a-z0-9_][a-z0-9._-]{0,95}\.md$/i.test(name)) continue;
    try {
      const file = botPath(dir, name);
      const text = readDocument(file, 32768);
      if (!text) continue;
      refs.push({name, digest: digest(text)});
    } catch { /* Skip unsafe or unreadable reference files. */ }
  }
  return refs;
}

const builtinNames = new Set(['prospect_research', 'prospect_find', 'prospect_draft',
  'vela-browser', 'vela-crm-analyst', 'vela-followup-strategist', 'vela-quote-assistant']);

export function selectedSkill(skill, ids) {
  return ids.has(skill.id) || skill.source === 'builtin' && skill.legacyIds?.some(id => ids.has(id));
}

export function scanHostSkills({home = homedir(), builtin = join(import.meta.dirname, 'builtin-skills')} = {}) {
  const skills = [];
  for (const [sourceAgent, path] of Object.entries({Vela: builtin, ...roots})) {
    const source = sourceAgent === 'Vela' ? 'builtin' : 'host';
    let dir, entries;
    try {
      dir = checkedDirectory(source === 'builtin' ? path : join(home, path));
      entries = readdirSync(dir).sort();
    } catch { continue; }
    for (const entry of entries) {
      if (skills.length >= 512) break;
      if (!/^[a-z0-9_-][a-z0-9_.-]{0,95}$/i.test(entry)) continue;
      try {
        const folder = botPath(dir, entry);
        if (!lstatSync(folder).isDirectory()) continue;
        const file = botPath(folder, 'SKILL.md');
        const text = readDocument(file, 32768);
        if (!text) continue;
        const meta = frontmatter(text);
        if (!meta || meta.name.length > 100) continue;
        const references = scanReferences(folder);
        const hash = digest(text + '\n' + JSON.stringify(references));
        const isEgoBrowser = [entry, meta.name].some(name => name.toLowerCase() === 'ego-browser');
        // Host ego-browser has been fused into Vela's open-source built-in `vela-browser` skill.
        if (source === 'host' && isEgoBrowser) continue;
        const stable = source === 'builtin' && builtinNames.has(entry);
        const legacy = sourceAgent.toLowerCase() + '-' + digest(entry + ':' + hash).slice(0, 24);
        const id = stable ? 'vela-builtin-' + entry : legacy;
        const legacyIds = stable ? [legacy] : [];
        if (stable && entry === 'vela-crm-analyst') legacyIds.push('vela-f43143b31dca470dadd480f4');
        skills.push({id, legacyIds, source, sourceAgent, name: meta.name, description: meta.description.slice(0, 512),
          path: file, digest: hash, ready: true, requiresFullAccess: false});
      } catch { /* A missing or unsafe package does not hide other skills. */ }
    }
  }
  return {available: true, skills, lastScannedAt: new Date().toISOString(), error: ''};
}

export function materializeSkillsForRun(botHome, enabledSkillIds, targetDir, provider = 'codex') {
  const enabled = new Set(enabledSkillIds);
  const selected = botHome.skills.filter(skill => skill.ready && selectedSkill(skill, enabled)).slice(0, 64);
  if (!selected.length) return {index: '', skillsDir: null};
  const parent = {claude: '.claude', workbuddy: '.codebuddy'}[provider] ?? '.agents';
  const skillsDir = botDirectory(botDirectory(targetDir, parent), 'skills');
  let index = '';
  for (const skill of selected) {
    const folder = checkedDirectory(dirname(skill.path));
    const text = readDocument(botPath(folder, 'SKILL.md'), 32768);
    const references = scanReferences(folder);
    if (!text || digest(text + '\n' + JSON.stringify(references)) !== skill.digest) {
      throw new Error('技能内容已变更，请重新扫描并选择');
    }
    const dir = botDirectory(skillsDir, skill.id);
    writeFileSync(botPath(dir, 'SKILL.md'), text, {flag: 'wx', mode: 0o600});
    if (references.length) {
      const refSrc = checkedDirectory(botPath(folder, 'references'));
      const refDest = botDirectory(dir, 'references');
      for (const ref of references) {
        const refBody = readDocument(botPath(refSrc, ref.name), 32768);
        if (!refBody || digest(refBody) !== ref.digest) throw new Error('技能内容已变更，请重新扫描并选择');
        writeFileSync(botPath(refDest, ref.name), refBody, {flag: 'wx', mode: 0o600});
      }
    }
    const line = '- ' + skill.name + ' (' + skill.id + ') ' + skill.description.slice(0, 160) + '\n';
    if (Buffer.byteLength(index + line) <= 4096) index += line;
  }
  return {skillsDir, index};
}
