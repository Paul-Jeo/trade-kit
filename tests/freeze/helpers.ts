import {createHash} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {templatePython as python} from '../../server/templates/engine.ts';
import {join, resolve} from 'node:path';
import {translationFields, type Localization} from '../../src/localization.ts';
import type {Quote} from '../../src/domain.ts';

export {python};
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
  const result = spawnSync(python, ['-X', 'utf8', script, dest], {input: JSON.stringify(input), encoding: 'utf8', timeout: 120000});
  if (result.status !== 0) throw new Error(`${name}: ${result.error ?? result.stderr}`);
  return readFileSync(dest);
}
export const currentRenderer = resolve('server/pdf/render.py');

const baselineCommit = '50fe2166ed168650ff61865b8a19c7de78cbc006';
export function sealBaselineRenderer(dir: string, commit = baselineCommit) {
  const folder = join(dir, commit);
  mkdirSync(folder, {recursive: true});
  for (const name of ['render.py', 'style-reference.json', 'contract-clauses.json']) {
    writeFileSync(join(folder, name), execFileSync('git', ['show', `${commit}:server/pdf/${name}`]));
  }
  useSystemFonts(folder);
  return join(folder, 'render.py');
}

export function baselineRenderer(dir: string) {
  const folder = join(dir, 'baseline-renderer');
  mkdirSync(folder);
  for (const name of ['render.py', 'style-reference.json']) {
    writeFileSync(join(folder, name), execFileSync('git', ['show', '9f87b6c146076c7b6bbba86ac21db89a845efaa7:server/pdf/' + name]));
  }
  useSystemFonts(folder);
  return join(folder, 'render.py');
}

function useSystemFonts(folder: string) {
  const stylePath = join(folder, 'style-reference.json');
  const style = JSON.parse(readFileSync(stylePath, 'utf8'));
  const resolved = systemFonts();
  for (const [key, {path, index}] of Object.entries(resolved)) {
    Object.assign(style.fonts[key], {path, subfontIndex:index});
  }
  writeFileSync(stylePath, JSON.stringify(style));
}

// Text per page; it depends on the fonts in use, so baselines record a font fingerprint.
export function pdfText(path: string): string[] {
  const code = 'import json,sys\nfrom pypdf import PdfReader\nprint(json.dumps([p.extract_text() or "" for p in PdfReader(sys.argv[1]).pages],ensure_ascii=False))';
  const r = spawnSync(python, ['-X', 'utf8', '-c', code, path], {encoding: 'utf8', timeout: 60000});
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}
function systemFonts(): Record<string, {path:string; index:number; hash:string}> {
  const code = 'import json,sys; sys.path.insert(0,sys.argv[1]); from system_fonts import fingerprint; print(json.dumps(fingerprint(),sort_keys=True))';
  const result = spawnSync(python, ['-X','utf8','-c',code,resolve('server/pdf')], {encoding:'utf8'});
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout);
}

export function fontFingerprint() {
  return sha256('{' + Object.entries(systemFonts()).map(([key, value]) =>
    JSON.stringify(key) + ': ' + JSON.stringify(value.hash)).join(', ') + '}');
}
