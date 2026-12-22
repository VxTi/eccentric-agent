import { chmodSync, statSync } from 'node:fs';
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

