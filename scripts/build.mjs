import esbuild from 'esbuild';
import { rm, mkdir } from 'node:fs/promises';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

async function main() {
  if (!watch) {
    await rm('dist', { recursive: true, force: true });
  }
  await mkdir('dist/webview', { recursive: true });

  const extension = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    external: ['vscode'],
    sourcemap: !production,
    minify: production,
    logLevel: 'info',
  });

  const webviews = await esbuild.context({
    entryPoints: {
      conflicts: 'src/webview/conflicts.ts',
      merge: 'src/webview/merge.ts',
      remotes: 'src/webview/remotes.ts',
      gitview: 'src/webview/gitview.ts',
      history: 'src/webview/history.ts',
      branches: 'src/webview/branches.ts',
    },
    outdir: 'dist/webview',
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome110',
    sourcemap: !production,
    minify: production,
    logLevel: 'info',
  });

  if (watch) {
    await extension.watch();
    await webviews.watch();
    console.log('[build] watching for changes...');
  } else {
    await extension.rebuild();
    await webviews.rebuild();
    await extension.dispose();
    await webviews.dispose();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
