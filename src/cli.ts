import { readFile } from 'node:fs/promises';
import { run } from './sources.ts';

let secrets = '';
try {
  secrets = await readFile(new URL('../secrets.txt', import.meta.url), 'utf8');
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
    console.error(JSON.stringify({ error: 'Cannot read repo-root secrets.txt; check file permissions.' }));
    process.exit(1);
  }
}
try {
  console.log(JSON.stringify(await run(process.argv.slice(2), { secrets }), null, 2));
} catch (error) {
  // Only application-authored errors reach here; upstream exceptions are replaced in request().
  console.error(JSON.stringify({ error: error instanceof Error ? error.message : 'Command failed.' }));
  process.exitCode = 1;
}
