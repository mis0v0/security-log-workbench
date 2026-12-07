export class BrowserStartupError extends Error {}

// Keep Playwright launch logs in memory and return only a fixed error code.
export function safeBrowserStartupError(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (/error while loading shared libraries:|Library not loaded:|error loading shared library/i.test(message)) {
    return new BrowserStartupError('MISSING_LIBRARY');
  }
  if (/no usable sandbox|sandbox helper binary was found, but is not configured correctly|failed to move to new namespace[^\r\n]*operation not permitted|apparmor[^\r\n]*user namespace[^\r\n]*denied/i.test(message)) {
    return new BrowserStartupError('SANDBOX_DENIED');
  }
  if (error?.code === 'EACCES' || /\bspawn[^\r\n]*\bEACCES\b/.test(message)) {
    return new BrowserStartupError('EXECUTION_PERMISSION');
  }
  if (/process did exit:[^\r\n]*\bsignal=SIG(?:ABRT|BUS|ILL|SEGV|TRAP)\b/.test(message)) {
    return new BrowserStartupError('BROWSER_CRASH');
  }
  return new BrowserStartupError('OTHER_UNRESOLVED');
}
