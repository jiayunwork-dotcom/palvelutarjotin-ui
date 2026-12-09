#!/usr/bin/env node

/**
 * Hides the diagnostic source maps of a production build from the files that
 * get published.
 *
 * The build emits browser source maps into `.next/static` so that the
 * third-party license notices can be generated and so that
 * `sentry-cli sourcemaps inject` can tag every script and map with a matching
 * Debug ID. Those maps must not be published, though, so once they have
 * served their purpose this script:
 *
 *   1. moves every `.map` file of the given directories (default
 *      `.next/static`) into a private directory next to them, keeping the
 *      relative paths — `.next/static/chunks/a.js.map` becomes
 *      `.next/private-sourcemaps/static/chunks/a.js.map`; and
 *   2. removes the `sourceMappingURL` comments (external and inline data
 *      URI ones alike) from the published JavaScript and CSS files.
 *
 * Everything else stays untouched: the Sentry Debug ID snippet and the
 * `//# debugId=` comment remain in the published scripts, so each public
 * script still pairs with its private map, and since only trailing comment
 * lines are removed, every generated position still resolves through the
 * private map to the same source file, line and column as before.
 *
 * The script is idempotent: running it on an already cleaned directory
 * changes nothing. It is run as the last step of `pnpm build` and again in
 * the Dockerfile after the Sentry Debug ID injection, so the release
 * pipeline stays correct even if one of them is skipped.
 *
 * Usage: node scripts/hide-published-sourcemaps.js [directory ...]
 */

const fs = require('fs');
const path = require('path');

/** The name of the private directory the maps are moved into. */
const PRIVATE_DIR_NAME = 'private-sourcemaps';

/** The directories cleaned when no arguments are given. */
const DEFAULT_DIRS = ['.next/static'];

/** The published file types that can reference a source map. */
const SCRIPT_OR_STYLE = /\.(js|css)$/;

/**
 * A line holding nothing but a `sourceMappingURL` comment, in either the
 * JavaScript (line comment) or the CSS (block comment) form, naming an
 * external map or an inline data URI.
 */
const OWN_LINE_PATTERNS = [
  /^\s*\/\/[#@]\s*sourceMappingURL=.*$/,
  /^\s*\/\*[#@]\s*sourceMappingURL=[\s\S]*?\*\/\s*$/,
];

/**
 * A `sourceMappingURL` comment at the end of a line that also holds code.
 * Only ever emitted at the end of a chunk, so stripping the comment cannot
 * move any mapped code.
 */
const TRAILING_PATTERNS = [
  /\s*\/\/[#@]\s*sourceMappingURL=.*$/,
  /\s*\/\*[#@]\s*sourceMappingURL=[^*]*?\*\/\s*$/,
];

/** Every file of a directory, recursively, in a stable order. */
const listFiles = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? listFiles(path.join(dir, entry.name))
        : [path.join(dir, entry.name)]
    )
    .sort();

/**
 * The content of a script or style sheet without its `sourceMappingURL`
 * comments, or undefined when it had none.
 */
const removeMapReferences = (content) => {
  let changed = false;
  const lines = content.split('\n').flatMap((line) => {
    if (OWN_LINE_PATTERNS.some((pattern) => pattern.test(line))) {
      changed = true;
      return [];
    }
    for (const pattern of TRAILING_PATTERNS) {
      if (pattern.test(line)) {
        changed = true;
        return [line.replace(pattern, '').trimEnd()];
      }
    }
    return [line];
  });
  return changed ? lines.join('\n') : undefined;
};

/** Moves a file, falling back to a copy across file systems. */
const moveFile = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if (error.code !== 'EXDEV') {
      throw error;
    }
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
};

/**
 * Hides the source maps of one directory of published files. Returns the
 * number of maps moved and of files stripped of their map references.
 */
const hideSourcemapsOf = (dir) => {
  if (!fs.existsSync(dir)) {
    throw new Error(`Directory not found: ${dir}`);
  }
  const files = listFiles(dir);

  // Strip the map references of the published scripts and styles. Only
  // trailing comment lines are removed, so no mapped position shifts.
  let stripped = 0;
  for (const file of files.filter((file) => SCRIPT_OR_STYLE.test(file))) {
    const content = fs.readFileSync(file, 'utf8');
    const cleaned = removeMapReferences(content);
    if (cleaned !== undefined) {
      fs.writeFileSync(file, cleaned);
      stripped += 1;
    }
  }

  // Move every map, referenced or not, into the private directory, keeping
  // the path it had inside the published directory. The private directory is
  // cleared first, so maps of an earlier release cannot be mistaken for the
  // ones of this one.
  const privateDir = path.join(
    path.dirname(dir),
    PRIVATE_DIR_NAME,
    path.basename(dir)
  );
  const maps = files.filter((file) => file.endsWith('.map'));
  if (maps.length > 0) {
    fs.rmSync(privateDir, { recursive: true, force: true });
  }
  for (const map of maps) {
    moveFile(map, path.join(privateDir, path.relative(dir, map)));
  }

  return { dir, privateDir, moved: maps.length, stripped };
};

/** Hides the source maps of every given directory. */
const hidePublishedSourcemaps = (dirs) =>
  dirs.map((dir) => hideSourcemapsOf(path.resolve(dir)));

const main = () => {
  const dirs = process.argv.slice(2);
  const results = hidePublishedSourcemaps(
    dirs.length > 0 ? dirs : DEFAULT_DIRS
  );
  for (const { dir, privateDir, moved, stripped } of results) {
    if (moved === 0 && stripped === 0) {
      console.log(`${dir}: no source maps or map references found`);
    } else {
      console.log(
        `${dir}: moved ${moved} source map(s) into ${privateDir} and ` +
          `stripped the map references of ${stripped} file(s)`
      );
    }
  }
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error && error.message ? error.message : error);
    process.exit(1);
  }
}

module.exports = { hidePublishedSourcemaps, removeMapReferences };
