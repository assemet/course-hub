// Reports how complete each language file in src/locales/ is, compared with
// en.ts: missing keys, keys en.ts no longer has, and {placeholders} that
// differ. Exits with code 1 if a language is incomplete or has a problem.
//
//   npm run i18n:check            all languages
//   npm run i18n:check -- ru      one language
import { build } from 'esbuild';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'locales');
const SKIP = new Set(['index.ts', 'types.ts', 'plural.ts', 'en.ts']);

async function load(file) {
  const out = await build({
    entryPoints: [path.join(dir, file)],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  });
  const code = out.outputFiles[0].text;
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
}

/** {name} placeholders of a plain-text entry (functions are checked by TypeScript). */
const placeholders = (v) => (typeof v === 'string' ? [...v.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',') : null);

const only = process.argv[2];
const en = await load('en.ts');
const enKeys = Object.keys(en);
let failed = false;

const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !SKIP.has(f) && (!only || f === `${only}.ts`));
for (const file of files) {
  const dict = await load(file);
  const missing = enKeys.filter((k) => !(k in dict));
  const extra = Object.keys(dict).filter((k) => !(k in en));
  const badVars = enKeys.filter((k) => k in dict && placeholders(en[k]) !== null && placeholders(dict[k]) !== null && placeholders(en[k]) !== placeholders(dict[k]));
  const done = Math.round(((enKeys.length - missing.length) / enKeys.length) * 1000) / 10;
  console.log(`${file.replace('.ts', '').padEnd(4)} ${String(done).padStart(5)}%  (${enKeys.length - missing.length}/${enKeys.length})`);
  for (const [label, list] of [['missing', missing], ['not in en.ts', extra], ['different {placeholders}', badVars]]) {
    if (!list.length) continue;
    failed = true;
    console.log(`     ${label} (${list.length}): ${list.slice(0, 15).join(', ')}${list.length > 15 ? ', …' : ''}`);
  }
}
process.exit(failed ? 1 : 0);
