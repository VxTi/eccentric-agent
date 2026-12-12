import { statSync } from 'node:fs';
import * as esbuild from 'esbuild';

const OUTFILE = './dist/index.js';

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

await esbuild.build({
  entryPoints: ['./packages/tui/src/main.tsx'],
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  outfile: OUTFILE,
  banner: { js: cjsInteropBanner },
  plugins: [excludeDevPackages],
});

const { size } = statSync(OUTFILE);
console.log(`Build complete: ${OUTFILE} (${(size / 1024 / 1024).toFixed(2)} MB)`);
