import { chmodSync, lstatSync, readlinkSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import * as esbuild from 'esbuild';

const DEV_PACKAGES = ['react-devtools-core'];

const excludeDevPackages: esbuild.Plugin = {
  name: 'exclude-dev-packages',
  setup(build) {
    const filter = new RegExp(`^(?:${DEV_PACKAGES.join('|')})$`);
    build.onResolve({ filter }, () => ({ path: 'stub', namespace: 'dev-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'dev-stub' }, () => ({
      // No-op proxy so any method call on the stub (e.g. ink's devtools.initialize())
      // succeeds instead of throwing; the real package is dev-only tooling.
      contents: 'export default new Proxy({}, { get: () => () => {} });',
      loader: 'js',
    }));
  },
};

// CJS dependencies call require() for node built-ins, which is undefined in an
// ESM bundle; provide it via createRequire.
const cjsInteropBanner = "import { createRequire } from 'module'; const require = createRequire(import.meta.url);";
const nodeExecutableHeader = '#!/usr/bin/env node'

interface Bundle {
  entryPoint: string;
  outfile: string;
  banner: string;
}

const bundles: Bundle[] = [
  {
    // The TUI entry is launched as a bare binary via the root package.json
    // `bin` entries (`eca`, `eccentric-agent`), so it must carry its own shebang.
    entryPoint: './packages/tui/src/main.tsx',
    outfile: './packages/tui/dist/index.js',
    banner: `${nodeExecutableHeader}\n${cjsInteropBanner}`,
  },
  {
    // The ACP stdio entry is launched as a bare binary by IDEs, so it must
    // carry its own shebang.
    entryPoint: './packages/acp/src/serve.ts',
    outfile: './packages/acp/dist/acp.js',
    banner: `${nodeExecutableHeader}\n${cjsInteropBanner}`,
  },
];

const globalBins: Record<string, string> = {
  eca: './packages/tui/dist/index.js',
  'eccentric-agent': './packages/tui/dist/index.js',
  'eca-acp': './packages/acp/dist/acp.js',
};

// Global installs are symlinked into the npm prefix, so a rebuilt bundle only
// takes effect there once the bin symlinks point at the fresh output.
async function refreshGlobalBins() {
  const binDir = path.join(
    execFileSync('npm', ['prefix', '-g'], { encoding: 'utf8' }).trim(),
    'bin'
  );

  for (const [name, outfile] of Object.entries(globalBins)) {
    const link = path.join(binDir, name);
    const lstat = lstatSync(link, { throwIfNoEntry: false });
    if (!lstat) {
      console.log(`Global bin ${name} not linked, skipping`);
      continue;
    }

    const target = path.resolve(outfile);
    if (lstat.isSymbolicLink() && readlinkSync(link) === target) continue;

    unlinkSync(link);
    symlinkSync(target, link);
    console.log(`Refreshed global bin: ${link} -> ${target}`);
  }
}

await Promise.all(
  bundles.map(async ({ entryPoint, outfile, banner }) => {
    await esbuild.build({
      entryPoints: [entryPoint],
      bundle: true,
      minify: true,
      platform: 'node',
      format: 'esm',
      outfile,
      banner: { js: banner },
      plugins: [excludeDevPackages],
    });
    // IDEs launch the bundles through their shebang, which requires the exec bit.
    chmodSync(outfile, 0o755);

    const { size } = statSync(outfile);
    console.log(
      `Build complete: ${outfile} (${(size / 1024 / 1024).toFixed(2)} MB)`
    );
  })
);

await refreshGlobalBins();

