import assert from 'node:assert/strict';
import test from 'node:test';
import {BrowserStartupError, safeBrowserStartupError} from './a11y_browser_diagnostics.mjs';

const canary = 'private-path-cookie-token-canary';
const cases = [
  ['SANDBOX_DENIED', 'FATAL: No usable sandbox!\n<process did exit: exitCode=null, signal=SIGTRAP>'],
  ['SANDBOX_DENIED', 'The SUID sandbox helper binary was found, but is not configured correctly.'],
  ['SANDBOX_DENIED', 'Failed to move to new namespace: PID namespaces supported, errno = Operation not permitted'],
  ['MISSING_LIBRARY', 'chrome: error while loading shared libraries: libExample.so: cannot open shared object file'],
  ['EXECUTION_PERMISSION', 'spawn /private/chrome EACCES'],
  ['EXECUTION_PERMISSION', 'access failed', 'EACCES'],
  ['BROWSER_CRASH', '<process did exit: exitCode=null, signal=SIGSEGV>'],
  ['OTHER_UNRESOLVED', 'Target page, context or browser has been closed'],
  ['OTHER_UNRESOLVED', '<process did exit: exitCode=null, signal=SIGKILL>'],
  ['OTHER_UNRESOLVED', 'spawn /private/chrome ENOENT'],
];

for (const [expected, message, code] of cases) {
  test(`${expected}: ${message.split(':')[0]}`, () => {
    const original = Object.assign(new Error(`${message}\n${canary}`), {code});
    const safe = safeBrowserStartupError(original);
    assert.ok(safe instanceof BrowserStartupError);
    assert.equal(safe.message, expected);
    assert.equal(safe.cause, undefined);
    assert.ok(!safe.stack.includes(canary));
    assert.deepEqual(Object.keys(safe), []);
  });
}
