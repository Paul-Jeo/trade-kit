"""Resolve the exact font files and collection faces used by PDF rendering."""
import hashlib
import json
import os
from pathlib import Path
import sys

STYLE = json.loads(Path(__file__).with_name('style-reference.json').read_text(encoding='utf-8'))


def resolve_font(key, platform=sys.platform, env=os.environ):
    config = STYLE['fonts'][key]
    override = env.get('QUOTE_FONT_' + key.upper())
    if override:
        path = Path(override)
    else:
        base = Path(env.get('WINDIR') or r'C:\Windows') / 'Fonts' if platform == 'win32' else Path()
        paths = (base / name for name in config.get(platform, config['linux']))
        path = next((p for p in paths if p.is_file()), None)
    if path is None or not path.is_file():
        if config.get('fallback'):
            return resolve_font(config['fallback'], platform, env)
        raise ValueError('缺少报价字体，请配置 QUOTE_FONT_' + key.upper())
    return path, config.get('subfontIndices', {}).get(path.name.lower(), 0)


def fingerprint():
    resolved = {}
    for key in STYLE['fonts']:
        path, index = resolve_font(key)
        resolved[key] = dict(path=str(path), index=index, hash=hashlib.sha256(path.read_bytes()).hexdigest())
    return resolved
