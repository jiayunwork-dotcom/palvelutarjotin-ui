/**
 * Regression tests for scripts/hide-published-sourcemaps.js, the last step of
 * `pnpm build`: the diagnostic source maps must leave the published output
 * while the published scripts keep their Sentry Debug IDs and stay resolvable
 * through the privately kept maps.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  hidePublishedSourcemaps,
  removeMapReferences,
} = require('../hide-published-sourcemaps');

const DEBUG_ID = '109ab47f-5b22-52b2-9e02-fbeb87f66990';

const DEBUG_ID_SNIPPET = `!function(){try{var e="undefined"!=typeof window?window:{},n=(new e.Error).stack;n&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[n]="${DEBUG_ID}")}catch(e){}}();`;

/** A chunk the way sentry-cli sourcemaps inject leaves it. */
const injectedChunk = ({ withMap = true } = {}) =>
  [
    '"use strict";',
    DEBUG_ID_SNIPPET,
    '',
    'console.log("hello");',
    'console.log("world");',
    ...(withMap ? ['//# sourceMappingURL=app.js.map'] : []),
    `//# debugId=${DEBUG_ID}`,
    '',
  ].join('\n');

/** A source map with real mappings to two source files. */
const sourceMap = {
  version: 3,
  file: 'app.js',
  sources: ['../src/app.ts', '../src/second.ts'],
  sourcesContent: [
    'console.log("hello");\nconsole.log("world");\n',
    'export const second = true;\n',
  ],
  names: [],
  mappings: ';;;AACA,QAAQ,CAAC,GAAG;AACZ,QAAQ,CAAC,GAAG',
  debug_id: DEBUG_ID,
};

let workDir;
let staticDir;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hide-sourcemaps-'));
  staticDir = path.join(workDir, 'static');
  fs.mkdirSync(path.join(staticDir, 'chunks'), { recursive: true });
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

const write = (relative, content) => {
  const file = path.join(staticDir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
};

const read = (relative) =>
  fs.readFileSync(path.join(staticDir, relative), 'utf8');

const privateDir = () => path.join(workDir, 'private-sourcemaps', 'static');

describe('removeMapReferences', () => {
  it('removes a JavaScript map comment on its own line', () => {
    expect(
      removeMapReferences('console.log(1);\n//# sourceMappingURL=a.js.map\n')
    ).toBe('console.log(1);\n');
  });

  it('removes a CSS map comment on its own line', () => {
    expect(
      removeMapReferences('a{color:red}\n/*# sourceMappingURL=a.css.map*/\n')
    ).toBe('a{color:red}\n');
    expect(
      removeMapReferences('a{color:red}\n/*# sourceMappingURL=a.css.map */\n')
    ).toBe('a{color:red}\n');
  });

  it('removes an inline data URI map comment', () => {
    const dataUri =
      '//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozfQ==';
    expect(removeMapReferences(`console.log(1);\n${dataUri}\n`)).toBe(
      'console.log(1);\n'
    );
  });

  it('removes a map comment trailing code on the same line', () => {
    expect(
      removeMapReferences('console.log(1); //# sourceMappingURL=a.js.map\n')
    ).toBe('console.log(1);\n');
    expect(
      removeMapReferences('a{color:red} /*# sourceMappingURL=a.css.map */\n')
    ).toBe('a{color:red}\n');
  });

  it('keeps the Sentry Debug ID snippet and comment', () => {
    const cleaned = removeMapReferences(injectedChunk());
    expect(cleaned).toContain(DEBUG_ID_SNIPPET);
    expect(cleaned).toContain(`//# debugId=${DEBUG_ID}`);
    expect(cleaned).not.toContain('sourceMappingURL');
  });

  it('returns undefined for a file without map references', () => {
    expect(removeMapReferences('console.log(1);\n')).toBeUndefined();
  });
});

describe('hidePublishedSourcemaps', () => {
  it('moves the maps out of the published directory, keeping their paths', () => {
    write('chunks/app.js', injectedChunk());
    write('chunks/app.js.map', JSON.stringify(sourceMap));

    hidePublishedSourcemaps([staticDir]);

    expect(fs.existsSync(path.join(staticDir, 'chunks/app.js.map'))).toBe(
      false
    );
    const privateMap = path.join(privateDir(), 'chunks/app.js.map');
    expect(fs.existsSync(privateMap)).toBe(true);
    // The map content is moved untouched, Debug ID included.
    expect(JSON.parse(fs.readFileSync(privateMap, 'utf8'))).toEqual(sourceMap);
  });

  it('moves maps that no published file references', () => {
    write('chunks/app.js', injectedChunk({ withMap: false }));
    write('chunks/orphan.js.map', JSON.stringify(sourceMap));

    hidePublishedSourcemaps([staticDir]);

    expect(fs.existsSync(path.join(privateDir(), 'chunks/orphan.js.map'))).toBe(
      true
    );
    expect(fs.readdirSync(staticDir)).not.toContain('orphan.js.map');
  });

  it('strips the map references of scripts and styles', () => {
    write('chunks/app.js', injectedChunk());
    write('chunks/app.js.map', JSON.stringify(sourceMap));
    write(
      'chunks/styles.css',
      'a{color:red}\n/*# sourceMappingURL=styles.css.map*/\n'
    );
    write('chunks/styles.css.map', JSON.stringify(sourceMap));

    hidePublishedSourcemaps([staticDir]);

    expect(read('chunks/app.js')).not.toContain('sourceMappingURL');
    expect(read('chunks/styles.css')).not.toContain('sourceMappingURL');
    expect(fs.readdirSync(staticDir)).toHaveLength(1);
  });

  it('keeps the Debug IDs of the published scripts paired with the private maps', () => {
    write('chunks/app.js', injectedChunk());
    write('chunks/app.js.map', JSON.stringify(sourceMap));

    hidePublishedSourcemaps([staticDir]);

    const script = read('chunks/app.js');
    expect(script).toContain(DEBUG_ID_SNIPPET);
    expect(script).toContain(`//# debugId=${DEBUG_ID}`);
    const privateMap = JSON.parse(
      fs.readFileSync(path.join(privateDir(), 'chunks/app.js.map'), 'utf8')
    );
    expect(privateMap.debug_id).toBe(DEBUG_ID);
  });

  it('does not shift any line of the mapped code', () => {
    const chunk = injectedChunk();
    write('chunks/app.js', chunk);
    write('chunks/app.js.map', JSON.stringify(sourceMap));

    hidePublishedSourcemaps([staticDir]);

    const cleanedLines = read('chunks/app.js').split('\n');
    const originalLines = chunk.split('\n');
    // Every line of mapped code keeps its original line number: only the
    // sourceMappingURL comment line, after all mapped code, is gone.
    const mappedCode = originalLines.filter(
      (line) => !line.startsWith('//# sourceMappingURL=')
    );
    expect(cleanedLines).toEqual(mappedCode);
  });

  it('leaves files without map references untouched', () => {
    const chunk = injectedChunk({ withMap: false });
    write('chunks/app.js', chunk);

    hidePublishedSourcemaps([staticDir]);

    expect(read('chunks/app.js')).toBe(chunk);
  });

  it('is idempotent', () => {
    write('chunks/app.js', injectedChunk());
    write('chunks/app.js.map', JSON.stringify(sourceMap));

    hidePublishedSourcemaps([staticDir]);
    const afterFirst = read('chunks/app.js');
    const privateAfterFirst = fs.readFileSync(
      path.join(privateDir(), 'chunks/app.js.map'),
      'utf8'
    );

    const results = hidePublishedSourcemaps([staticDir]);

    expect(results).toEqual([
      expect.objectContaining({ moved: 0, stripped: 0 }),
    ]);
    expect(read('chunks/app.js')).toBe(afterFirst);
    expect(
      fs.readFileSync(path.join(privateDir(), 'chunks/app.js.map'), 'utf8')
    ).toBe(privateAfterFirst);
  });

  it('replaces the private maps of an earlier release', () => {
    write('chunks/app.js', injectedChunk());
    write('chunks/app.js.map', JSON.stringify(sourceMap));
    fs.mkdirSync(path.join(privateDir(), 'chunks'), { recursive: true });
    fs.writeFileSync(path.join(privateDir(), 'chunks/stale.js.map'), '{}');

    hidePublishedSourcemaps([staticDir]);

    expect(fs.existsSync(path.join(privateDir(), 'chunks/stale.js.map'))).toBe(
      false
    );
    expect(fs.existsSync(path.join(privateDir(), 'chunks/app.js.map'))).toBe(
      true
    );
  });

  it('fails for a directory that does not exist', () => {
    expect(() =>
      hidePublishedSourcemaps([path.join(workDir, 'missing')])
    ).toThrow('Directory not found');
  });

  it('exits with a non-zero code for a missing directory', () => {
    const { execFileSync } = require('child_process');
    let error;
    try {
      execFileSync(
        process.execPath,
        [
          path.join(__dirname, '..', 'hide-published-sourcemaps.js'),
          path.join(workDir, 'missing'),
        ],
        { stdio: 'pipe' }
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeDefined();
    expect(error.status).not.toBe(0);
  });
});
