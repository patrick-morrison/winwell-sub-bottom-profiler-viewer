// Copies the website's own files into dist/, with the few that only the app has. Nothing is changed on the way.
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('.', import.meta.url)), root = `${here}../`, dist = `${here}dist/`;
await rm(dist, { recursive: true, force: true }); await mkdir(dist);
const page = (await readdir(root)).filter(f => /\.(js|css|html|wasm)$/.test(f));
await Promise.all([...page, 'vendor', 'examples', 'LICENSE'].map(f => cp(root + f, dist + f, { recursive: true })));
await cp(`${here}web`, dist, { recursive: true });
console.log(`${page.length} page files copied`);
