import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { readFileSync } from 'node:fs';

test('security regression: prototype options cannot poison later default matches', () => {
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { minimatch } from 'minimatch';
    const options = JSON.parse('{"__proto__":{"nocase":true}}');
    minimatch('FAI-CACHE-BOUNDARY.TXT', 'fai-cache-boundary.txt', options);
    assert.equal(minimatch('FAI-CACHE-BOUNDARY.TXT', 'fai-cache-boundary.txt'), false);
    assert.equal(minimatch('FAI-UNTOUCHED.TXT', 'fai-untouched.txt'), false);
    assert.equal(minimatch('FAI-CACHE-BOUNDARY.TXT', 'fai-cache-boundary.txt', {nocase:true}), true);
  `], { stdio: 'pipe', timeout: 5_000 });
});

test('security regression: escaped literal names cannot widen or suppress a match', () => {
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { minimatch, escape } from 'minimatch';
    for (const windowsPathsNoEscape of [false, true]) {
      const options = { windowsPathsNoEscape, magicalBraces: true };
      for (const literal of ['!secret.txt', '#notes.md', 'x{a,b}', 'x*y?.ts']) {
        const pattern = escape(literal, options);
        assert.equal(minimatch(literal, pattern, options), true, literal);
        for (const other of ['other.txt', 'secret.txt', 'notes.md', 'xa', 'xb', 'xanythingy1.ts'])
          assert.equal(minimatch(other, pattern, options), false, literal + ' must not match ' + other);
      }
    }
    const literal = 'x' + String.fromCharCode(92) + '*';
    const pattern = escape(literal) + '.{js,ts}';
    // On POSIX a backslash can be a literal filename character; on Windows
    // minimatch normalizes it as a path separator before matching.
    assert.equal(minimatch(literal + '.js', pattern, { platform: 'linux' }), true);
    assert.equal(minimatch('x' + String.fromCharCode(92) + 'anything.js', pattern, { platform: 'linux' }), false);
  `], { stdio: 'pipe', timeout: 5_000 });
});

test('security regression: compiling a long wildcard path stays bounded', () => {
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { Minimatch } from 'minimatch';
    const matcher = new Minimatch(Array(32_000).fill('*').join('/'));
    assert.equal(matcher.match('single'), false);
  `], { stdio: 'pipe', timeout: 8_000 });
});

test('security regression: repeated large patterns do not exhaust the bounded heap', () => {
  execFileSync(process.execPath, ['--max-old-space-size=128', '--expose-gc', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { minimatch } from 'minimatch';
    // Letter alternatives force real expansion; large numeric ranges have a
    // separate optimization that would not exercise the retained-row cache.
    for (let index = 0; index < 12; index++) {
      assert.equal(minimatch('no-match', '{a,b}'.repeat(15) + '/unique-' + index), false);
      global.gc();
    }
  `], { stdio: 'pipe', timeout: 20_000, maxBuffer: 64 * 1024 });
});

test('the lock retains only the patched matcher and legacy lint calls use the same implementation', () => {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, { version: string }> };
  const matchers = Object.entries(lock.packages).filter(([path]) => path.endsWith('/minimatch'));
  assert.equal(matchers.length, 1); assert.equal(matchers[0][1].version, '11.0.10');
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    import { installLegacyMinimatchCall } from './scripts/lint-minimatch-compat.mjs';
    import { minimatch as esmMatch } from 'minimatch';
    installLegacyMinimatchCall(); installLegacyMinimatchCall();
    const require = createRequire(import.meta.url), match = require('minimatch');
    for (const [value, pattern, options, expected] of [
      ['src/app/page.tsx', '**/*.{ts,tsx}', {}, true], ['.hidden.ts', '**/*.ts', {}, false],
      ['.hidden.ts', '**/*.ts', {dot:true}, true], ['renderPanel', 'render*', {}, true],
      ['src/app/page.tsx', '**/*.js', {}, false], ['src/app/page.tsx', '*.tsx', {matchBase:true}, true],
      ['Foo', 'foo', {nocase:true}, true], ['foo', '!bar', {}, true]
    ]) {
      assert.equal(match(value, pattern, options), expected);
      assert.equal(match(value, pattern, options), esmMatch(value, pattern, options));
      assert.equal(new match.Minimatch(pattern, options).match(value), expected);
    }
    assert.equal(match.defaults({dot:true})('.a', '*'), true);
    assert.equal(match.makeRe('src/**/*.tsx').test('src/app/page.tsx'), true);
    const { ESLint } = require('eslint');
    const lint = new ESLint({ overrideConfig: { rules: {
      'react/jsx-handler-names': ['error', { eventHandlerPrefix: 'handle', eventHandlerPropPrefix: 'on' }],
      'react/forbid-component-props': ['error', { forbid: [{ propNamePattern: 'private*' }] }],
      'import/no-internal-modules': ['error', { forbid: ['restricted/**'] }]
    } } });
    const [result] = await lint.lintText('export function Sample(){return <Panel privateToken="synthetic"/>}', {filePath:'src/lint-minimatch-synthetic.tsx'});
    assert(result.messages.some(message => message.ruleId === 'react/forbid-component-props'));
    const [blocked] = await lint.lintText('import "restricted/private";', {filePath:'src/lint-minimatch-synthetic.tsx'});
    assert(blocked.messages.some(message => message.ruleId === 'import/no-internal-modules'));
  `], { stdio: 'pipe', timeout: 60_000 });
});
