import {constants} from 'node:fs';
import {access, stat} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {chromium} from '@playwright/test';
import {safeBrowserStartupError} from './a11y_browser_diagnostics.mjs';

export async function launchTestChrome() {
  // CI verifies the package. Local runs must provide a verified executable.
  const executablePath = process.env.ASLA_TEST_CHROME;
  if (!executablePath || !isAbsolute(executablePath)) {
    throw safeBrowserStartupError();
  }
  try {
    await access(executablePath, constants.X_OK);
    if (!(await stat(executablePath)).isFile()) {
      throw new Error('Expected a regular executable file');
    }
    return await chromium.launch({
      executablePath,
      headless: true,
      chromiumSandbox: true,
      args: [
        '--disable-background-networking', '--no-first-run',
        '--host-resolver-rules=MAP * 0.0.0.0, EXCLUDE 127.0.0.1',
      ],
    });
  } catch (error) {
    throw safeBrowserStartupError(error);
  }
}
