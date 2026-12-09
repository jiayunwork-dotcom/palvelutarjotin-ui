/**
 * Guards the configuration the release source map and license notice
 * pipeline relies on, so a future change cannot silently break it:
 *
 *   - browser source maps must be generated: the third-party license
 *     notices are read from them and Sentry Debug ID injection needs them;
 *   - the hook that writes the license notices into public/ during the
 *     build must stay wired;
 *   - the build must hide the diagnostic maps from the published output
 *     only after they have been injected with Debug IDs.
 */
const fs = require('fs');
const path = require('path');

describe('the release pipeline configuration', () => {
  const config = require('../../next.config.js');

  it('generates the browser source maps the notices and injection need', () => {
    expect(config.productionBrowserSourceMaps).toBe(true);
  });

  it('writes the third-party license notices during the build', () => {
    expect(typeof config.compiler?.runAfterProductionCompile).toBe('function');
  });

  it('hides the source maps only after injecting their Debug IDs', () => {
    const { scripts } = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')
    );
    const steps = scripts.build.split('&&').map((step) => step.trim());
    const build = steps.findIndex((step) => step === 'next build');
    const inject = steps.findIndex((step) =>
      step.startsWith('sentry-cli sourcemaps inject')
    );
    const hide = steps.findIndex((step) =>
      step.includes('hide-published-sourcemaps')
    );
    expect(build).toBeGreaterThanOrEqual(0);
    expect(inject).toBeGreaterThan(build);
    expect(hide).toBeGreaterThan(inject);
  });
});
