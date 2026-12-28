import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const serverName = 'io.github.Liset999/tabbeam-browser';
const publicSections = new Set(['Added', 'Changed', 'Fixed', 'Removed', 'Security', 'Deprecated']);

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${path}: ${error.message}`);
  }
}

function verifyVersions(options) {
  const pkg = readJson(options.package);
  const manifest = readJson(options.manifest);
  const server = readJson(options.server);
  const checks = [
    [options.package, 'version', pkg.version, options.version],
    [options.manifest, 'version', manifest.version, options.version],
    [options.server, 'version', server.version, options.version],
    [options.server, 'packages[0].version', server.packages?.[0]?.version, options.version],
    [options.package, 'mcpName', pkg.mcpName, serverName],
    [options.server, 'name', server.name, serverName],
  ];
  const errors = checks
    .filter(([, , actual, expected]) => actual !== expected)
    .map(([path, field, actual, expected]) =>
      `${path} ${field}: expected ${expected}, got ${JSON.stringify(actual)}`);
  if (errors.length) throw new Error(errors.join('\n'));
}

function extractNotes(path, version) {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  const sections = [];
  let found = false;
  let section;
  for (const line of lines) {
    // Any top-level section, including a legacy Unreleased, ends the release.
    if (/^ {0,3}#{1,2}(?:\s|$)/.test(line)) {
      const heading = /^## \[([^\]]+)\] - \d{4}-\d{2}-\d{2}\s*$/.exec(line);
      if (found) break;
      found = heading?.[1] === version;
      continue;
    }
    if (!found) continue;
    if (/^ {0,3}###(?:\s|$)/.test(line)) {
      const title = line.trim().slice(3).trim();
      section = publicSections.has(title) ? { title, lines: [] } : undefined;
      if (section) sections.push(section);
    } else if (section) {
      section.lines.push(line);
    }
  }
  if (!found) throw new Error(`${path}: missing release [${version}]`);
  const notes = sections.flatMap(({ title, lines }) => {
    const body = lines.join('\n').trimEnd();
    return body ? [`### ${title}\n\n${body.replace(/^(?:[ \t]*\n)+/, '')}`] : [];
  });
  if (!notes.length) throw new Error(`${path}: no public release notes for ${version}`);
  return [
    ...notes,
    '### Install',
    `Start the daemon with \`npx -y tabbeam-browser@${version}\`. For MCP stdio, append \`mcp\`.`,
    `Use \`SHA256SUMS.txt\` to verify the release ZIP and the npm tarball (\`npm pack tabbeam-browser@${version}\`).\n`,
  ].join('\n\n');
}

try {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      changelog: { type: 'string', default: 'CHANGELOG.md' },
      package: { type: 'string', default: 'package.json' },
      manifest: { type: 'string', default: 'extension/manifest.json' },
      server: { type: 'string', default: 'server.json' },
      'verify-versions': { type: 'boolean' },
      out: { type: 'string' },
    },
  });
  if (!/^\d+\.\d+\.\d+$/.test(values.version)) throw new Error('Expected --version x.y.z');
  if (values['verify-versions']) verifyVersions(values);
  const notes = extractNotes(values.changelog, values.version);
  if (values.out) writeFileSync(values.out, notes);
  else process.stdout.write(notes);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
