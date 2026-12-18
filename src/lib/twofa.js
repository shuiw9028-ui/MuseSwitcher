'use strict';

const totp = require('./totp');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Built-in authenticator entry point. Codes are generated locally with the
 * open-source otpauth library; there is no captcha and no third-party page.
 *
 * The only wait is at a 30-second boundary or when a previous code was rejected,
 * so the next code is guaranteed to be fresh.
 */
async function generate(secret, options = {}) {
  const excludeCode = options.excludeCode || '';
  const minRemaining = options.minRemaining || 3;
  let result = totp.generate(secret);
  for (let attempt = 0; attempt < 3; attempt++) {
    const needsNextWindow = result.remaining < minRemaining || (excludeCode && result.code === excludeCode);
    if (!needsNextWindow) break;
    const waitMs = Math.max(500, (result.remaining + 0.35) * 1000);
    await sleep(waitMs);
    result = totp.generate(secret);
  }
  return { ...result, source: 'builtin' };
}

module.exports = { generate };
