import { test } from 'node:test';
import assert from 'node:assert/strict';
// require, no `import * as`: mock.method needs the real module object, not TS's getter-based namespace copy
import fs = require('fs');
import * as os from 'os';
import * as path from 'path';
import {
  DEFAULT_CONFIG,
  mergeConfig,
  loadConfig,
  getFlagNumber,
  resolveBigFilesArgs,
  cleanDirectoryContent,
  cleanOldDownloads,
  commandExists,
  findLargeFiles,
  runCacheCommand,
  shouldConfirm,
} from '../cleaner';

function withTmpDir<T>(fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'superclean-test-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function captureLogs<T>(fn: () => T): { result: T; logs: string[] } {
  const logs: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(' '));
  try {
    const result = fn();
    return { result, logs };
  } finally {
    console.log = original;
  }
}

function captureWarnings<T>(fn: () => T): { result: T; warnings: string[] } {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args.join(' '));
  try {
    const result = fn();
    return { result, warnings };
  } finally {
    console.warn = original;
  }
}

test('mergeConfig: fills in defaults, keeps overrides', () => {
  assert.deepEqual(mergeConfig(), DEFAULT_CONFIG);
  assert.deepEqual(mergeConfig({ npmCache: false }), { ...DEFAULT_CONFIG, npmCache: false });
});

test('mergeConfig: coerces destructive values instead of trusting the config file', () => {
  // 0/-1/null/"abc" harían que TODO ~/Downloads cuente como viejo y se borre
  for (const bad of [0, -1, null, false, [], 'abc']) {
    const config = mergeConfig({ downloadsMaxAgeDays: bad } as any);
    assert.equal(config.downloadsMaxAgeDays, DEFAULT_CONFIG.downloadsMaxAgeDays);
  }
  assert.equal(mergeConfig({ downloadsMaxAgeDays: '7' } as any).downloadsMaxAgeDays, 7);
  // el string "false" es truthy: activaría `docker system prune -a --volumes -f`
  assert.equal(mergeConfig({ dockerPruneAll: 'false' } as any).dockerPruneAll, false);
  assert.equal(mergeConfig({ userCaches: 'false' } as any).userCaches, false);
  assert.equal(mergeConfig({ dockerPruneAll: true }).dockerPruneAll, true);
});

test('loadConfig: missing file falls back to defaults', () => {
  withTmpDir((dir) => {
    const config = loadConfig(path.join(dir, 'does-not-exist.json'));
    assert.deepEqual(config, DEFAULT_CONFIG);
  });
});

test('loadConfig: corrupt file falls back to defaults', () => {
  withTmpDir((dir) => {
    const configPath = path.join(dir, '.superclean.json');
    fs.writeFileSync(configPath, '{ not valid json');
    const config = loadConfig(configPath);
    assert.deepEqual(config, DEFAULT_CONFIG);
  });
});

test('loadConfig: valid file merges over defaults', () => {
  withTmpDir((dir) => {
    const configPath = path.join(dir, '.superclean.json');
    fs.writeFileSync(configPath, JSON.stringify({ dockerPruneAll: true, downloadsMaxAgeDays: 7 }));
    const config = loadConfig(configPath);
    assert.equal(config.dockerPruneAll, true);
    assert.equal(config.downloadsMaxAgeDays, 7);
    assert.equal(config.userCaches, true);
  });
});

test('getFlagNumber: fallback when flag missing, non-numeric, or non-positive', () => {
  assert.equal(getFlagNumber([], '--limit', 30), 30);
  assert.equal(getFlagNumber(['--limit', 'nope'], '--limit', 30), 30);
  assert.equal(getFlagNumber(['--limit', '-5'], '--limit', 30), 30);
  assert.equal(getFlagNumber(['--limit', '0'], '--limit', 30), 30);
  assert.equal(getFlagNumber(['--limit', '10'], '--limit', 30), 10);
});

test('resolveBigFilesArgs: null when flag absent', () => {
  assert.equal(resolveBigFilesArgs(['--dry-run'], '/home/me'), null);
});

test('resolveBigFilesArgs: defaults dir to home, uses default min-size/limit', () => {
  assert.deepEqual(resolveBigFilesArgs(['--big-files'], '/home/me'), {
    scanDir: '/home/me',
    minSizeMB: 100,
    limit: 30,
  });
});

test('resolveBigFilesArgs: explicit dir and overridden min-size/limit', () => {
  const argv = ['--big-files', '/tmp/downloads', '--min-size', '500', '--limit', '5'];
  assert.deepEqual(resolveBigFilesArgs(argv, '/home/me'), {
    scanDir: '/tmp/downloads',
    minSizeMB: 500,
    limit: 5,
  });
});

test('resolveBigFilesArgs: next arg looking like a flag does not become the dir', () => {
  const result = resolveBigFilesArgs(['--big-files', '--min-size', '500'], '/home/me');
  assert.equal(result?.scanDir, '/home/me');
  assert.equal(result?.minSizeMB, 500);
});

test('cleanDirectoryContent: dry-run deletes nothing', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, 'file.txt'), 'x');
    const { logs } = captureLogs(() => cleanDirectoryContent(dir, true));
    assert.deepEqual(fs.readdirSync(dir), ['file.txt']);
    assert.ok(!logs.some((line) => line.includes('Limpiado con éxito')));
  });
});

test('cleanDirectoryContent: real run empties dir but keeps it', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, 'file.txt'), 'x');
    fs.mkdirSync(path.join(dir, 'subdir'));
    cleanDirectoryContent(dir, false);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.ok(fs.existsSync(dir));
  });
});

test('cleanDirectoryContent: missing dir is a no-op', () => {
  withTmpDir((dir) => {
    const missing = path.join(dir, 'nope');
    assert.doesNotThrow(() => cleanDirectoryContent(missing, false));
  });
});

test('cleanDirectoryContent: one file that cannot be deleted does not abort the rest', (t) => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, 'a-blocked.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'b-ok.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'c-ok.txt'), 'x');

    let calls = 0;
    t.mock.method(fs, 'rmSync', (target: string) => {
      calls++;
      if (target.endsWith('a-blocked.txt')) {
        const error: any = new Error('EPERM, Operation not permitted');
        error.code = 'EPERM';
        throw error;
      }
    });

    cleanDirectoryContent(dir, false);

    assert.equal(calls, 3);
  });
});

test('cleanDirectoryContent: a symlinked root is skipped, not followed', () => {
  withTmpDir((dir) => {
    const real = path.join(dir, 'real-documents');
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, 'thesis.txt'), 'x');
    const link = path.join(dir, 'caches-link');
    fs.symlinkSync(real, link);

    captureWarnings(() => captureLogs(() => cleanDirectoryContent(link, false)));

    assert.deepEqual(fs.readdirSync(real), ['thesis.txt'], 'el destino del symlink no debe tocarse');
  });
});

test('cleanOldDownloads: keeps a file that arrived recently even if its mtime is old', () => {
  withTmpDir((dir) => {
    // wget/curl -R/unzip/cp -p ponen el mtime del servidor: un tarball viejo bajado hoy
    const justDownloaded = path.join(dir, 'release-2021.tar.gz');
    fs.writeFileSync(justDownloaded, 'x');
    const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    fs.utimesSync(justDownloaded, fortyDaysAgo, fortyDaysAgo);

    captureLogs(() => cleanOldDownloads(dir, 30, false));

    assert.deepEqual(fs.readdirSync(dir), ['release-2021.tar.gz']);
  });
});

// ctime cannot be set backwards, so a genuinely old file (old mtime AND old ctime) can only be
// simulated by mocking lstatSync — utimesSync alone bumps ctime to now, which is the whole point
// of reading ctime: it is what tells a stale mtime from a file that actually arrived long ago.
function mockAgedStat(t: any, agedSuffix: string, ageDays: number): void {
  const agedMs = Date.now() - ageDays * 24 * 60 * 60 * 1000;
  t.mock.method(fs, 'lstatSync', (target: string) =>
    (target.endsWith(agedSuffix)
      ? { mtimeMs: agedMs, ctimeMs: agedMs }
      : { mtimeMs: Date.now(), ctimeMs: Date.now() }) as any
  );
}

test('cleanOldDownloads: deletes only files older than maxAgeDays', (t) => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, 'old.zip'), 'x');
    fs.writeFileSync(path.join(dir, 'new.zip'), 'x');
    mockAgedStat(t, 'old.zip', 40);

    captureLogs(() => cleanOldDownloads(dir, 30, false));

    assert.deepEqual(fs.readdirSync(dir), ['new.zip']);
  });
});

test('cleanOldDownloads: dry-run deletes nothing', (t) => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, 'old.zip'), 'x');
    mockAgedStat(t, 'old.zip', 40);

    const { logs } = captureLogs(() => cleanOldDownloads(dir, 30, true));

    assert.deepEqual(fs.readdirSync(dir), ['old.zip']);
    assert.ok(logs.some((line) => line.includes('borraría')));
    assert.ok(!logs.some((line) => line.includes('Se eliminaron')));
  });
});

test('commandExists: true for a real binary, false for garbage', () => {
  assert.equal(commandExists('ls'), true);
  assert.equal(commandExists('definitely-not-a-real-command-xyz'), false);
});

test('runCacheCommand: surfaces real stderr on failure instead of a generic message', () => {
  const cmd = `node -e "process.stderr.write('boom-explanation'); process.exit(1)"`;
  const { warnings } = captureWarnings(() => runCacheCommand('test cmd', cmd, false));
  assert.ok(warnings.some((w) => w.includes('boom-explanation')));
});

test('runCacheCommand: dry-run does not execute the command', () => {
  const { logs } = captureLogs(() => runCacheCommand('test cmd', 'node -e "process.exit(1)"', true));
  assert.ok(logs.some((line) => line.includes('ejecutaría')));
});

test('shouldConfirm: dry-run never asks', () => {
  assert.equal(shouldConfirm([], true), false);
  assert.equal(shouldConfirm(['-y'], true), false);
});

test('shouldConfirm: -y or --yes skip the prompt', () => {
  assert.equal(shouldConfirm(['-y'], false), false);
  assert.equal(shouldConfirm(['--yes'], false), false);
});

test('shouldConfirm: real run with no bypass flag asks', () => {
  assert.equal(shouldConfirm([], false), true);
});

test(
  'findLargeFiles: finds a file above the threshold, skips smaller ones',
  { skip: process.platform !== 'darwin' },
  () => {
    withTmpDir((dir) => {
      const bigFile = path.join(dir, 'big.bin');
      const smallFile = path.join(dir, 'small.bin');
      fs.writeFileSync(bigFile, Buffer.alloc(2 * 1024 * 1024));
      fs.writeFileSync(smallFile, Buffer.alloc(1024));

      const { logs } = captureLogs(() => findLargeFiles(dir, 1, 10));

      assert.ok(logs.some((line) => line.includes('big.bin')));
      assert.ok(!logs.some((line) => line.includes('small.bin')));
    });
  }
);

test(
  'findLargeFiles: the scan dir is never shelled out, and a failed scan is not reported as "nothing found"',
  { skip: process.platform !== 'darwin' },
  () => {
    withTmpDir((dir) => {
      const canary = path.join(dir, 'canary.txt');
      const previousExitCode = process.exitCode;
      try {
        const { result, warnings } = captureWarnings(() =>
          captureLogs(() => findLargeFiles(`${dir}/$(touch ${canary})`, 100, 5))
        );
        assert.equal(fs.existsSync(canary), false, 'el payload no debe ejecutarse nunca');
        assert.ok(warnings.some((w) => w.includes('No existe el directorio')));
        assert.ok(!result.logs.some((line) => line.includes('No se encontraron')));
        assert.equal(process.exitCode, 1);
      } finally {
        process.exitCode = previousExitCode;
      }
    });
  }
);

test(
  'findLargeFiles: does not descend into node_modules',
  { skip: process.platform !== 'darwin' },
  () => {
    withTmpDir((dir) => {
      fs.mkdirSync(path.join(dir, 'node_modules'));
      fs.writeFileSync(path.join(dir, 'node_modules', 'vendored.bin'), Buffer.alloc(2 * 1024 * 1024));
      fs.writeFileSync(path.join(dir, 'mine.bin'), Buffer.alloc(2 * 1024 * 1024));

      const { logs } = captureLogs(() => findLargeFiles(dir, 1, 10));

      assert.ok(logs.some((line) => line.includes('mine.bin')));
      assert.ok(!logs.some((line) => line.includes('vendored.bin')));
    });
  }
);
