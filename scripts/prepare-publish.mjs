import { readFile, writeFile } from 'node:fs/promises';

const packagePath = 'package.json';

// The published package is a single self-contained bundle (esbuild bundles
// every dependency), and the root devDependencies use `catalog:` versions
// that are unresolvable on the npm registry, so the published manifest must
// not declare them.
const manifest = JSON.parse(await readFile(packagePath, 'utf8'));
delete manifest.dependencies;
delete manifest.devDependencies;
await writeFile(packagePath, `${JSON.stringify(manifest, null, 2)}\n`);
