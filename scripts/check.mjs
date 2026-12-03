import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const root = new URL('../', import.meta.url);
async function walk(dir) {
  for (const entry of await readdir(new URL(dir+'/', root), {withFileTypes:true})) {
    const path = join(dir,entry.name);
    if (entry.isDirectory()) await walk(path);
    else if (entry.isFile() && /[.](?:js|mjs)$/.test(entry.name)) {
      const result = spawnSync(process.execPath,['--check',path],{cwd:root,stdio:'inherit'});
      if (result.status !== 0) throw result.error ?? new Error('Syntax check failed: '+path);
    }
  }
}
for (const dir of ['lib','scripts','test']) await walk(dir);
const pkg = JSON.parse(await readFile(new URL('package.json',root),'utf8'));
const client = await readFile(new URL(pkg.exports['./client'],root),'utf8');
if (!client.startsWith('window.__ModuleLoader__.load(') || !client.includes(JSON.stringify(pkg.name))) {
  throw new Error('Invalid client ModuleLoader wrapper or package ID');
}
