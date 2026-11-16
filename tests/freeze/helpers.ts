// Shared by the freeze tests (legacy quotation PDFs and Vietnamese order documents).
// The baselines in this folder were produced once with the code at BASELINE_COMMIT,
// before phase 001 changed anything. Do not regenerate them from changed code.
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {translationFields, type Localization} from '../../src/localization.ts';
import type {Quote} from '../../src/domain.ts';

export const BASELINE_COMMIT = '9f87b6c146076c7b6bbba86ac21db89a845efaa7';
export const python = process.env.QUOTE_PYTHON || join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3');
export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const readJson = (name: string) => JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'));

// A fixed made-up translation for each Chinese source; preserved and fixed text follow the worker's rules.
export function fakeLocalization(q: Quote, vi: Record<string, string>): Localization {
  const entries = translationFields(q).map(f => {
    const text = f.fixed ?? (f.mode === 'preserve' || !/[㐀-鿿]/.test(f.source) ? f.source : vi[f.source]);
    if (text === undefined) throw new Error(`no fake translation for ${f.id}: ${f.source}`);
    return {...f, text, origin: (f.fixed ? 'fixed' : 'manual') as 'fixed' | 'manual'};
  });
  return {id: 'freeze', quoteId: q.id, revision: q.revision, version: 1, status: 'succeeded', model: 'freeze', entries};
}

// Renders with the given render.py and returns the PDF bytes.
export function render(script: string, input: unknown, dir: string, name: string) {
  const dest = join(dir, name, 'quote.pdf'); mkdirSync(join(dir, name), {recursive: true});
  const result = spawnSync(python, [script, dest], {input: JSON.stringify(input), encoding: 'utf8', timeout: 120000});
  if (result.status !== 0) throw new Error(`${name}: ${result.error ?? result.stderr}`);
  return readFileSync(dest);
}
export const currentRenderer = resolve('server/pdf/render.py');

// The renderer as it was before this phase, taken from git into a temporary folder.
export function baselineRenderer(dir: string) {
  const folder = join(dir, 'baseline-renderer'); mkdirSync(folder, {recursive: true});
  for (const file of ['render.py', 'style-reference.json']) {
    const r = spawnSync('git', ['show', `${BASELINE_COMMIT}:server/pdf/${file}`], {encoding: 'buffer', maxBuffer: 1 << 26});
    if (r.status !== 0) throw new Error(`git show ${file}: ${r.stderr}`);
    writeFileSync(join(folder, file), r.stdout);
  }
  return join(folder, 'render.py');
}

// Text per page; it depends on the fonts in use, so baselines record a font fingerprint.
export function pdfText(path: string): string[] {
  const code = 'import json,sys\nfrom pypdf import PdfReader\nprint(json.dumps([p.extract_text() or "" for p in PdfReader(sys.argv[1]).pages],ensure_ascii=False))';
  const r = spawnSync(python, ['-c', code, path], {encoding: 'utf8', timeout: 60000});
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}
export function fontFingerprint() {
  const code = `import hashlib,json,os
from pathlib import Path
s=json.loads(Path(${JSON.stringify(resolve('server/pdf/style-reference.json'))}).read_text())
out={}
for k,f in sorted(s['fonts'].items()):
    p=os.environ.get('QUOTE_FONT_'+k.upper(),f['path'])
    if not Path(p).is_file() and f.get('fallback'):p=os.environ.get('QUOTE_FONT_'+f['fallback'].upper(),s['fonts'][f['fallback']]['path'])
    out[k]=hashlib.sha256(Path(p).read_bytes()).hexdigest() if Path(p).is_file() else 'missing'
print(json.dumps(out,sort_keys=True))`;
  const r = spawnSync(python, ['-c', code], {encoding: 'utf8', timeout: 60000});
  if (r.status !== 0) throw new Error(r.stderr);
  return sha256(r.stdout.trim());
}
