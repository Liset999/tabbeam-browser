import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const heading = '## [1.5.7] - 2026-12-21';

function run(...args) {
  return spawnSync(process.execPath, ['scripts/extract-release-notes.mjs', ...args], {
    cwd: root, encoding: 'utf8',
  });
}

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tabbeam-notes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('only public sections are written, bounded by the next heading even with repeated Unreleased', t => {
  const dir = workspace(t);
  const changelog = join(dir, 'changes.md');
  const out = join(dir, 'notes.md');
  const titles = ['Added', 'Changed', 'Fixed', 'Removed', 'Security', 'Deprecated'];
  writeFileSync(changelog, [
    '## Unreleased', '### Added', 'private draft',
    heading, 'private preamble', '### Release candidate', 'private candidate',
    '### Added', '- Feature', '### Verified', '- private receipt',
    ...titles.slice(1).map(title => `### ${title}\n- ${title} item`),
    '### Release checklist', '- private task',
    '## Unreleased', '### Fixed', 'private next version',
  ].join('\r\n'));
  const result = run('--version', '1.5.7', '--changelog', changelog, '--out', out);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  const notes = readFileSync(out, 'utf8');
  assert.match(notes, /^### Added\n\n- Feature/);
  for (const title of titles) assert.ok(notes.includes(`### ${title}\n`));
  assert.doesNotMatch(notes, /private|Release checklist|Verified|Release candidate|Unreleased|\r/);
  assert.match(notes, /npx -y tabbeam-browser@1\.5\.7/);
  assert.match(notes, /SHA256SUMS\.txt/);
});

for (const [name, text, message] of [
  ['missing version', '## [1.5.70] - 2026-12-21\n### Added\n- unrelated', /missing release/],
  ['internal sections only', `${heading}\n### Verified\n- done\n### Release checklist\n- check`, /no public/],
  ['empty public section', `${heading}\n### Added\n  \n### Verified\n- done`, /no public/],
]) {
  test(`rejects ${name}`, t => {
    const path = join(workspace(t), 'changes.md');
    writeFileSync(path, text);
    const result = run('--version', '1.5.7', '--changelog', path);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(result.stdout, '');
  });
}

for (const [flag, file, field] of [
  ['package', 'package.json', 'version'],
  ['manifest', 'extension/manifest.json', 'version'],
  ['server', 'server.json', 'version'],
  ['server', 'server.json', 'packages[0].version'],
  ['package', 'package.json', 'mcpName'],
  ['server', 'server.json', 'name'],
]) {
  test(`rejects mismatched ${file} ${field} and reports the path and value`, t => {
    const path = join(workspace(t), `${flag}.json`);
    const data = JSON.parse(readFileSync(join(root, file), 'utf8'));
    if (field === 'packages[0].version') data.packages[0].version = 'wrong';
    else data[field] = 'wrong';
    writeFileSync(path, JSON.stringify(data));
    const result = run('--version', pkg.version, '--verify-versions', `--${flag}`, path);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(`${path} ${field}`), result.stderr);
    assert.match(result.stderr, /wrong/);
    assert.equal(result.stdout, '');
  });
}

test('the current repository version has consistent metadata and public notes', () => {
  const result = run('--version', pkg.version, '--verify-versions');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(`npx -y tabbeam-browser@${pkg.version}`));
  assert.doesNotMatch(result.stdout, /### (Release checklist|Verified|Release candidate)/);
});
