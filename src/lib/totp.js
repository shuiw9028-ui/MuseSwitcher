'use strict';

/**
 * Built-in authenticator wrapper.
 *
 * TOTP generation and otpauth:// parsing are delegated to the open-source
 * `otpauth` project (https://github.com/hectorm/otpauth, MIT License).
 * Everything runs locally; no secret is sent to any third-party website.
 */
const { TOTP, URI } = require('otpauth');

const ALGORITHMS = new Set(['SHA1', 'SHA256', 'SHA512']);

function parseInput(input) {
  const params = { secret: '', digits: 6, period: 30, algorithm: 'SHA1', issuer: '', label: '' };
  const raw = String(input == null ? '' : input).trim();
  if (!raw) throw new Error('未填写 2FA 密钥');

  if (/^otpauth:\/\//i.test(raw)) {
    if (!/^otpauth:\/\/totp\//i.test(raw)) throw new Error('仅支持 TOTP 类型的 otpauth 链接');
    let uri;
    try {
      uri = URI.parse(raw);
    } catch {
      throw new Error('otpauth 链接格式无效');
    }
    params.secret = uri.secret && uri.secret.base32 ? uri.secret.base32 : '';
    params.digits = Number(uri.digits) || 6;
    params.period = Number(uri.period) || 30;
    params.algorithm = String(uri.algorithm || 'SHA1').toUpperCase().replace(/[^A-Z0-9]/g, '');
    params.issuer = uri.issuer || '';
    try {
      params.label = decodeURIComponent(new URL(raw).pathname.replace(/^\/+/, ''));
    } catch {
      params.label = uri.label || '';
    }
  } else {
    params.secret = raw;
  }

  const secret = params.secret.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  if (!secret) throw new Error('未填写 2FA 密钥');
  if (!/^[A-Z2-7]+$/.test(secret)) throw new Error('2FA 密钥不是有效的 Base32（只能包含 A-Z 和 2-7）');
  if (secret.length < 8) throw new Error('2FA 密钥长度过短');
  if (!Number.isInteger(params.digits) || params.digits < 6 || params.digits > 8) {
    throw new Error('仅支持 6–8 位 TOTP 验证码');
  }
  if (!Number.isInteger(params.period) || params.period < 1 || params.period > 300) {
    throw new Error('TOTP 周期必须在 1–300 秒之间');
  }
  if (!ALGORITHMS.has(params.algorithm)) throw new Error('仅支持 SHA1 / SHA256 / SHA512');
  params.secret = secret;
  return params;
}

/**
 * Generate a TOTP code using the built-in open-source authenticator.
 * @param {string} input Base32 secret or otpauth://totp/... URL
 * @param {{now?: number, digits?: number, period?: number, algorithm?: string}} [options]
 */
function generate(input, options = {}) {
  const params = parseInput(input);
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const digits = options.digits || params.digits;
  const period = options.period || params.period;
  const algorithm = String(options.algorithm || params.algorithm).toUpperCase();
  if (!Number.isInteger(digits) || digits < 6 || digits > 8) throw new Error('仅支持 6–8 位 TOTP 验证码');
  if (!Number.isInteger(period) || period < 1 || period > 300) throw new Error('TOTP 周期必须在 1–300 秒之间');
  if (!ALGORITHMS.has(algorithm)) throw new Error('仅支持 SHA1 / SHA256 / SHA512');

  const otp = new TOTP({ secret: params.secret, digits, period, algorithm });
  const code = otp.generate({ timestamp: now });
  const counter = Math.floor(now / 1000 / period);
  const nowSeconds = Math.floor(now / 1000);
  const remaining = period - (nowSeconds % period);
  return {
    code,
    digits,
    period,
    algorithm,
    counter,
    remaining,
    expiresAt: (counter * period + period) * 1000,
    now,
  };
}

module.exports = { parseInput, generate, backend: 'otpauth' };
