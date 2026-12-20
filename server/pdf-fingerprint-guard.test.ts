import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { python, rendererFingerprint } from "./render-service.ts";

function rendererSources(files: Record<string, string>): string[] {
  const script = `
import ast, json, sys
from pathlib import PurePath

files = json.load(sys.stdin)
seen = set()

def visit(name):
    if name in seen:
        return
    seen.add(name)
    tree = ast.parse(files[name], filename=name)
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            if isinstance(node, ast.ImportFrom) and node.level > 1:
                continue
            names = [node.module] if isinstance(node, ast.ImportFrom) and node.module else [n.name for n in node.names]
            for module in names:
                sibling = module.split('.')[0] + '.py'
                if sibling in files or getattr(node, 'level', 0) == 1:
                    visit(sibling)
        if isinstance(node, ast.Call):
            func = node.func
            if ((isinstance(func, ast.Attribute) and func.attr == 'with_name') or
                (isinstance(func, ast.Name) and func.id == 'exec')):
                for arg in ast.walk(node):
                    if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                        path = PurePath(arg.value)
                        if path.parent == PurePath('.') and path.suffix == '.py':
                            visit(path.name)

visit('render.py')
print(json.dumps(sorted(seen)))
`;
  return JSON.parse(execFileSync(python, ["-X", "utf8", "-c", script], {
    input: JSON.stringify(files), encoding: "utf8",
  }));
}

test("renderer dependency scan follows sibling imports and script loads without executing Python source", () => {
  assert.deepEqual(rendererSources({
    "render.py": `
import sys, layout as page
from . import labels
from .tables import Table
exec(open("extra.py").read())
Path(__file__).with_name("assets.py").read_text()
# import unused
raise RuntimeError()
`,
    "layout.py": "from fonts import bold",
    "fonts.py": "import layout",
    "tables.py": "", "assets.py": "", "labels.py": "", "extra.py": "", "unused.py": "",
  }), ["assets.py", "extra.py", "fonts.py", "labels.py", "layout.py", "render.py", "tables.py"]);
});

test("changing each Python renderer source invalidates the PDF fingerprint", async t => {
  const dir = resolve("server/pdf");
  const files = Object.fromEntries(readdirSync(dir).filter(name => name.endsWith(".py"))
    .map(name => [name, readFileSync(resolve(dir, name), "utf8")]));
  const sources = rendererSources(files);
  assert.ok(sources.includes("render.py"));

  // Vary only the bytes seen by the real fingerprint function, without touching the renderer or host fonts.
  let changed = "";
  const readFile = fs.readFile;
  t.mock.method(fs, "readFile", async (path: string, encoding?: BufferEncoding) => {
    if (path === resolve(dir, "style-reference.json")) return Buffer.from('{"fonts":{}}');
    if (path === changed) {
      const bytes = Buffer.concat([readFileSync(path), Buffer.from("\n# fingerprint probe")]);
      return encoding ? bytes.toString(encoding) : bytes;
    }
    return readFile(path, encoding ?? null);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const baseline = await rendererFingerprint();
  for (const name of sources) {
    changed = resolve(dir, name);
    assert.notEqual(await rendererFingerprint(), baseline, `Missing PDF fingerprint input: server/pdf/${name}`);
  }
  changed = "";
  assert.equal(await rendererFingerprint(), baseline);
});

test("system fonts follow platform priority, explicit overrides and collection face indices", () => {
  const script = `
import sys
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, "server/pdf")
from system_fonts import resolve_font
with patch.object(Path, 'is_file', return_value=True):
    assert resolve_font('zh', 'win32', {'WINDIR':'win'}) == (Path('win/Fonts/msyh.ttc'), 0)
    assert resolve_font('zh_serif', 'win32', {})[1] == 0
    assert resolve_font('zh_serif', 'darwin', {})[1] == 1
    assert resolve_font('zh', 'darwin', {})[0].name == 'STHeiti Light.ttc'
    assert resolve_font('zh', 'linux', {})[0].name == 'NotoSansCJK-Regular.ttc'
    assert resolve_font('latin', 'linux', {})[0].name == 'DejaVuSans.ttf'
    assert resolve_font('zh', 'darwin', {'QUOTE_FONT_ZH':'中文.ttf'})[0].name == '中文.ttf'
with patch.object(Path, 'is_file', lambda p: p.name == 'simhei.ttf'):
    assert resolve_font('zh_serif', 'win32', {})[0].name == 'simhei.ttf'
`;
  execFileSync(python, ["-X", "utf8", "-c", script], {windowsHide:true});
});
