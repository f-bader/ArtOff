import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { themeNames } from './themes.mjs';
import { bindingPage } from './payload.mjs';

const output = join(import.meta.dirname, 'preview');
mkdirSync(output, { recursive: true });
for (const name of themeNames) {
  writeFileSync(join(output, `${name}.html`), bindingPage('https://canary.example.com', name));
  writeFileSync(join(output, `${name}-error.html`), bindingPage('https://canary.example.com', name, { authError: true }));
}
const cards = themeNames.map(name => `<article><h2>${name}</h2><iframe title="${name}" src="./${name}.html"></iframe><div class="links"><a href="./${name}.html">Open full page</a><a href="./${name}-error.html">Preview login error</a></div></article>`).join('');
writeFileSync(join(output, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ArtOff theme preview</title><style>body{font:16px/1.5 system-ui,sans-serif;background:#e8edf2;color:#1b2733;margin:0;padding:24px}h1{margin:0 0 24px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:22px}article{background:white;border-radius:10px;padding:12px;box-shadow:0 3px 16px #13263b17}h2{font-size:18px;margin:0 0 10px;text-transform:capitalize}iframe{width:100%;height:420px;border:1px solid #d5dce3;border-radius:5px}.links{display:flex;justify-content:space-between;gap:12px;margin-top:8px}a{color:#1265b8}p{color:#405265}</style></head><body><h1>ArtOff themes</h1><p>Local previews. Sign-in controls never send credentials.</p><main>${cards}</main></body></html>`);
console.log(`Generated ${themeNames.length} themes (with error states) in ${output}`);
