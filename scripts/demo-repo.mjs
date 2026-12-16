import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.join(root, '.demo-repo');

function git(args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0 && !args.includes('merge')) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

async function write(rel, content) {
  const target = path.join(repo, rel);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
}

async function main() {
  await fs.rm(repo, { recursive: true, force: true });
  await fs.mkdir(repo, { recursive: true });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'demo@example.com']);
  git(['config', 'user.name', 'Demo User']);
  git(['config', 'commit.gpgsign', 'false']);

  await write(
    'src/config.py',
    [
      'def configure(options):',
      '    settings = load_settings()',
      '    flags = []',
      '    verbose = False',
      '    timeout = 30',
      '',
      '    # Parse optional command line flags.',
      '    for key, value in options.items():',
      '        if key == "--dry-run":',
      '            flags.append(value)',
      '        elif key == "--force":',
      '            flags.append(value)',
      '        else:',
      '            continue',
      '',
      '    retries = 3',
      '    cache_ttl = 3600',
      '    cache_size = 128',
      '',
      '    return settings',
      '',
    ].join('\n'),
  );
  await write(
    'README.md',
    ['# Demo project', '', 'This repository is prepared with a merge conflict.', ''].join('\n'),
  );
  await write('bin/data.bin', Buffer.from([0, 1, 2, 3, 4]));
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);

  git(['checkout', '-qb', 'feature']);
  await write(
    'src/config.py',
    [
      'def configure(options):',
      '    defaults = bootstrap_defaults()  # feature: bootstrap first',
      '    settings = load_settings()',
      '    flags = []',
      '    verbose = True  # enabled by default',
      '    timeout = 30',
      '',
      '    # Parse the optional command line flags.',
      '    for key, value in options.items():',
      '        if key in ("--dry-run", "--simulate"):',
      '            flags.append(value)',
      '        elif key == "--force":',
      '            flags.append(value)',
      '        else:',
      '            continue',
      '',
      '    retries = 3',
      '    cache_ttl = 7200  # feature: keep entries for two hours',
      '    cache_size = 128',
      '',
      '    return FinalSettings(settings)',
      '',
    ].join('\n'),
  );
  await write('bin/data.bin', Buffer.from([0, 1, 2, 9, 9]));
  await write('notes-feature.md', 'Notes added on the feature branch.\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'feature: update config and binary data']);

  git(['checkout', '-q', 'main']);
  await write(
    'src/config.py',
    [
      'def configure(options):',
      '    settings = load_settings()',
      '    flags = []',
      '    verbose = True  # enabled by default',
      '    timeout = 30',
      '',
      '    # Parse optional command line flags carefully.',
      '    for key, value in options.items():',
      '        if key == "--dry-run" or key == "--check":',
      '            flags.append(value)',
      '        elif key == "--force":',
      '            flags.append(value)',
      '            seen_force = True',
      '        else:',
      '            continue',
      '',
      '    retries = 3',
      '    cache_ttl = 3600',
      '    cache_size = 256  # main: larger cache',
      '',
      '    return dict(settings)',
      '',
    ].join('\n'),
  );
  await write('bin/data.bin', Buffer.from([0, 1, 8, 8]));
  await write('notes-main.md', 'Notes added on the main branch.\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'main: update config and binary data']);

  git(['merge', 'feature']);
  console.log(`Demo repository created at ${repo}`);
  console.log('Open it in VS Code and press F5 with the "Run Extension (Demo Repo)" launch configuration.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
