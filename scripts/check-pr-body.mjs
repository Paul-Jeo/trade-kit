#!/usr/bin/env node
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const REQUIRED_PR_SECTIONS = [
  {key: 'Why', pattern: /^##\s+Why(?:\s*[·•:\-—].*)?$/i},
  {key: 'What changed', pattern: /^##\s+What\s+changed(?:\s*[·•:\-—].*)?$/i},
  {key: 'Risk & Rollback', pattern: /^##\s+Risk\s*&\s*Rollback(?:\s*[·•:\-—].*)?$/i},
  {key: 'Verification', pattern: /^##\s+Verification(?:\s*[·•:\-—].*)?$/i},
];

function stripHiddenMarkdown(markdown) {
  const withoutComments = String(markdown ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '');
  const lines = withoutComments.split('\n');
  const visible = [];
  let activeFence = null;

  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!activeFence) {
        activeFence = {char: marker[0], len: marker.length};
      } else if (marker[0] === activeFence.char && marker.length >= activeFence.len && trimmed === marker) {
        activeFence = null;
      }
      continue;
    }
    if (!activeFence) visible.push(line);
  }
  return visible;
}

export function validatePrBody(rawBody) {
  const lines = stripHiddenMarkdown(rawBody);
  const sections = new Map();
  let current = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^##\s+/.test(trimmed)) {
      const matched = REQUIRED_PR_SECTIONS.find(s => s.pattern.test(trimmed));
      current = matched ? matched.key : null;
      if (current && !sections.has(current)) sections.set(current, []);
      continue;
    }
    if (current) sections.get(current).push(line);
  }

  const errors = [];
  for (const {key} of REQUIRED_PR_SECTIONS) {
    if (!sections.has(key)) {
      errors.push(`Missing required section heading: "## ${key}"`);
      continue;
    }
    const content = sections
      .get(key)
      .join('\n')
      .replace(/^\s*[-*]\s*\[[ xX]\]\s*$/gm, '')
      .trim();
    if (!content) {
      errors.push(`Empty required section: "## ${key}"`);
    }
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fileArg = process.argv[2];
  const body = fileArg ? readFileSync(fileArg, 'utf8') : (process.env.PR_BODY ?? '');
  const errors = validatePrBody(body);
  if (errors.length) {
    console.error('PR description check failed (follow .github/pull_request_template.md):');
    for (const err of errors) console.error(`  - ${err}`);
    console.error('Fix with `gh pr edit <number> --body-file ...` (PR Description workflow re-runs automatically on edit).');
    process.exit(1);
  }
  console.log('OK PR description contains all 4 required sections (Why, What changed, Risk & Rollback, Verification).');
}
