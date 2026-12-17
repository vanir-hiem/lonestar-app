"""Build the stand-alone phone demo page (one HTML file) from the real tech app and the demo backend.
Usage: python3 electron/demo/phone/build.py OUT.html"""
import base64, re, sys
from pathlib import Path
root = Path(__file__).resolve().parents[3]
here = Path(__file__).parent
t = (here / 'template.html').read_text()
logo = 'data:image/png;base64,' + base64.b64encode((root / 'web/shared/logo.png').read_bytes()).decode()
api = (root / 'web/shared/api.js').read_text().replace('export const', 'const').replace('export function', 'function')
app = (root / 'web/tech/app.js').read_text()
app = re.sub(r"^import .*?;\n", '', app, count=1)
app = app.replace("if ('serviceWorker' in navigator) navigator.serviceWorker.register('/tech/sw.js').catch(() => {});", '')
app = app.replace('(await pending()).length', '(await pending().catch(() => [])).length')
app = app.replace('for (const [key, item] of await pending())', 'for (const [key, item] of await pending().catch(() => []))')
app = app.replace("const db = new Promise(", "const db = new Promise(").replace("r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);", "r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);")
app = "try { indexedDB; } catch { window.indexedDB = undefined; }\n" + app.replace("const r = indexedDB.open(", "if (!window.indexedDB) return fail(new Error('no storage'));\n  const r = indexedDB.open(")
out = (t.replace('/*BASE_CSS*/', (root / 'web/shared/base.css').read_text())
        .replace('/*BACKEND_JS*/', (here.parent / 'backend.js').read_text())
        .replace('/*TECH_APP_JS*/', api + '\n' + app)
        .replace('src="LOGO"', f'src="{logo}"'))
assert 'LOGO"' not in out and '/*' + 'TECH' not in out
Path(sys.argv[1]).write_text(out)
print('wrote', sys.argv[1], len(out))
