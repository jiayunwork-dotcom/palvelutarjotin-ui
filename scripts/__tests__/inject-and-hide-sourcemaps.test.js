/**
 * End-to-end regression test for the release source map pipeline:
 *
 *   next build            -> chunks and diagnostic source maps in .next/static
 *   sentry-cli inject     -> Debug IDs in the chunks and in the maps
 *   hide-published-sourcemaps -> maps out of the published files
 *
 * After the pipeline the published files must not carry maps or map
 * references, the Debug IDs of the published scripts must match the
 * privately kept maps, and every generated position must still resolve
 * through those maps to the same source file, line and column.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { hidePublishedSourcemaps } = require('../hide-published-sourcemaps');

const SENTRY_CLI = path.join(
  __dirname,
  '..',
  '..',
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'sentry-cli.cmd' : 'sentry-cli'
);

const CHUNK = [
  '"use strict";',
  'console.log("hello");',
  'console.log("world");',
  '//# sourceMappingURL=app.js.map',
  '',
].join('\n');

// Generated line 2 maps to source line 1, generated line 3 to source line 2.
const MAP = {
  version: 3,
  file: 'app.js',
  sources: ['../src/app.ts'],
  sourcesContent: ['console.log("hello");\nconsole.log("world");\n'],
  names: [],
  mappings: ';AAAA,QAAQ;AACR,QAAQ',
};

/* A minimal source map reader, so the test does not depend on the libraries
 * the build happens to install. */
const BASE64 =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_VALUES = new Map([...BASE64].map((char, index) => [char, index]));

const decodeSegment = (segment) => {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const char of segment) {
    const digit = BASE64_VALUES.get(char);
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
    } else {
      values.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = 0;
      shift = 0;
    }
  }
  return values;
};

const parseMappings = (map) => {
  const mappings = [];
  let source = 0;
  let originalLine = 0;
  let originalColumn = 0;
  map.mappings.split(';').forEach((line, generatedLine) => {
    let generatedColumn = 0;
    for (const segment of line.split(',')) {
      if (segment.length === 0) {
        continue;
      }
      const [column, sourceDelta, lineDelta, columnDelta] =
        decodeSegment(segment);
      generatedColumn += column;
      if (sourceDelta === undefined) {
        continue;
      }
      source += sourceDelta;
      originalLine += lineDelta;
      originalColumn += columnDelta;
      mappings.push({
        generatedLine: generatedLine + 1,
        generatedColumn,
        source: map.sources[source],
        line: originalLine + 1,
        column: originalColumn,
      });
    }
  });
  return mappings;
};

const originalPositionFor = (map, line, column) => {
  const candidates = parseMappings(map).filter(
    (mapping) =>
      mapping.generatedLine === line && mapping.generatedColumn <= column
  );
  const best = candidates[candidates.length - 1];
  return best === undefined
    ? null
    : { source: best.source, line: best.line, column: best.column };
};

const listFiles = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? listFiles(path.join(dir, entry.name))
        : [path.join(dir, entry.name)]
    );

describe('the release source map pipeline', () => {
  let workDir;
  let staticDir;

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-sourcemaps-'));
    staticDir = path.join(workDir, 'static');
    fs.mkdirSync(path.join(staticDir, 'chunks'), { recursive: true });
    fs.writeFileSync(path.join(staticDir, 'chunks/app.js'), CHUNK);
    fs.writeFileSync(
      path.join(staticDir, 'chunks/app.js.map'),
      JSON.stringify(MAP)
    );
  });

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('keeps the published output free of maps but debuggable through private ones', () => {
    // The diagnostic material is prepared with Sentry CLI, as in the release
    // pipeline.
    execFileSync(SENTRY_CLI, ['sourcemaps', 'inject', staticDir], {
      stdio: 'pipe',
    });

    const injected = fs.readFileSync(
      path.join(staticDir, 'chunks/app.js'),
      'utf8'
    );
    const debugId = injected.match(/\/\/# debugId=([0-9a-f-]+)/)[1];
    expect(debugId).toBeTruthy();
    const injectedMap = JSON.parse(
      fs.readFileSync(path.join(staticDir, 'chunks/app.js.map'), 'utf8')
    );
    expect(injectedMap.debug_id).toBe(debugId);

    // The positions the injected chunk resolves before the maps are hidden.
    // The injection shifts the generated code down by two lines.
    const probes = [
      [4, 0],
      [4, 8],
      [5, 0],
      [5, 8],
    ];
    const before = probes.map(([line, column]) =>
      originalPositionFor(injectedMap, line, column)
    );
    expect(before[0]).toEqual({
      source: '../src/app.ts',
      line: 1,
      column: 0,
    });
    expect(before[2]).toEqual({
      source: '../src/app.ts',
      line: 2,
      column: 0,
    });

    hidePublishedSourcemaps([staticDir]);

    // The published directory holds no standalone maps and nothing that is
    // published references or embeds one.
    const publishedFiles = listFiles(staticDir);
    expect(publishedFiles.some((file) => file.endsWith('.map'))).toBe(false);
    for (const file of publishedFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('sourceMappingURL');
      expect(content).not.toContain('data:application/json');
    }

    // The published script still carries its Debug ID...
    const published = fs.readFileSync(
      path.join(staticDir, 'chunks/app.js'),
      'utf8'
    );
    expect(published).toContain(`//# debugId=${debugId}`);

    // ...which pairs with the privately kept map...
    const privateMapFile = path.join(
      workDir,
      'private-sourcemaps',
      'static',
      'chunks',
      'app.js.map'
    );
    const privateMap = JSON.parse(fs.readFileSync(privateMapFile, 'utf8'));
    expect(privateMap.debug_id).toBe(debugId);

    // ...and every generated position still resolves to the same source
    // file, line and column as before the maps were hidden.
    const after = probes.map(([line, column]) =>
      originalPositionFor(privateMap, line, column)
    );
    expect(after).toEqual(before);
  });
});
