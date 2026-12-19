'use strict';

/**
 * Guest preload (runs inside the embedded Muse webview, isolated from page scripts).
 * It watches the page mode, performs the email/password/2FA login flow on request,
 * and asks the host for TOTP codes (never handles the 2FA secret itself).
 */
const { ipcRenderer } = require('electron');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const norm = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();

const state = {
  token: 0,
  running: false,
  lastMode: '',
  lastUrl: '',
  lastTitle: '',
  reqSeq: 0,
  pendingTotp: new Map(),
};

const video = {
  active: false,
  jobId: '',
  uploadWaiter: null,
  manualSend: false, actionSeq: 0, lastAction: 0,
};

const CLICKABLE_SELECTOR = [
  'button', 'a', '[role="button"]', '[role="link"]', '[role="radio"]', '[role="option"]',
  '[role="menuitem"]', 'label', 'input[type="submit"]', 'input[type="button"]',
].join(',');

function send(channel, payload) {
  try {
    ipcRenderer.sendToHost(channel, payload);
  } catch {}
}

// Keyboard events inside an Electron webview do not bubble to its host.
window.addEventListener('keydown', event => {
  if (event.isTrusted && event.key === 'Escape' && !event.isComposing && !event.repeat)
    send('worker:escape');
},true);

function dbg(...args) {
  try {
    console.log('[guest]', ...args);
  } catch {}
}

function isVisible(el) {
  if (!el || !el.isConnected) return false;
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

function isEnabled(el) {
  return !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getAttribute('aria-disabled') !== 'true';
}

function textOf(el) {
  if (!el) return '';
  const text = el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '';
  return norm(text);
}

function clickEl(el) {
  if (!el) return false;
  try {
    el.scrollIntoView({ block: 'center', inline: 'center' });
  } catch {}
  try {
    el.click();
    return true;
  } catch {
    return false;
  }
}

function readLabelText(input) {
  try {
    if (input.labels && input.labels.length) return norm([...input.labels].map(textOf).join(' | '));
  } catch {}
  const byFor = input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null;
  return byFor ? norm(textOf(byFor)) : '';
}

function setInputValue(el, value) {
  if (!el) return false;
  try { el.focus({ preventScroll: true }); } catch {}
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  try { el.dispatchEvent(new Event('blur', { bubbles: true })); } catch {}
  return el.value === value;
}

function appMarkersPresent() {
  const direct = document.querySelector([
    '[data-testid="hatch-nav-chat"]',
    '[data-testid^="hatch-nav-"]',
    '[data-testid="hatch-composer-stop-button"]',
    '[data-testid="hatch-dock-more"]',
  ].join(','));
  if (direct) return true;
  const composer = [...document.querySelectorAll('textarea, [contenteditable="true"]')].find((el) => {
    const hint = `${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''}`;
    return /消息|message|ask muse|给\s*muse\s*发消息/i.test(hint);
  });
  return !!composer;
}

function findEmailInput() {
  const inputs = [...document.querySelectorAll('input')].filter((el) => {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (!['text', 'email', 'tel'].includes(type)) return false;
    if (!isVisible(el) || !isEnabled(el)) return false;
    const hint = `${el.getAttribute('autocomplete') || ''} ${el.getAttribute('inputmode') || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''}`;
    if (/one-time-code|安全码|验证码|\bcode\b|otp|搜索|搜尋|search|検索/i.test(hint)) return false;
    if (el.getAttribute('maxlength') === '1') return false;
    return true;
  });
  if (!inputs.length) return null;
  let best = null;
  let bestScore = -Infinity;
  for (const el of inputs) {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
    const hint = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''} ${readLabelText(el)} ${el.getAttribute('name') || ''}`;
    let score = 0;
    if (type === 'email') score += 10;
    if ((el.getAttribute('inputmode') || '') === 'email') score += 8;
    if (autocomplete.includes('username')) score += 7;
    if (/邮箱|手机号|电子邮件|email|phone|username/i.test(hint)) score += 7;
    if (type === 'text') score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function findPasswordInput() {
  return [...document.querySelectorAll('input[type="password"]')].find((el) => isVisible(el) && isEnabled(el)) || null;
}

function otpFields() {
  const inputs = [...document.querySelectorAll('input')].filter((el) => {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (!['text', 'tel', 'number', 'password'].includes(type)) return false;
    return isVisible(el) && isEnabled(el);
  });
  const boxes = inputs.filter((el) => el.getAttribute('maxlength') === '1');
  if (boxes.length >= 4) {
    return { inputs: boxes, multiple: true, primary: boxes[0] };
  }
  const candidates = inputs.filter((el) => {
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password') return false;
    const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
    const hint = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''} ${readLabelText(el)} ${el.getAttribute('name') || ''}`;
    const maxlength = parseInt(el.getAttribute('maxlength') || '0', 10);
    if (autocomplete.includes('one-time-code')) return true;
    if ((el.getAttribute('inputmode') || '') === 'numeric') return true;
    if (/验证码|安全码|one[- ]?time|security code|verification code|\bcode\b/i.test(hint)) return true;
    if (maxlength >= 4 && maxlength <= 8) return true;
    return false;
  });
  if (!candidates.length) return null;
  // Prefer the one marked as a one-time-code field.
  candidates.sort((a, b) => {
    const score = (el) => {
      const hint = `${el.getAttribute('autocomplete') || ''} ${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''}`;
      return /one-time-code|验证码|安全码|code/i.test(hint) ? 2 : 1;
    };
    return score(b) - score(a);
  });
  return { inputs: [candidates[0]], multiple: false, primary: candidates[0] };
}

function findClickable(re, options = {}) {
  const maxLen = options.maxLen || 100;
  const exclude = options.exclude || null;
  const all = [...document.querySelectorAll(CLICKABLE_SELECTOR)];
  let best = null;
  let bestScore = -Infinity;
  const seen = new Set();
  for (const raw of all) {
    const el = raw.closest('button, a, [role="button"], [role="link"], [role="radio"], [role="option"], [role="menuitem"], label, input[type="submit"]') || raw;
    if (seen.has(el)) continue;
    seen.add(el);
    if (!isVisible(el) || !isEnabled(el)) continue;
    const text = textOf(el);
    if (!text || text.length > maxLen) continue;
    if (exclude && exclude.test(text)) continue;
    if (!re.test(text)) continue;
    let score = 0;
    if (el.matches('button, [role="button"], input[type="submit"]')) score += 5;
    if (el.matches('a, [role="link"]')) score += 3;
    if (el.matches('label, [role="radio"]')) score += 2;
    score += Math.max(0, 3 - Math.floor(text.length / 20));
    if (el.closest('main, [role="main"], [role="dialog"], [aria-modal="true"]')) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function findPasswordOption() {
  return findClickable(
    /改为使用密码|使用密码登录|使用密码|输入密码|用密码登录|用密码|password instead|use (?:your )?password|enter (?:your )?password|log in with (?:your )?password|sign in with (?:your )?password/i,
    { maxLen: 90, exclude: /忘记|forgot|重置|reset|显示|隐藏|show|hide|改为使用.*(?:邮箱|短信|whatsapp)/i }
  );
}

function findTryAnotherWay() {
  return findClickable(
    /try another way|try another|other ways?|more options|其他方式|尝试其他方式|换一种方式/i,
    { maxLen: 80, exclude: /登录|sign in|sign up|注册/i }
  );
}

function findAuthenticatorOption() {
  const el = findClickable(
    /身份验证应用|身份验证器|验证器应用|验证器|authenticator|authentication app|auth app/i,
    { maxLen: 100, exclude: /备用|backup|恢复|recovery|无法使用|don'?t have|没有/i }
  );
  if (!el) return null;
  return el;
}

function findPrimaryButton(scope = document) {
  const root = scope && scope.querySelectorAll ? scope : document;
  const candidates = [...root.querySelectorAll('button, input[type="submit"], [role="button"]')]
    .filter((el) => isVisible(el) && isEnabled(el));
  const converted = [];
  for (const el of candidates) {
    const text = textOf(el);
    if (!text) continue;
    if (/social|google|facebook|instagram|whatsapp|apple|forgot|忘记|reset|重置|try another|改为使用密码|用密码|back|返回|取消|cancel|备用|backup|记住|remember|resend|重发/i.test(text)) continue;
    let score = -1;
    if (/^(继续|下一步|登录|验证|确认|提交|完成|next|continue|log in|login|sign in|verify|confirm|submit|done)$/i.test(text)) score = 30;
    else if (/^(继续|下一步|登录|验证|确认|提交|完成|next|continue|log in|sign in|verify|confirm|submit|done)\b/i.test(text)) score = 12;
    if (score < 0) continue;
    if (el.matches('button[type="submit"], input[type="submit"]')) score += 3;
    if (/^(继续|下一步|next|continue)$/i.test(text)) score += 2;
    converted.push({ el, text, score });
  }
  converted.sort((a, b) => b.score - a.score);
  return converted.length ? converted[0].el : null;
}

function clickSubmitFor(input, preferNext = false) {
  if (!input) return false;
  const form = input.form || input.closest('form');
  if (form) {
    const nativeSubmit = [...form.querySelectorAll('button[type="submit"], input[type="submit"]')].find((el) => isVisible(el) && isEnabled(el));
    if (nativeSubmit) return clickEl(nativeSubmit);
    const formButton = findPrimaryButton(form);
    if (formButton) return clickEl(formButton);
    try {
      if (typeof form.requestSubmit === 'function') {
        form.requestSubmit();
        return true;
      }
    } catch {}
  }
  const scope = input.closest('[role="dialog"], [aria-modal="true"]') || document;
  const btn = findPrimaryButton(scope);
  if (btn) return clickEl(btn);
  if (preferNext) {
    const globalBtn = findPrimaryButton(document);
    if (globalBtn) return clickEl(globalBtn);
  }
  input.focus();
  for (const type of ['keydown', 'keypress', 'keyup']) {
    input.dispatchEvent(new KeyboardEvent(type, {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true,
    }));
  }
  return true;
}

// A remembered-profile landing page is a separate screen, not an email form.
// Only the selected account's public address is needed to choose a card.
function profilePicker() {
  if (location.protocol !== 'https:' || !/(^|\.)(?:muse\.ai|meta\.com)$/i.test(location.hostname) ||
      appMarkersPresent() || findPasswordInput() || otpFields() || findEmailInput()) return null;
  const other = findClickable(/^(?:使用其(?:他|它)(?:账|帐)户|使用其他账号|切换账号|use (?:an? )?(?:other|different|another) account|log in with another account|別のアカウントを使用)$/i);
  if (!other) return null;
  if (/(^|\.)meta\.com$/i.test(location.hostname) && !/\bMuse\b/i.test(document.body.innerText)) return null;
  const cards = [];
  const actions = [...document.querySelectorAll('button,[role="button"],a,[role="link"],input[type="submit"]')]
    .filter(b => !b.closest('header,nav,[role="banner"],[role="navigation"]') && isEnabled(b) && isVisible(b) &&
      /^(?:登录|登入|继续|log ?in|sign in|continue|ログイン)$/i.test(textOf(b)));
  for (const button of actions) {
    let box = button.parentElement;
    for (let i=0; box && box !== document.body && i<8; i++,box=box.parentElement) {
      if (box.contains(other) || actions.some(b=>b!==button && box.contains(b))) break;
      const addresses = (box.innerText || '').match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/ig) || [];
      if (addresses.length !== 1) continue;
      cards.push({email:addresses[0].toLowerCase(),button});
      break;
    }
  }
  return {cards,other};
}

let choosingProfile = false;
ipcRenderer.on('host:select-profile',async (_event,{email}={}) => {
  if (choosingProfile || video.active || !email || !profilePicker()) return;
  choosingProfile = true;
  const token = ++state.token;
  cancelPendingTotp();
  state.running = false;
  // Avoid acting on a card while it hydrates, or acting again after a redirect.
  await sleep(600);
  if (token !== state.token || video.active) return;
  const screen = profilePicker();
  if (!screen) { publishMode(true); return; }
  const matches = screen.cards.filter(card=>card.email === email.trim().toLowerCase());
  const button = matches.length === 1 ? matches[0].button : screen.other;
  progress('email',matches.length === 1 ? '正在使用当前账号的登录卡片' : '正在切换到其他账户登录');
  clickEl(button);
  await sleep(15000);
  if (token === state.token && profilePicker()) {
    send('guest:login-failed',{message:'登录卡片没有继续，请重试或手动选择账号'});
  }
});

// Ignore video previews, ordinary dialogs, settings and connection buttons.
// Dismiss only the initial shopping promotion, once per page.
let shoppingClosed = false, shoppingUntil = 0;
function dismissShoppingGuide() {
  if (!shoppingUntil) shoppingUntil = Date.now() + 120000;
  if (shoppingClosed || Date.now() > shoppingUntil || !/(^|\.)muse\.ai$/i.test(location.hostname)) return;
  const boxes = new Set(document.querySelectorAll('dialog,[role="dialog"],[aria-modal="true"],[data-testid*="shopping" i]'));
  for (const el of document.querySelectorAll('[aria-label="关闭"],[aria-label="Close" i],[aria-label="閉じる"],[data-testid*="close" i]')) {
    for (let node=el.parentElement, i=0;node && node!==document.body && i<7;i++,node=node.parentElement) {
      if (node.querySelector('[data-hatch-composer-chrome]')) break;
      if (['absolute','fixed'].includes(getComputedStyle(node).position)) boxes.add(node);
    }
  }
  for (const box of boxes) {
    if (!isVisible(box) || box.querySelector('video,textarea,input,[contenteditable="true"],[data-hatch-composer-chrome]')) continue;
    const text = norm(box.innerText);
    if (box.querySelector('[data-message-author-role],.hatch-chat-groupable-bubble,[data-hatch-thread]')) continue;
    if (text.length > 1500 || !/购物|購物|shop(?:ping)? (?:smarter|faster)|ショッピング|買い物|浏览全部|browse all/i.test(text)) continue;
    if (['Walmart','Expedia','Shop Pay','Link by Stripe'].filter(n=>text.toLowerCase().includes(n.toLowerCase())).length < 2) continue;
    const controls = [...box.querySelectorAll('button,[role="button"]')].filter(b=>isVisible(b) && isEnabled(b));
    const close = controls.find(b => [b.getAttribute('aria-label'), b.title, textOf(b), b.querySelector('svg title')?.textContent]
      .some(t=>/^(关闭(?:弹窗|对话框)?|關閉|close(?: dialog)?|dismiss|閉じる|×|✕|✖|x)$/i.test(norm(t))));
    const rect = box.getBoundingClientRect();
    const icons = controls.filter(b=>{
      const r = b.getBoundingClientRect();
      return !textOf(b) && !b.title && b.querySelector('svg') && r.width<=56 && r.height<=56 &&
        r.top>=rect.top && r.top-rect.top<60 && r.right<=rect.right && rect.right-r.right<60;
    });
    const target = close || (icons.length===1 && icons[0]);
    if (target && clickEl(target)) { shoppingClosed=true; return; }
  }
}


function modeNow() {
  const host = location.hostname;
  const isMeta = /(?:^|\.)meta\.com$|(?:^|\.)facebook\.com$|(?:^|\.)instagram\.com$/i.test(host);
  const isMuse = /(?:^|\.)muse\.ai$/i.test(host);
  if (!isMuse && !isMeta) return 'foreign';
  if (isMuse && appMarkersPresent()) return 'app';
  if (profilePicker()) return 'picker';
  if (findPasswordInput() || findEmailInput() || otpFields() || findPasswordOption() || findTryAnotherWay()) return 'login';
  if (appMarkersPresent()) return 'app';
  if (document.readyState !== 'complete') return 'loading';
  return 'other';
}

function loginMarkersPresent() {
  return !!(findEmailInput() || findPasswordInput() || otpFields() || findPasswordOption() || findTryAnotherWay() || appMarkersPresent());
}

function publishMode(force = false) {
  const mode = modeNow();
  if (mode === 'app') dismissShoppingGuide();
  const url = location.href;
  if (!force && mode === state.lastMode && url === state.lastUrl && document.title === state.lastTitle) return;
  state.lastMode = mode;
  state.lastUrl = url;
  state.lastTitle = document.title;
  dbg('mode', mode, url);
  send('guest:mode', { mode, url, title: document.title });
}

function findError() {
  const bodyText = document.body ? document.body.innerText : '';
  if (!bodyText) return null;
  const fatal = bodyText.match(/too many (?:attempts|tries)|尝试次数过多|账号已被?(?:锁定|停用|禁用)|account (?:has been )?(?:locked|disabled|suspended)|暂时无法登录/i);
  if (fatal) return { type: 'fatal', message: '账号被限制或尝试次数过多，请在页面中手动处理' };
  const codeErr = bodyText.match(/incorrect (?:security )?code|invalid (?:security )?code|(?:security |verification )?code (?:you entered )?(?:is )?(?:incorrect|invalid)|wrong code|验证码(?:不正确|错误|无效|有误)|你输入的验证码不正确|安全码不正确/i);
  if (codeErr) return { type: 'code', message: '验证码未通过，请重试' };
  const passwordErr = bodyText.match(/incorrect password|wrong password|password (?:you entered |is )?(?:incorrect|invalid)|密码不正确|密码错误|你输入的密码不正确|输入的密码有误/i);
  if (passwordErr) return { type: 'password', message: '密码不正确，请检查账号密码' };
  return null;
}

function progress(step, text) {
  send('guest:progress', { step, text });
}

class LoginFailure extends Error {}

async function waitUntil(fn, timeout, token, interval = 180) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (token !== state.token) return null;
    try {
      const value = fn();
      if (value) return value;
    } catch {}
    await sleep(interval);
  }
  return null;
}

function requestTotp(excludeCode, token) {
  return new Promise((resolve) => {
    const requestId = `totp-${++state.reqSeq}-${Date.now()}`;
    const timer = setTimeout(() => {
      const item = state.pendingTotp.get(requestId);
      if (!item) return;
      state.pendingTotp.delete(requestId);
      dbg('totp request timeout');
      resolve({ ok: false, error: '获取 2FA 验证码超时' });
    }, 64000);
    state.pendingTotp.set(requestId, { resolve, timer });
    dbg('totp request sent', { exclude: !!excludeCode });
    send('guest:totp-request', { requestId, excludeCode: excludeCode || '' });
  });
}

function cancelPendingTotp() {
  for (const [id, item] of state.pendingTotp) {
    clearTimeout(item.timer);
    item.resolve({ ok: false, error: '登录已取消', canceled: true });
    state.pendingTotp.delete(id);
  }
}

function fail(message) {
  throw new LoginFailure(message);
}

async function runLogin(credentials, token) {
  const alive = () => token === state.token;
  const email = String(credentials.email || '');
  const password = String(credentials.password || '');

  dbg('login start');
  // 1. Already logged in, or wait for the login screen to render.
  if (appMarkersPresent()) {
    send('guest:login-success', { message: '账号已处于登录状态' });
    return;
  }
  progress('open', '打开 Muse');
  const firstScreen = await waitUntil(
    () => findEmailInput() || findPasswordInput() || otpFields() || findPasswordOption() || findTryAnotherWay() || appMarkersPresent(),
    20000,
    token
  );
  if (!alive()) return;
  if (appMarkersPresent()) {
    send('guest:login-success', { message: '账号已处于登录状态' });
    return;
  }
  if (!firstScreen) fail('登录页面加载超时');

  // A remembered profile can go straight to the password / method screen.
  if (!findPasswordInput() && !findPasswordOption() && !findTryAnotherWay() && !otpFields()) {
    progress('email', '填写邮箱');
    const emailInput = await waitUntil(() => findEmailInput() || findPasswordInput() || findPasswordOption() || findTryAnotherWay() || otpFields(), 8000, token);
    if (!alive()) return;
    if (!emailInput) fail('未找到邮箱输入框');
    if (findEmailInput()) {
      // React/Next hydration can reset a controlled input filled too early. Wait for
      // document load plus a short settle, then verify the value survives before submit.
      if (document.readyState !== 'complete') {
        await waitUntil(() => document.readyState === 'complete', 4000, token);
      }
      await sleep(1200);
      if (!alive()) return;
      const waitEmailChange = (ms) => waitUntil(() => {
        if (findPasswordInput() || findPasswordOption() || findTryAnotherWay()) return 'password-path';
        if (!findEmailInput() && (otpFields() || appMarkersPresent())) return 'next-screen';
        const err = findError();
        if (err) return err;
        return null;
      }, ms, token);
      let emailAttempts = 0;
      let afterEmail = null;
      while (alive() && emailAttempts < 4) {
        let input = findEmailInput();
        if (!input) break;
        if (!setInputValue(input, email)) fail('无法填入邮箱');
        // A controlled field may be reset by hydration. Refill if it gets wiped.
        await sleep(260);
        if (!alive()) return;
        input = findEmailInput();
        if (!input) break;
        if (input.value !== email) {
          await sleep(240);
          input = findEmailInput();
          if (!input) break;
          setInputValue(input, email);
          await sleep(200);
        }
        clickSubmitFor(findEmailInput() || input);
        emailAttempts++;
        dbg('email submitted', emailAttempts);
        afterEmail = await waitEmailChange(emailAttempts === 1 ? 2200 : 7000);
        if (!alive()) return;
        if (afterEmail) break;
        dbg('email not accepted yet, retrying', emailAttempts);
        await sleep(250);
      }
      if (!alive()) return;
      if (!afterEmail && !findEmailInput()) {
        // The next screen may still be rendering.
        afterEmail = await waitEmailChange(7000);
      }
      if (afterEmail && afterEmail.type) fail(afterEmail.message);
      if (afterEmail === null) fail('提交邮箱后页面没有继续，请检查账号是否正确');
    }
  }

  // 3. The login screen may default to an emailed security code. Switch to password.
  if (!findPasswordInput()) {
    progress('password', '切换到密码登录');
    let switched = false;
    for (let i = 0; i < 5 && alive(); i++) {
      if (findPasswordInput()) { switched = true; break; }
      const passwordOption = findPasswordOption();
      if (passwordOption) {
        clickEl(passwordOption);
        if (await waitUntil(() => findPasswordInput() || findError(), 4500, token)) break;
        continue;
      }
      const tryAnother = findTryAnotherWay();
      if (tryAnother) {
        clickEl(tryAnother);
        await sleep(650);
        const option = await waitUntil(() => findPasswordOption() || findPasswordInput(), 4000, token);
        if (option) {
          if (findPasswordInput()) break;
          clickEl(option);
          await waitUntil(() => findPasswordInput() || findError(), 4500, token);
          break;
        }
        continue;
      }
      if (otpFields() || findTryAnotherWay()) {
        await sleep(400);
        continue;
      }
      // A login landing button may have to be opened first.
      const entry = findClickable(/^(登录|log in|sign in)$/i, { maxLen: 30, exclude: /创建|create|注册|sign up/i });
      if (entry) {
        clickEl(entry);
        await sleep(600);
        continue;
      }
      await sleep(350);
    }
    if (!alive()) return;
    const err = findError();
    if (err) fail(err.message);
    if (!findPasswordInput()) fail('未找到密码输入框，登录页面结构可能已变化');
  }

  // 4. Password step.
  progress('password', '输入密码');
  dbg('password step');
  let passwordAttempts = 0;
  while (alive() && !findPasswordInput()) {
    if (findPasswordOption()) { clickEl(findPasswordOption()); await sleep(600); continue; }
    if (findTryAnotherWay()) { clickEl(findTryAnotherWay()); await sleep(600); continue; }
    break;
  }
  while (alive()) {
    const pw = findPasswordInput();
    if (!pw) break;
    if (passwordAttempts >= 2) fail('密码提交后仍未通过，请检查账号或密码');
    passwordAttempts++;
    if (!setInputValue(pw, password)) fail('无法填入密码');
    await sleep(220);
    clickSubmitFor(pw);
    dbg('password submitted', passwordAttempts);
    const result = await waitUntil(() => {
      const err = findError();
      if (err) return { error: err };
      if (!findPasswordInput()) return { moved: true };
      if (otpFields() || findAuthenticatorOption()) return { moved: true };
      return null;
    }, 9000, token);
    if (!alive()) return;
    if (result && result.error) fail(result.error.message);
    if (!result || !result.moved) {
      if (passwordAttempts >= 2) fail('密码提交后页面没有继续，请检查账号或密码');
      continue;
    }
    break;
  }
  if (!alive()) return;
  if (appMarkersPresent()) {
    send('guest:login-success', { message: '登录成功' });
    return;
  }

  // 5. Authenticator method chooser.
  progress('method', '选择身份验证器');
  dbg('method step', { otpVisible: !!otpFields() });
  if (!otpFields()) {
    let methodTries = 0;
    const methodReady = await waitUntil(() => {
      if (appMarkersPresent()) return 'app';
      if (otpFields()) return 'otp';
      const auth = findAuthenticatorOption();
      if (auth) {
        methodTries++;
        clickEl(auth);
        const submit = findPrimaryButton();
        if (submit) clickEl(submit);
        return null;
      }
      const tryAnother = findTryAnotherWay();
      if (tryAnother && methodTries < 4) {
        methodTries++;
        clickEl(tryAnother);
        return null;
      }
      const err = findError();
      if (err) throw new LoginFailure(err.message);
      return null;
    }, 12000, token, 260);
    if (!alive()) return;
    if (methodReady === 'app') {
      send('guest:login-success', { message: '登录成功' });
      return;
    }
    if (!methodReady || (!otpFields() && !appMarkersPresent())) fail('未找到身份验证器选项');
  }
  if (appMarkersPresent()) {
    send('guest:login-success', { message: '登录成功' });
    return;
  }

  // 6. TOTP code step. Ask the host for a fresh code from the built-in authenticator.
  progress('code', '获取 2FA 验证码');
  dbg('otp step');
  let codeFailures = 0;
  let lastCode = '';
  const codeStart = Date.now();
  while (alive() && Date.now() - codeStart < 100000) {
    if (appMarkersPresent()) {
      send('guest:login-success', { message: '登录成功' });
      return;
    }
    let otp = otpFields();
    if (!otp) {
      const err = findError();
      if (err) fail(err.message);
      const auth = findAuthenticatorOption();
      if (auth) {
        clickEl(auth);
        await sleep(250);
        const submit = findPrimaryButton();
        if (submit) clickEl(submit);
        await waitUntil(() => otpFields() || appMarkersPresent(), 5000, token);
        continue;
      }
      const tryAnother = findTryAnotherWay();
      if (tryAnother) {
        clickEl(tryAnother);
        await sleep(600);
        continue;
      }
      await sleep(300);
      continue;
    }

    const totp = await requestTotp(lastCode, token);
    if (!alive()) return;
    dbg('totp result', { ok: !!totp.ok, source: totp.source || '', error: totp.error || '' });
    if (!totp.ok) fail(totp.error || '无法获取 2FA 验证码');
    lastCode = totp.code;
    progress('code', '验证码已生成（内置验证器），正在提交');
    if (otp.multiple) {
      for (let i = 0; i < otp.inputs.length && i < totp.code.length; i++) {
        setInputValue(otp.inputs[i], totp.code[i]);
        await sleep(70);
      }
    } else {
      setInputValue(otp.primary, totp.code);
    }
    await sleep(220);
    const target = otp.multiple ? otp.inputs[otp.inputs.length - 1] : otp.primary;
    clickSubmitFor(target, true);
    progress('code', '验证码已提交，正在确认…');
    dbg('otp submitted');

    let lastWaitText = '';
    const outcome = await waitUntil(() => {
      if (appMarkersPresent()) return { app: true };
      const err = findError();
      if (err) return { error: err };
      if (!otpFields()) return { moved: true };
      const waitText = (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').slice(0, 140);
      if (waitText !== lastWaitText) {
        lastWaitText = waitText;
        dbg('otp-wait', document.title, waitText);
      }
      return null;
    }, 9000, token);

    if (!alive()) return;
    if (outcome && outcome.app) {
      send('guest:login-success', { message: '登录成功' });
      return;
    }
    if (outcome && outcome.error) {
      if (outcome.error.type === 'code' && codeFailures < 2) {
        codeFailures++;
        progress('code', '验证码未通过，正在获取新的验证码');
        await sleep(700);
        continue;
      }
      fail(outcome.error.message);
    }
    if (outcome && outcome.moved) {
      // The page may be loading the workspace now.
      let lastLandingText = '';
      const landed = await waitUntil(() => {
        if (appMarkersPresent() || findError() || findAuthenticatorOption()) return true;
        const landingText = (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').slice(0, 140);
        if (landingText !== lastLandingText) {
          lastLandingText = landingText;
          dbg('landing-wait', document.title, landingText);
        }
        return false;
      }, 10000, token);
      if (!alive()) return;
      if (appMarkersPresent()) {
        send('guest:login-success', { message: '登录成功' });
        return;
      }
      const err = findError();
      if (err) {
        if (err.type === 'code' && codeFailures < 2) {
          codeFailures++;
          continue;
        }
        fail(err.message);
      }
      if (findAuthenticatorOption()) continue;
      fail('验证码提交后页面没有继续，请重试');
    }
    if (codeFailures >= 2) fail('验证码多次未通过，请检查 2FA 密钥或设备时间');
    codeFailures++;
    progress('code', '等待页面响应后重试');
    await sleep(800);
  }
  if (!alive()) return;
  if (appMarkersPresent()) {
    send('guest:login-success', { message: '登录成功' });
    return;
  }
  fail('登录流程超时，请在页面中手动完成');
}

/* ------------------------------------------------------------ video workshop */

class VideoFailure extends Error {
  constructor(message, kind = 'error', extra = {}) {
    super(message);
    this.kind = kind;
    this.extra = extra || {};
  }
}

const VIDEO_WAIT_LIMIT_MS = 15 * 60 * 1000;
const VIDEO_QUOTA_RE = /(?:已达(?:到)?|超出|超过|触及|用完|耗尽).{0,18}(?:视频|生成).{0,10}(?:数量上限|上限|配额|额度|限额)|(?:视频|生成).{0,12}(?:额度|限额|配额).{0,14}(?:上限|不足|不够|用尽|耗尽|用完|已满|达到|挡住|超出)|(?:额度|限额|配额).{0,8}(?:用尽|耗尽|用完|不足|不够|已满|已达|达到|挡住)|(?:没有|没|无)(?:可用)?(?:视频)?(?:额度|配额|credits?)|(?:weekly (?:video )?(?:limit|allowance)|(?:video )?quota).{0,15}(?:exceeded|reached|exhausted|used up)|(?:reached|exceeded|used up).{0,30}(?:weekly (?:video )?(?:limit|allowance)|video quota)|insufficient (?:quota|credits)|out of credits/i;

const VIDEO_ERROR_RE = /(?:抱歉|对不起)[^。]{0,60}(?:无法|不能)|无法(?:为你|为您)?生成|生成失败|视频生成失败|(?:没能|未能)(?:生成|完成)|(?:something went wrong|unable to (?:generate|create)|failed to generate|generation failed|video generation failed|rate limit|try again later)/i;
const MODEL_LIMIT_RE = /(?:旧模型|老模型|(?:内置|当前)?模型.{0,10}(?:最长|最多|上限|限制|只支持|输入为).{0,8}10\s*秒|10\s*秒.{0,10}(?:上限|限制|最长|最多))/i;
const VIDEO_FINAL_RE = /(?:视频已生成|生成完成|已完成|做好了|生成好了|搞定|已经生成|完成生成|video (?:is )?ready|has been generated|generated successfully|generation (?:is )?complete|is done|finished generating|生成しました|できました|完了)/i;
const VIDEO_QUESTION_RE = /(?:\?|？|请(?:重新)?上传|请求上传|请上传|需要上传|上传源视频|请提供|需要你|需要您|是否需要|要不要|请确认|需要我|能否提供|upload (?:the )?(?:source )?video|please upload|please provide|please confirm|do you want|source video)/i;
const VIDEO_STARTED_RE = /(?:已开始生成|开始生成|正在生成|正在制作|生成中|完成后(?:我会)?发给你|完成后发给你|稍后发给你|我会(?:把)?(?:视频|结果)?发给你|视频生成后(?:我会)?发给你|once (?:it'?s|it is) (?:done|ready)|will send (?:it|the video)|started generating|generation (?:has )?started)/i;
const UNCONFIRMED_RE = /未确认送达|送达未确认|尚未确认送达|未确认发送|配信未確認|送信未確認|配信を確認できません|delivery (?:not confirmed|unconfirmed)|unconfirmed delivery/i;
const SEND_PENDING_RE = new RegExp(UNCONFIRMED_RE.source + String.raw`|仍在发送中|送信中|\bSending\b(?:…|\.{3})?`, 'i');
const SEND_FAILED_RE = /未送达|发送失败|送信に失敗|Failed to send|Not delivered/i;
const DELIVERY_RE = new RegExp(SEND_PENDING_RE.source + '|' + SEND_FAILED_RE.source, 'i');
// A delayed client acknowledgement is not a server-side rejection.
const SEND_STALL_MS = 60000;
const SEND_RECHECK_MS = 90000;
const VIDEO_SRC_NAME_RE = /([A-Za-z0-9._-]+\.(?:mp4|webm|mov))/i;
// Only classify text scoped to this turn. A structured receipt cannot by itself
// mark a job successful: a matching video must still be verified and saved.
const REPLY_FOOTER = /(?:Muse\s*已连接|已连接\s*\d*\s*项预定任务|智能体功能导览|查看所有预定任务|(?:今天|昨天)\s+\S.{0,50}\b\d{1,2}:\d{2}\b)/i;
const QUOTA_NEGATED = /(?:并非|不是|没有|尚未|未达|未超|不存在|不再|若|如果|假如|是否).{0,16}(?:额度不足|用尽|用完|上限|超限)|(?:额度|限额|配额).{0,8}(?:充足|足够|未用完|未耗尽|未达|已恢复|还剩|有剩余)|(?:not|never)\s+(?:yet\s+)?(?:reached|exceeded|exhausted)/i;
// Some Muse responses omit the task label but keep the requested status separator.
// These short receipts are only meaningful inside the original, bounded turn.
const VIDEO_RECEIPT = /^(?:【任务结果·(m-[a-z0-9]+)】\s*)?(生成中|已完成|额度不足|(?:视频)?生成失败)\s*[｜|丨:：]\s*(.*)$/i;
// Normalize only the reply protocol, never the user's submitted text.
// Muse can render a status character by character, even across blocks.
function normalizeReceiptText(raw) {
  return String(raw || '').replace(/[\u200b-\u200d\ufeff]/g,'').replace(/\*\*/g,'')
    .replace(/生\s*成\s*失\s*败(?=\s*[｜|丨:：])/g,'生成失败')
    .replace(/(生成失败|生成中|已完成|额度不足)\s*([｜|丨:：])\s*/g,'$1$2')
    .replace(/(【任务结果·m-[a-z0-9]+】)\s*(?=生成中|已完成|额度不足|(?:视频)?生成失败|视频模型安全检查|视频工具完整性检查)/gi,'$1')
    .replace(/^(?:[❌⚠❗✖]\ufe0f?\s*)+(?=(?:视频)?生成失败)/gm,'');
}
const CHECK_FAILURE = /^(?:视频模型安全检查(?:拦截|未通过)|视频工具完整性检查(?:未通过|失败))[,，、\s]*(?:未产出视频|未生成视频|未出片)[。.!！]?$/;
function isCheckFailure(text) {
  return CHECK_FAILURE.test(String(text).replace(/\s+/g,''));
}
function readVideoFeedback(raw, endMarker) {
  const id = String(endMarker).match(/【最高指令结束·(m-[a-z0-9]+)】/i)?.[1];
  const plain = [];
  let receipt = null;
  let quotaReceipt = null;
  let conflictingReceipt = false;
  const text = normalizeReceiptText(String(raw || '').split(REPLY_FOOTER,1)[0].slice(0,12000))
    .replace(/^(?:回执规则|固定格式|状态只选一项|提交规则).*$/gm,'')
    .replace(/(【任务结果·m-[a-z0-9]+】)[ \t]+/gi,'$1')
    .replace(/([^\n])(?=【任务结果·m-[a-z0-9]+】)/gi,'$1\n')
    // Split only after an acknowledgement in the same line. Never detach
    // a quota example, negation or an unrelated receipt from its label.
    .replace(/^(生成中[｜|丨][^\n]*?)(?=你已达到每周视频生成数量上限|额度不足[｜|丨])/gm,'$1\n');
  for (const part of text.split(/\r?\n/)) {
    const line = norm(part).replace(/^(?:Muse|助手)\s*[:：]\s*/i,'');
    if (!line || /【(?:最高指令|提交正文)|^(?:回执规则|固定格式|状态只选一项|提交规则)/.test(line)) continue;
    const checkOwner=line.match(/^【任务结果·(m-[a-z0-9]+)】\s*(.*)$/i);
    if (checkOwner && checkOwner[1]!==id) { conflictingReceipt = true; continue; }
    if (receipt && receipt.status !== '生成中') conflictingReceipt = true;
    if (isCheckFailure(checkOwner ? checkOwner[2] : line)) {
      receipt={status:'生成失败',reason:checkOwner ? checkOwner[2] : line};
      continue;
    }
    let parsed = line.match(VIDEO_RECEIPT);
    if (parsed || line.includes('【任务结果')) {
      if (parsed && (!parsed[1] || (id && parsed[1] === id)) && !parsed[3].includes('【任务结果')) {
        // Adjacent bubbles may be concatenated. Check the owner before
        // splitting, so a foreign failure cannot turn into a local one.
        if(parsed[2]==='生成中') {
          const next=parsed[3].match(/(?:视频)?生成失败\s*[｜|丨:：]\s*(.+)$/);
          if(next && !/(?:若|如|不是|并非|示例|没有|不会|假如|避免).{0,10}$/.test(parsed[3].slice(0,next.index)))
            parsed=next[0].match(VIDEO_RECEIPT);
        }
        receipt = {status:parsed[2].replace(/^视频/,''),reason:parsed[3]};
        if (receipt.status==='额度不足') quotaReceipt=receipt;
      }
      else conflictingReceipt = true;
      continue; // Never reinterpret another turn's receipt as a plain error.
    }

    plain.push(line);
  }
  // Within this turn a later activity indicator cannot retract a quota error.
  if (quotaReceipt) receipt=quotaReceipt;
  const status = receipt?.status || '';
  const reason = receipt?.reason || '';
  const sentences = plain.join('\n').split(/[\n。！？!?；;]/).map(norm).filter(Boolean);
  const low = (s) => VIDEO_QUOTA_RE.test(s) && !QUOTA_NEGATED.test(s);
  // A service quota banner can arrive after a "generating" acknowledgement.
  const quotaLine = sentences.find(low) ||
    sentences.find(s=>/你已达到每周视频生成数量上限|过去7天视频生成额度已达上限/.test(s.replace(/\s+/g,'')) && !QUOTA_NEGATED.test(s));
  const quota = status === '额度不足' || !!quotaLine || (status === '生成失败' && low(reason));
  const failedLine = sentences.slice().reverse().find(s => VIDEO_ERROR_RE.test(s) && !/并非生成失败|不是生成失败|未发生生成失败/.test(s));
  // A "failed" bubble can describe the model's inability to check a result,
  // not a failed render. Match within the owned reply, never in the prompt.
  const unclear = /(?:返回)?结果(?:暂时|暂|仍|尚)?(?:无法确认|不能确认|未能确认|不确定)|(?:暂时|暂|仍|尚)?(?:无法|未能)确认(?:视频)?(?:生成)?结果/;
  const ambiguousLine = !receipt || status==='生成中' ? sentences.find(s=>
    /^(?:已提交|视频模型|服务端返回|视频生成结果|生成结果)/.test(s) && unclear.test(s.replace(/\s/g,''))) : '';
  const outcome = status==='生成失败' ? reason : ambiguousLine || '';
  const resultUnknown = !quota && unclear.test(outcome.replace(/\s/g,'')) &&
    !/(?:未产出视频|未生成视频|未出片|安全检查|审核拦截|政策拒绝|已明确失败|确认未生成)/.test(outcome);
  const explicitFailure = status === '生成失败' && !quota && !resultUnknown;
  const failure = !resultUnknown && (explicitFailure || !!failedLine);
  let message = '';
  if (quota) {
    const weekly = /每周|本周|这周|(?:最近|过去|近)\s*[7七]\s*[天日]|weekly/i.test([quotaLine,reason].join(' '));
    message = weekly ? '视频额度不足：该账号已达到每周视频生成上限。' : '视频额度不足：该账号当前没有可用的视频生成额度。';
  } else if (resultUnknown) {
    const detail=norm(outcome.split(/(?:立即升级|升级即可|https?:\/\/|[\n。！？!?；;])/i,1)[0]);
    message='Muse 回执：'+detail.slice(0,80);
  } else if (failure) {
    const detail = norm((status === '生成失败' ? reason : failedLine || '').split(/(?:立即升级|升级即可|https?:\/\/|[\n。！？!?；;])/i,1)[0])
      .replace(/^(?:这个视频没能生成|视频生成失败|生成失败|任务失败|失败)\s*[:：｜|丨]?\s*/,'');
    message = detail ? `生成失败：${detail.slice(0,80)}${detail.length > 80 ? '…' : '。'}` : 'Muse 未能生成视频。';
  }
  const after = plain.join(' ');
  // Only explicit, complete failure receipts can authorize a new attempt.
  // Never infer retry permission from timeouts, a substring or a shortened log.
  const retryable = explicitFailure && !conflictingReceipt && !plain.length &&
    !/安全|审核|拦截|政策|限制|违规|额度|已完成|风控|禁止|敏感|不支持|拒绝|超时|未送达|仍在发送|已生成|【最高指令|【提交正文/.test(text) &&
    /^(?:(?:视频工具)?完整性检查(?:未通过|失败)|(?:视频生成|视频|生成)?(?:工具|服务|系统|服务器)(?:暂时不可用|繁忙|内部错误|临时故障))(?:[，,](?:未产出视频|未生成视频|未出片))?[。.!！]?$/.test(reason.replace(/\s+/g,''));
  return {after,quota,failure,explicitFailure,resultUnknown,retryable,message,
    started:!quota && !failure && (status === '生成中' || VIDEO_STARTED_RE.test(after)),
    finished:!quota && !failure && (status === '已完成' || VIDEO_FINAL_RE.test(after)),
    limited:!resultUnknown && !/(?:安全检查|完整性检查)/.test(reason+' '+after) &&
      !/(?:并非|不是|没有).{0,6}(?:旧模型|老模型)/.test(reason+' '+after) &&
      (MODEL_LIMIT_RE.test(after) || MODEL_LIMIT_RE.test(reason))};
}

function agentStopButton() {
  const direct = [...document.querySelectorAll('[data-testid="hatch-composer-stop-button"]')].find(isVisible);
  if (direct) return direct;
  const root = composerRoot();
  if (root) {
    for (const button of root.querySelectorAll('button[aria-label]')) {
      if (!isVisible(button)) continue;
      const label = norm(button.getAttribute('aria-label'));
      if (/^(?:stop|stop generating|stop generating response|停止|停止生成|停止思考)$/i.test(label)) return button;
    }
  }
  return null;
}



function composerRoot() {
  const roots=[...document.querySelectorAll('[data-hatch-composer-chrome]')];
  return roots.find(root=>[...root.querySelectorAll('textarea')].some(isVisible)) || roots[0] || null;
}

function composerTextarea() {
  const root = composerRoot();
  return root ? [...root.querySelectorAll('textarea')].find(isVisible) || null : null;
}

function composerSendButton() {
  const root = composerRoot();
  if (!root) return null;
  const labels = new Set(['发送', 'Send', '发送消息', 'Send message', '送信', 'メッセージを送信']);
  return [...root.querySelectorAll('button')].find((button) => {
    if (!isVisible(button) || !isEnabled(button) || button.matches(':disabled') ||
        button.closest('[aria-disabled="true"],[inert]') || getComputedStyle(button).pointerEvents==='none') return false;
    const label = (button.getAttribute('aria-label') || button.title || button.innerText || '').trim();
    if (labels.has(label)) return true;
    const testid = (button.getAttribute('data-testid') || '').toLowerCase();
    return /composer.*send/.test(testid) && !/stop|cancel/.test(testid);
  }) || null;
}

function attachmentButtons() {
  const root = composerRoot();
  if (!root) return [];
  const buttons = [...root.querySelectorAll('[data-pel-click="chat_remove_attachment_click"], button[aria-label="移除附件"], button[aria-label="Remove attachment"], button[aria-label="移除"]')];
  return buttons.filter(isVisible);
}

function attachmentCount() {
  return attachmentButtons().length;
}


const CARD_SELECTOR = '[data-hatch-video-wrapper]';
const MEDIA_SELECTOR = '[data-hatch-thread-media]';
const USER_TURN = '[data-is-user="true"],[data-from-me="true"],[data-outgoing="true"],[data-message-direction="outgoing"],[data-sender="user"],[data-testid="hatch-user-message"],[data-hatch-user-message],[data-message-role="user"],[data-testid="user-message"],[data-message-author-role="user"],[data-author="user"],[data-role="user"]';
const IGNORE_MEDIA = '[data-hatch-composer-chrome],textarea,script,style,template,noscript,[contenteditable="true"]';


const NON_RESULT_UI = [
  'header','nav','aside','[role="banner"]','[role="navigation"]','[role="toolbar"]',
  '[data-testid*="avatar" i]','[class*="avatar" i]','[data-testid*="chat-header" i]',
  '[data-testid*="profile" i]','[aria-label*="头像"]','[aria-label*="avatar" i]',
  '[data-hatch-composer-chrome]','[data-hatch-attachment]','[data-attachment-id]',
].join(',');
const ASSISTANT = '[data-message-role="assistant"],[data-message-author-role="assistant"],[data-author="assistant"],[data-role="assistant"]';
const REPLY = ASSISTANT + ',.hatch-chat-groupable-bubble';
const OVERLAY = 'dialog,[role="dialog"],[aria-modal="true"],[data-testid*="media-viewer"],[data-testid*="video-viewer"],[data-testid*="lightbox" i],[data-hatch-media-viewer]';

// New profiles may receive an unrelated scheduled-task tutorial immediately
// after Send. Exclude its text, suggested questions and demo media together.
const GUIDE_HEADER = /^(?:[\s\p{So}\uFE0F]*)(?:(?:Tip|ヒント|提示|小贴士|小技巧|技巧)\s*#?\s*\d{1,2}\s*[:：.、\-]|タスクをスケジュールすれば、私が続けます)/iu;
function isGuideBlock(el) {
  if (!el) return false;
  return el.matches('[data-testid*="onboarding" i],[data-hatch-onboarding]') ||
    GUIDE_HEADER.test((el.textContent || '').slice(0,180));
}

function guideFor(el) {
  const parent = el.closest('[data-testid*="onboarding" i],[data-hatch-onboarding],' + REPLY);
  if (parent && isGuideBlock(parent)) return true;
  const block = el.closest('p,li,div');
  if (block && isGuideBlock(block)) return true;
  // Some versions put the illustration in a separate media-only sibling.
  const media = el.closest(MEDIA_SELECTOR);
  if (!media || el.closest(CARD_SELECTOR)) return false;
  const row = parent || media;
  return isGuideBlock(row.previousElementSibling) && !/【任务结果·|视频已生成|生成完成/.test(row.textContent || '');
}

function videoCards() {
  const cards = new Set();
  for (const el of document.querySelectorAll(`${CARD_SELECTOR},video,[data-video-url],[data-video-src],[data-play-url],[data-playback-url],[data-stream-url],a[href],${MEDIA_SELECTOR}`)) {
    if (el.closest(`${IGNORE_MEDIA},${USER_TURN},${NON_RESULT_UI},${OVERLAY}`) || guideFor(el)) continue;
    if (el.matches('a') && !VIDEO_SRC_NAME_RE.test(el.getAttribute('href') || '')) continue;
    const wrapper = el.closest(CARD_SELECTOR);
    const media = el.closest(MEDIA_SELECTOR);
    if (!wrapper && media?.querySelector(CARD_SELECTOR)) continue;
    // Body-level videos (e.g. the floating Muse mascot) are never results.
    if (!wrapper && !media && !el.closest(REPLY)) continue;
    const card = wrapper || media || el;
    if (!wrapper && !card.matches('video,[data-video-url],[data-video-src],[data-play-url],a[href]') &&
        !card.querySelector('video,[data-video-url],[data-video-src],[data-play-url],a[href*=".mp4"]') &&
        !VIDEO_SRC_NAME_RE.test([card.getAttribute('data-hatch-thread-media'),card.getAttribute('aria-label')].join(' ')) &&
        !/["'](?:mimeType|type|kind)["']\s*:\s*["']video(?:\/|["'])/i.test(media?.getAttribute('data-hatch-thread-media')||'') &&
        !card.matches('[data-playback-url],[data-stream-url]') && !isVideoFileTile(card)) continue;
    if (card.matches('video[loop]') && !media && !wrapper) continue;
    if (card.closest('[data-testid*="user-message"],[data-message-role="user"]')) continue;
    cards.add(card);
  }
  return [...cards];
}

// A user may keep chatting in the worker. Only observe real input; never
// cancel events, inspect the typed prompt, or treat our own .click() as a send.
function noteManualAction(event) {
  if (!video.active || !event.isTrusted) return;
  // A file-picker change from the worker is also a trusted input event;
  // only an edit in the text field transfers control to a human.
  if (event.type==='input' && !event.target.matches?.('textarea,[contenteditable="true"]')) return;
  video.lastAction = Date.now();
  video.actionSeq++;
  if (!composerRoot()?.contains(event.target)) return;
  if (event.type==='input') video.manualEdit=true;
  if (!video.chatNoted && ['keydown','input','click'].includes(event.type)) {
    video.chatNoted=true;
    send('worker:manual-chat',{jobId:video.jobId});
  }
  const enter = event.type==='keydown' && event.key==='Enter' && !event.shiftKey && !event.isComposing;
  if (enter || (event.type==='click' && composerSendButton()?.contains(event.target))) video.manualSend=true;
}
for (const type of ['pointerdown','click','keydown','input','wheel']) {
  document.addEventListener(type,noteManualAction,{capture:true,passive:true});
}
function manualInProgress() {
  if (Date.now()-video.lastAction<8000) return true;
  // A controlled input can stay focused and echo our own sent text after
  // the user bubble is on screen. A different draft is protected even if blurred.
  const draft = composerTextarea()?.value || '';
  return !!draft.trim() && (video.manualEdit || video.chatNoted || draft !== video.submittedText);
}

const MESSAGE_ID = ['data-message-id','data-hatch-message-id','data-msg-id'];
const REPLY_TO = ['data-reply-to-message-id','data-reply-to','data-parent-message-id','data-in-reply-to','data-hatch-reply-to'];
const TASK_ID = ['data-generation-id','data-task-id','data-hatch-task-id'];
const attrSelector = keys => keys.map(key=>'['+key+']').join(',');
const BUBBLE = '.hatch-chat-groupable-bubble';
const MESSAGE = [REPLY,attrSelector(MESSAGE_ID)].join(',');
const LINKED = attrSelector([...REPLY_TO,...TASK_ID]);
const QUOTE = 'blockquote,[data-quoted-message],[data-testid*="quoted-message"],[data-hatch-quoted-message]';
const NO_READ = [IGNORE_MEDIA,NON_RESULT_UI,OVERLAY,QUOTE,'[hidden]','[aria-hidden="true"]'].join(',');
const SIDE_PANEL = '[data-testid*="sidebar" i],[class*="sidebar" i]';
function attrOf(el,keys) {
  if(!el) return '';
  for(const key of keys) {
    const v=el.getAttribute(key)?.trim();
    if(v && v.length<=180) return v;
  }
  return '';
}

// Some versions expose the same bubble class for both authors. In that case
// an unclassified chat message is a boundary, not permission to take its media.
function laterMessage(el) {
  if(el.closest(USER_TURN)) return true;
  if(!el.matches(BUBBLE) || el.closest(ASSISTANT) || isGuideBlock(el)) return false;
  const text=norm(normalizeReceiptText(el.textContent));
  if(!text || isCheckFailure(text) || VIDEO_RECEIPT.test(text) || el.querySelector(CARD_SELECTOR+','+MEDIA_SELECTOR)) return false;
  if(/^(?:【任务结果·|(?:视频)?(?:生成中|已完成|额度不足|生成失败)\s*[｜|丨])/.test(text)) return false;
  return !DELIVERY_RE.test(text) && !VIDEO_STARTED_RE.test(text) && !VIDEO_FINAL_RE.test(text) &&
    !VIDEO_QUOTA_RE.test(text) && !VIDEO_ERROR_RE.test(text);
}

function receiptOf(row) {
  if(!row || row.querySelector(USER_TURN+','+QUOTE)) return null;
  const text=norm(normalizeReceiptText(row.textContent)).replace(/^(?:Muse|助手)\s*[:：]\s*/i,'');
  const tags=text.match(/【任务结果·m-[a-z0-9]+】/gi);
  if(!tags) return null;
  const m=text.match(VIDEO_RECEIPT);
  return tags.length===1 && m?.[1] ? {id:m[1],status:m[2],text} : {id:'',status:''};
}

// Never extend ownership from a nearby acknowledgement to a different
// message. Across a user boundary we require a link on the result itself.
function routeReplies({start,prompt,thread,stop,endMarker,follows,guard}) {
  const id=endMarker.match(/·(m-[a-z0-9]+)】/i)?.[1];
  const scope=thread || document.body;
  const linkedValue=(el,keys)=>{
    const owner=el.closest(attrSelector(keys));
    return owner && owner!==scope && scope.contains(owner) && !owner.contains(start) ? attrOf(owner,keys) : '';
  };
  const promptRow=start.parentElement.closest(attrSelector(MESSAGE_ID));
  const promptId=promptRow && promptRow!==scope && scope.contains(promptRow) &&
    (!prompt || promptRow===prompt || promptRow.contains(prompt) || prompt.contains(promptRow)) ? attrOf(promptRow,MESSAGE_ID) : '';
  const beforeStop=el=>!stop || (follows(el,stop) && !el.contains(stop));
  const inThread=el=>{
    if(!scope.contains(el) || !follows(start,el) || prompt?.contains(el) ||
       el.closest(NO_READ+','+USER_TURN) || guideFor(el)) return false;
    const panel=el.closest(SIDE_PANEL);
    return !panel || panel.contains(start);
  };
  const isolated=!!stop || !!guard?.isolated || video.manualSend;
  const blocked=isolated && !stop;
  const later=[];
  const taskIds=new Set();
  const completedMessages=new Set();
  const ownTask=attrOf(prompt,TASK_ID);
  if(ownTask) taskIds.add(ownTask);
  const receipts=new Map();
  const read=row=>{
    if(!receipts.has(row)) receipts.set(row,receiptOf(row));
    return receipts.get(row);
  };
  const markerRows=[];
  const rows=scope.querySelectorAll(MESSAGE+','+LINKED+',p,[role="alert"]');
  for(const row of rows) {
    if(!row.textContent.includes('【任务结果') || !inThread(row)) continue;
    const r=read(row);
    if(r) markerRows.push({row,id:r.id});
    if(!id || r?.id!==id) continue;
    const parent=linkedValue(row,REPLY_TO);
    if(parent && parent!==promptId) continue;
    const task=linkedValue(row,TASK_ID);
    if(task) taskIds.add(task);
    const messageId=linkedValue(row,MESSAGE_ID);
    if(messageId && r.status==='已完成') completedMessages.add(messageId);
    if((blocked || !beforeStop(row)) && !later.includes(r.text)) later.push(r.text);
  }
  const cards=[];
  const proof=new Map();
  for(const card of videoCards()) {
    if(!inThread(card)) continue;
    const owner=card.closest(MESSAGE);
    const parent=linkedValue(card,REPLY_TO);
    const task=linkedValue(card,TASK_ID);
    const r=read(owner || card);
    // A foreign tagged reply may be followed by a separate media-only row.
    // It cannot borrow the positional fallback of the workstation turn.
    const preceding=markerRows.findLast(m=>m.row.contains(card) || follows(m.row,card));
    const messageId=linkedValue(card,MESSAGE_ID);
    const messageMatched=messageId && completedMessages.has(messageId);
    const siblings=owner?.querySelectorAll(CARD_SELECTOR);
    if(isolated && siblings?.length>1 && !card.matches(LINKED)) continue;
    const label=card.getAttribute('aria-label') || card.getAttribute('data-file-name') || '';
    const file=label.match(/(?:^|\s)(m-[a-z0-9]+)\.(?:mp4|mov|webm)(?=$|\s)/i)?.[1];
    // A conflicting parent, job or label is a veto even within the first turn.
    if((parent && parent!==promptId) || (task && taskIds.size && !taskIds.has(task)) ||
       (r && r.id!==id) || (file && file!==id)) continue;
    let reason='';
    if(parent && promptId===parent) reason='原消息回复';
    else if(task && taskIds.has(task)) reason='生成任务编号';
    else if(id && r?.id===id && r.status==='已完成') reason='同条完成回执';
    else if(messageMatched) reason='同一回复编号';
    else if(id && file===id) reason='原件编号';
    else if(!blocked && beforeStop(card) && (!preceding || preceding.id===id)) reason='原消息范围';
    if(!reason) continue;
    cards.push(card);
    proof.set(card,reason);
  }
  // One output was requested. Do not race two contradictory claims to disk.
  if(isolated && guard?.expected===1 && cards.length>1) {
    const strong=cards.filter(card=>proof.get(card)!=='原消息范围');
    const keep=strong.length===1 ? strong[0] : null;
    for(const card of cards) if(card!==keep) proof.delete(card);
    return {cards:keep?[keep]:[],proof,later,isolated,blocked};
  }
  return {cards,proof,later,isolated,blocked};
}

function videoTurn(endMarker,guard) {
  if (!document.body || !endMarker) return null;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let start = null;
  let count = 0;
  let stop = null;
  let node;
  let tail = '';
  while ((node = walker.nextNode())) {
    if (!node.parentElement || node.parentElement.closest(NO_READ)) continue;
    if (node.parentElement.closest(ASSISTANT)) {
      tail='';
      continue;
    }
    const part = tail + node.nodeValue;
    if (part.includes(endMarker)) {
      start = node;
      count++;
      stop = null;
      tail = '';
    } else if (start && !stop && /【最高指令·m-[a-z0-9]+】/i.test(part)) {
      stop = node.parentElement.closest('.hatch-chat-groupable-bubble,' + USER_TURN) || node;
      tail = '';
    } else {
      tail = part.slice(-Math.max(endMarker.length, 48));
    }
  }
  if (!start) return null;
  const follows = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const prompt = start.parentElement.closest(USER_TURN) || start.parentElement.closest(BUBBLE);
  const thread = start.parentElement.closest('[role="log"],[data-hatch-thread],[data-testid="hatch-thread"]');
  if (stop && thread && !thread.contains(stop)) stop=null;
  for (const bubble of (thread || document.body).querySelectorAll(USER_TURN+','+BUBBLE)) {
    if(!follows(start,bubble) || prompt?.contains(bubble) || bubble.closest(NO_READ)) continue;
    const panel=bubble.closest(SIDE_PANEL);
    if(panel && !panel.contains(start)) continue;
    if ((!stop || follows(bubble,stop)) && laterMessage(bubble)) {
      stop=bubble;
      break;
    }
  }
  const {cards,proof,later,isolated,blocked}=routeReplies({start,prompt,thread,stop,endMarker,follows,guard});
  const {after,guide}=blocked ? {after:'',guide:false} : turnText({walker,start,stop,thread,prompt,endMarker,follows});
  return {start,count,after:[after,...later].filter(Boolean).join('\n'),guide,cards,proof,hasNextTurn:isolated};
}

// Older messages can be virtualized. Move only the conversation pane
// containing messages, never the navigation, asset list, or page controls.
function previousMessagePage() {
  const selector = [USER_TURN, REPLY, '[role="log"]', '[data-hatch-thread]', '[data-testid="hatch-thread"]',
    MEDIA_SELECTOR, CARD_SELECTOR].join(',');
  const roots = [...document.querySelectorAll(selector)].filter(el => !el.closest(NON_RESULT_UI + ',' + OVERLAY));
  const anchor = roots.find(el => el.textContent?.includes('【最高指令')) ||
    findLocateMarkerNode('【最高指令')?.parentElement || roots[0];
  if (!anchor) return '未找到消息区';
  let scroller = anchor;
  while (scroller && scroller !== document.body) {
    const style = getComputedStyle(scroller);
    if (scroller.clientHeight >= 140 && scroller.scrollHeight > scroller.clientHeight + 8 &&
        /auto|scroll|overlay/.test(style.overflowY) && !scroller.matches(USER_TURN + ',' + REPLY)) break;
    scroller = scroller.parentElement;
  }
  if (!scroller || scroller === document.body) scroller = document.scrollingElement;
  if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 8) return '消息区无需滚动';
  const reverse = getComputedStyle(scroller).flexDirection === 'column-reverse';
  const top = reverse ? scroller.clientHeight - scroller.scrollHeight : 0;
  const next = Math.max(top, scroller.scrollTop - Math.max(140, Math.floor(scroller.clientHeight * 0.7)));
  if (Math.abs(scroller.scrollTop - next) < 2) return '已到当前消息顶部';
  scroller.scrollTo({ top: next, behavior: 'instant' });
  return '正在加载更早的消息';
}

// Read the bounded message range, not the remainder of document.body.
// Join inline text nodes (including split tags), keeping different replies separate.
function turnText({walker,start,stop,thread,prompt,endMarker,follows}) {
  const skip = [IGNORE_MEDIA, NON_RESULT_UI, OVERLAY, QUOTE, USER_TURN,
    'footer','[hidden]','[aria-hidden="true"]','[role="menu"]','[role="listbox"]',
    '[data-testid*="history-list" i]'].join(',');
  // Muse can wrap the entire conversation in a sidebar-layout container.
  // A sidebar shared with this exact prompt is not a separate history panel.
  const sidebar = '[data-testid*="sidebar" i],[class*="sidebar" i]';
  const lines = [];
  let last = null, used = 0, guide = false;
  const suffix = start.nodeValue.split(endMarker).slice(1).pop() || '';
  const delivery = DELIVERY_RE;
  if (suffix && !prompt) lines.push(suffix);
  else if (suffix && delivery.test(suffix)) lines.push(suffix.match(delivery)[0]);
  walker.currentNode = start;
  let node;
  while (used < 12000 && (node=walker.nextNode())) {
    if (stop && !follows(node,stop)) break;
    const el=node.parentElement;
    if (!el || (thread && !thread.contains(el))) break;
    const text=node.nodeValue || '';
    if (prompt?.contains(el)) {
      if (delivery.test(text)) lines.push(text.match(delivery)[0]);
      continue;
    }
    if (!text.trim() || el.closest(skip)) continue;
    const panel=el.closest(sidebar);
    if (panel && !panel.contains(start)) continue;
    const style = getComputedStyle(el);
    if (style.visibility !== 'visible') continue;
    if (!el.getClientRects().length) {
      // Rich text wrappers using display:contents don't have a box of their own.
      if (style.display !== 'contents') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      if (!range.getClientRects().length) continue;
    }
    if (guideFor(el)) { guide = true; continue; }
    const button = el.closest('button,[role="button"]');
    const bubble = el.closest(REPLY);
    // A whole assistant bubble can be clickable. Read its text, not controls
    // embedded inside it, retry suggestions, unrelated buttons or sidebars.
    // Status cards may be clickable without a surrounding assistant bubble.
    // Retain the status, not nested action labels, navigation or suggestions.
    const serviceCard = button?.matches('[role="button"]:not(button)') &&
      !button.closest('[role="menuitem"]') && (() => {
        const label=norm(normalizeReceiptText(button.innerText));
        return /你已达到每周视频生成数量上限/.test(label.replace(/\s+/g,'')) ||
          VIDEO_RECEIPT.test(label) || isCheckFailure(label);
      })();
    const receiptWrapper = button && bubble && (button.contains(bubble) ||
      (button.matches('[role="button"]:not(button)') &&
       norm(button.innerText) === norm(bubble.innerText) && VIDEO_RECEIPT.test(norm(button.innerText))));
    if (button && !receiptWrapper && !serviceCard) {
      if (text.trim().length <= 36 && delivery.test(text)) lines.push(text.match(delivery)[0]);
      continue;
    }

    if (REPLY_FOOTER.test(text)) {
      const head=text.split(REPLY_FOOTER,1)[0];
      if (head.trim()) lines.push(head);
      break;
    }
    const block = (serviceCard && button) || el.closest('p,li,[role="alert"]') || bubble || el.closest('div') || el;
    const newReceipt = text.trimStart().startsWith('【任务结果') ||
      (VIDEO_RECEIPT.test(norm(normalizeReceiptText(text))) && !/【任务结果·[^】]*】\s*$/.test(lines.at(-1) || ''));
    if (last===block && lines.length && !newReceipt) lines[lines.length-1]+=text;
    else lines.push(text);
    last=block;
    used+=text.length;
  }
  return {after:lines.join('\n'),guide};
}

function markerStats(endMarker) {
  const turn=videoTurn(endMarker);
  return {count:turn?.count || 0, after:turn?.after || ''};
}

function bytesToBase64(bytes) {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// Resolve from the card itself as well as nested players. A thumbnail or
// expired URL must not prevent trying a later source on the same card.
function isVideoFileTile(el) {
  if (!el || !el.matches(CARD_SELECTOR+','+MEDIA_SELECTOR)) return false;
  return /\.(?:mp4|mov|webm)(?:$|[\s"'?&#，。)])/i.test([
    el.getAttribute('aria-label'),el.getAttribute('data-hatch-thread-media'),
    el.getAttribute('title'),el.innerText?.slice(0,240)
  ].join(' '));
}

function resultTile(card) {
  if (!card.matches(CARD_SELECTOR)) return card;
  const parent = card.parentElement?.closest(MEDIA_SELECTOR);
  if (!parent || parent.querySelectorAll(CARD_SELECTOR).length!==1 ||
      parent.querySelector(USER_TURN+','+MEDIA_SELECTOR) || parent.querySelectorAll('video').length>1) return card;
  return parent;
}

function cardMediaUrls(card) {
  if (!card) return [];
  const tile = resultTile(card);
  const urls = new Set();
  function add(value) {
    if (typeof value !== 'string') return;
    const raw = value.trim();
    if (!raw || raw.startsWith('#')) return;
    try {
      const url = new URL(raw, document.baseURI);
      if (!/^(https?:|blob:|muse-media:)$/.test(url.protocol)) return;
      if (/\.(?:png|jpe?g|gif|webp|avif|svg|html?)$/i.test(url.pathname)) return;
      urls.add(url.href);
    } catch {}
  }
  function mediaData(value, depth = 0) {
    if (!value || depth > 4) return;
    if (typeof value === 'string') {
      if (depth || /^(?:https?:|blob:|muse-media:|\/|\.\.?\/)/i.test(value)) add(value);
      else if (/^\s*[\[{]/.test(value)) {
        try { mediaData(JSON.parse(value), 1); } catch {}
      }
    } else if (Array.isArray(value)) {
      value.slice(0, 10).forEach((v) => mediaData(v, depth + 1));
    } else if (typeof value === 'object') {
      for (const key of ['videoUrl','video_url','downloadUrl','download_url','url_hd','hd_src','sd_src','playbackUrl','playback_url','playable_url','playableUrl','streamUrl','stream_url','file_url','original_url','playUrl','play_url','mediaUrl','media_url','originalUrl','fileUrl','src','url','video','media','sources','files']) {
        if (value[key]) mediaData(value[key], depth + 1);
      }
    }
  }
  const all = (selector) => [...(tile.matches(selector) ? [tile] : []), ...tile.querySelectorAll(selector)]
    .filter((el) => !el.closest(NON_RESULT_UI) && !el.closest(USER_TURN));
  for (const player of all('video')) {
    add(player.currentSrc);
    add(player.getAttribute('src'));
  }
  for (const source of all('source[src]:not(picture source)')) add(source.getAttribute('src'));
  for (const el of all('[data-video-url],[data-media-url],[data-src],[data-url],[data-hatch-thread-media],[data-download-url],[data-file-url],[data-play-url],[data-video-src],[data-playback-url],[data-stream-url],[data-original-url]')) {
    for (const key of ['data-video-url','data-download-url','data-media-url','data-src','data-url','data-file-url','data-play-url','data-video-src','data-playback-url','data-stream-url','data-original-url']) add(el.getAttribute(key));
    mediaData(el.getAttribute('data-hatch-thread-media'));
  }
  const anchor=tile.parentElement?.closest('a[href]');
  if (anchor && anchor.querySelectorAll(CARD_SELECTOR+','+MEDIA_SELECTOR).length===1 &&
      (anchor.hasAttribute('download') || VIDEO_SRC_NAME_RE.test(anchor.href) ||
       (isVideoFileTile(tile) && /^https:/.test(anchor.href) && anchor.href!==location.href))) add(anchor.href);
  for (const link of all('a[href]')) {
    const href = link.getAttribute('href');
    if ((isVideoFileTile(tile) && tile.querySelectorAll('a[href]').length===1 &&
        /^https:/.test(link.href) && href && !href.startsWith('#')) || link.hasAttribute('download') || /^(blob:|muse-media:)|\.(mp4|webm|mov)(?:[?#]|$)|\/(?:video|download|media)(?:\/|\?)/i.test(href)) add(href);
  }
  return [...urls];
}

function videoContainer(buffer) {
  const head = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 32));
  if (head.length < 16) return '';
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'webm';
  const text = String.fromCharCode(...head);
  if (text.slice(4, 8) !== 'ftyp' || /^(avif|avis|heic|heix|mif1|msf1|M4A )/.test(text.slice(8))) return '';
  return text.slice(8, 12) === 'qt  ' ? 'mov' : 'mp4';
}

// Probes never write output. Two bounded probes allow a new URL to overtake a
// stalled preview. Only the main loop can commit a still-eligible result.
function mediaRetryMs(n) {
  return Math.min(10000, 1500 * (2 ** Math.min(3, Math.max(0,n-1))));
}

async function probeMedia(task, inbox) {
  const {src,controller} = task;
  let timer;
  const arm = ms => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), ms);
  };
  try {
    arm(12000);
    const response = await fetch(src, {signal: controller.signal, cache: 'no-store'});
    const type = response.headers.get('content-type') || '';
    const range = response.headers.get('content-range') || '';
    if (!response.ok || response.status === 202) {
      controller.abort();
      return {retry: `视频地址暂不可用（HTTP ${response.status}）`};
    }
    if (/^(?:text\/|image\/|audio\/|application\/json)/i.test(type)) {
      controller.abort();
      return {retry:'地址尚未返回视频'};
    }
    const partial = response.status === 206;
    const match = range.match(/^bytes 0-(\d+)\/(\d+)$/i);
    if (partial && (!match || Number(match[1])+1 !== Number(match[2]))) {
      controller.abort();
      return {retry:'只收到部分视频'};
    }
    task.total = response.headers.get('content-encoding') ? 0 : Number(response.headers.get('content-length')) || 0;
    task.phase = 'receiving_media';
    task.lastByte = Date.now();
    inbox.wake?.();
    // Timeout measures inactivity, not the total time to transfer a long video.
    arm(20000);
    const chunks = [];
    if (!response.body) return {retry:'视频文件尚未就绪'};
    const reader = response.body.getReader();
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      if (controller.signal.aborted) return {retry:'视频传输中断'};
      chunks.push(value);
      task.bytes += value.byteLength;
      task.lastByte = Date.now();
      arm(20000);
    }
    clearTimeout(timer);
    if (!task.bytes || (partial && task.bytes !== Number(match[2])) || (task.total && task.total !== task.bytes))
      return {retry:'视频数据不完整'};
    if (controller.signal.aborted) return {retry:'视频传输中断'};
    task.phase = 'checking_media';
    inbox.wake?.();
    const buffer = await new Blob(chunks).arrayBuffer();
    chunks.length = 0;
    const ext = videoContainer(buffer);
    if (!ext) return {retry:'文件暂不可播放'};
    const meta = await inspectVideo(buffer, ext);
    if (!meta || !meta.width || !meta.height || !meta.duration) return {retry:'视频轨道尚未就绪'};
    const rejected = rejectVideo(meta, inbox.params);
    if (rejected) return {rejected};
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    const sha256 = [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
    if (inbox.params.excludedHashes?.includes(sha256)) return {rejected:'头像动画或输入素材'};
    if (inbox.params.otherOutputs?.includes(sha256)) return {rejected:'其他任务的成片'};
    return {sha256,buffer,ext,...meta};
  } catch {
    return {retry: controller.signal.aborted ? '视频地址响应超时' : '暂时无法读取视频地址'};
  } finally {
    clearTimeout(timer);
  }
}

async function commitMedia(result, card, index, token, inbox) {
  const {jobId}=inbox;
  const {width,height,duration,buffer,sha256,ext}=result;
  const sourceName=pickOutputName(card).replace(/\.(?:mp4|mov|webm)$/i, '.'+ext);

  send('guest:video-progress', {jobId, stage:'downloading', text:`已校验第 ${index} 个视频，正在保存`, detail:'归属依据：'+inbox.proof});

  send('guest:video-output-begin', {
    jobId,
    index,
    fileName: sourceName,
    sha256,
    sourceName,
    width,
    height,
    duration,
    size: buffer.byteLength,
  });
  const chunkSize = 512 * 1024;
  let seq = 0;
  for (let offset = 0; offset < buffer.byteLength; offset += chunkSize) {
    if (token !== state.token) throw new VideoFailure('任务已停止', 'canceled');
    const slice = new Uint8Array(buffer, offset, Math.min(chunkSize, buffer.byteLength - offset));
    send('guest:video-output-chunk', { jobId, index, seq: seq++, data: bytesToBase64(slice) });
    await sleep(0);
  }
  send('guest:video-output-end', { jobId, index });
  return { index, sourceName, sha256, width, height, duration, size: buffer.byteLength };
}


async function closeVideoViewer(player, token) {
  if (!player?.isConnected || token !== state.token) return;
  const dialog = player.closest(OVERLAY) || player;
  const close = dialog && [...dialog.querySelectorAll('button')].find((el) =>
    /^(?:关闭|关闭预览|Close|Close preview)$/i.test(el.getAttribute('aria-label') || '') && isVisible(el));
  if (close) clickEl(close);
  else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
  await sleep(250);
}

async function waitForComposer(token, timeout = 45000) {
  return waitUntil(() => composerRoot() && composerTextarea(), timeout, token, 250);
}

async function clearComposerAttachments(token) {
  for (let i = 0; i < 80; i++) {
    if (token !== state.token) return;
    const buttons = attachmentButtons();
    if (!buttons.length) return;
    clickEl(buttons[0]);
    await sleep(220);
  }
}

async function requestWorkerUpload(jobId, assetCount, token) {
  const root = composerRoot();
  const input = root ? root.querySelector('input[type="file"]') : null;
  const allInputs = [...document.querySelectorAll('input[type="file"]')];
  const inputIndex = input ? allInputs.indexOf(input) : 0;
  send('guest:video-upload-needed', { jobId, inputIndex: Math.max(0, inputIndex), assetCount });
  const result = await new Promise((resolve) => {
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      if (video.uploadWaiter === finish) video.uploadWaiter = null;
      resolve(outcome);
    };
    video.uploadWaiter = finish;
    setTimeout(() => finish({ ok: false, error: '上传素材超时' }), 120000);
  });
  if (token !== state.token) throw new VideoFailure('任务已停止', 'canceled');
  if (!result || !result.ok) throw new VideoFailure((result && result.error) || '上传素材失败', 'upload');
  let ready = await waitUntil(() => attachmentCount() >= assetCount, 6000, token, 300);
  // If the file input already holds the files but Muse's upload component was
  // not hydrated yet, the original change event is lost. Re-dispatch while the
  // input still has pending files so the handler can pick them up once ready.
  let nudges = 0;
  while (!ready && nudges < 10 && token === state.token) {
    const root = composerRoot();
    const allInputs = [...document.querySelectorAll('input[type="file"]')];
    const uploadInput = (root && root.querySelector('input[type="file"]')) || allInputs[Math.min(inputIndex, allInputs.length - 1)] || null;
    if (!uploadInput || !uploadInput.files || !uploadInput.files.length) break;
    try {
      uploadInput.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      uploadInput.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    } catch {}
    nudges++;
    ready = await waitUntil(() => attachmentCount() >= assetCount, 2200, token, 300);
  }
  if (!ready) {
    ready = await waitUntil(() => attachmentCount() >= assetCount, 120000, token, 300);
  }
  if (token !== state.token) throw new VideoFailure('任务已停止', 'canceled');
  if (!ready) throw new VideoFailure(`参考素材上传超时（已识别 ${attachmentCount()}/${assetCount} 个）`, 'upload');
  // Give the page a moment to finish preparing previews before sending.
  await sleep(1200);
}

// Wait for an actionable, stable composer. Draft recovery is allowed only
// before the single click, never while confirming delivery or retrieving.
async function prepareSend(endMarker, prompt, token, baselineCount) {
  const text=prompt.replace(/\r\n?/g,'\n');
  const started=Date.now();
  let writes=0, lastWrite=0, stable=null, nextNotice=0;
  const ready=await waitUntil(()=>{
    const input=composerTextarea();
    const now=Date.now();
    const button=composerSendButton();
    const editable=input && !input.readOnly && isEnabled(input) && isVisible(input);
    if (video.manualSend || video.manualEdit)
      return {error:'检测到手动编辑，已停止自动提交'};
    if (editable && input.value!==text) {
      stable=null;
      if (input.value) return {error:'输入框内容已改变，已停止自动提交'};
      if (writes<3 && (!writes || now-lastWrite>=1600)) {
        if (writes && markerStats(endMarker).count>baselineCount) return {sent:true};
        writes++; lastWrite=now;
        setInputValue(input,text);
      }
    } else if (editable && button && !agentStopButton()) {
      if (stable?.button===button && stable.input===input && now-stable.since>=300)
        return {button,input};
      if (stable?.button!==button || stable.input!==input) stable={button,input,since:now};
    } else stable=null;
    if (now-started>=4000 && now>=nextNotice) {
      const why=!editable?'输入框正在加载':input.value!==text?'正在恢复输入内容':'等待发送按钮可用';
      send('guest:video-progress',{jobId:video.jobId,stage:'composer_ready',
        text:why+'，尚未发送',detail:`已等 ${Math.floor((now-started)/1000)} 秒，已恢复 ${Math.max(0,writes-1)} 次`});
      nextNotice=now+10000;
    }
    return null;
  },60000,token,200);
  if(token!==state.token) throw new VideoFailure('任务已停止','canceled');
  if (ready?.sent || markerStats(endMarker).count>baselineCount) return false;
  if (ready?.error) throw new VideoFailure(ready.error,'ui');
  if (!ready) {
    const input=composerTextarea();
    const why=!input?'未找到输入框':input.value!==text?'提示词未能稳定写入':'发送按钮持续不可用';
    throw new VideoFailure('Muse '+why+'，任务未提交','ui');
  }
  if (ready.input!==composerTextarea() || ready.input.value!==text ||
      ready.button!==composerSendButton() || video.manualSend || video.manualEdit)
    throw new VideoFailure('提交前输入框发生变化，已停止自动提交','ui');
  return ready.button;
}

function checkRetrySource() {
  if (!video.retryOf) return;
  if (!video.autoMode || video.retryCanceled || video.manualSend || video.manualEdit || video.chatNoted)
    throw new VideoFailure('已关闭自动模式或已手动接管', 'ui');
  const {endMarker,message} = video.retryOf;
  const turn = videoTurn(endMarker);
  const reply = readVideoFeedback(turn?.after, endMarker);
  if (turn?.count !== 1 || turn.hasNextTurn || turn.cards.length || agentStopButton() ||
      !reply.retryable || reply.message !== message)
    throw new VideoFailure('原任务状态已变化', 'ui', {retryChanged:true});
}

async function sendVideoPromptOnce(endMarker, prompt, token) {
  checkRetrySource();
  const baselineCount = markerStats(endMarker).count;
  if (video.retryOf && baselineCount) throw new VideoFailure('已存在相同任务标记', 'ui');
  const button=await prepareSend(endMarker, prompt, token, baselineCount);
  if (button) {
    if(token!==state.token) throw new VideoFailure('任务已停止','canceled');
    if(button!==composerSendButton() || video.manualSend || video.manualEdit) throw new VideoFailure('发送状态已变化，任务未提交','ui');
    checkRetrySource();
    video.sendAttempted = true;
    clickEl(button);
  } else {
    video.sendAttempted = true;
  }
  const outcome = await waitUntil(() => {
    if (token !== state.token) return { canceled: true };
    const stats = markerStats(endMarker);
    if (stats.count > baselineCount) {
      const head = stats.after.slice(0, 220);
      if (SEND_FAILED_RE.test(head) && !UNCONFIRMED_RE.test(head)) return { delivered: false, stats };
      return { delivered: true, pending: SEND_PENDING_RE.test(head), stats };
    }
    return null;
  }, 30000, token, 250);
  if (token !== state.token) throw new VideoFailure('任务已停止', 'canceled');
  if (!outcome) return { delivered: false, markerSeen: false };
  return { delivered: !!outcome.delivered, markerSeen: true, pending: !!outcome.pending };
}


async function submitVideoPrompt(endMarker, prompt, token) {
  // Once Send has been clicked a missing acknowledgement cannot establish
  // non-delivery. Do not send another copy or risk another generation.
  const outcome = await sendVideoPromptOnce(endMarker, prompt, token);
  if (!outcome.markerSeen) throw new VideoFailure('页面未显示任务标记，送达状态待确认', 'unconfirmed');
  if (!outcome.delivered) throw new VideoFailure('Muse 明确提示消息未送达', 'delivery');
  send('guest:video-progress', {
    jobId: video.jobId,
    stage: outcome.pending ? 'confirming' : 'sent',
    text: outcome.pending ? '提示词已提交，正在等待回执' : '已看到任务消息，等待视频',
  });
  return outcome;
}

function pickOutputName(card) {
  const label = card.getAttribute('aria-label') || '';
  const match = label.match(VIDEO_SRC_NAME_RE);
  const raw = match ? match[1] : `video-${Date.now()}.mp4`;
  const base = raw.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 140) || 'video.mp4';
  const extMatch = base.match(/\.(mp4|webm|mov)$/i);
  return extMatch ? base : `${base}.mp4`;
}

function waitForMediaChange(ms = 1200, inbox = null) {
  // Wake as soon as a conversation or media source changes. The timer covers
  // currentSrc changes that do not produce DOM mutations.
  return new Promise((resolve) => {
    let timer;
    const finish = () => {
      clearTimeout(timer);
      observer.disconnect();
      if (inbox?.wake === finish) inbox.wake = null;
      document.removeEventListener('loadedmetadata', finish, true);
      resolve();
    };
    const observer = new MutationObserver((changes) => {
      if (changes.some((m) => m.type === 'attributes' ||
          [...m.addedNodes].some((n) => n.nodeType === 1 && (n.matches('video,source,[data-hatch-video-wrapper],[data-hatch-thread-media],[data-video-url]') ||
          n.querySelector('video,source,[data-hatch-video-wrapper],[data-hatch-thread-media],[data-video-url]'))))) finish();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['src','href','data-hatch-thread-media','data-video-url','data-src','data-media-url','data-download-url','data-video-src','data-file-url','data-play-url','data-playback-url','data-stream-url'] });
    document.addEventListener('loadedmetadata', finish, true);
    timer = setTimeout(finish, ms);
    if (inbox) {
      inbox.wake = finish;
      if ([...inbox.probes.values()].some(p=>p.done)) finish();
    }
  });
}

function inspectVideo(buffer, ext) {
  // Probe the bytes that will be written, never the resolution of a page
  // thumbnail or a separate avatar player.
  return new Promise((resolve) => {
    const el = document.createElement('video');
    const url = URL.createObjectURL(new Blob([buffer], {type: ext === 'webm' ? 'video/webm' : 'video/mp4'}));
    const finish = (result) => {
      clearTimeout(timer);
      el.onloadedmetadata = el.onerror = null;
      el.removeAttribute('src');
      el.load();
      URL.revokeObjectURL(url);
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), 7500);
    el.onloadedmetadata = () => finish({width:el.videoWidth, height:el.videoHeight, duration:el.duration});
    el.onerror = () => finish(null);
    el.preload = 'metadata';
    el.muted = true;
    el.src = url;
  });
}

// Provenance, valid media, shape and digest are hard gates. Duration is a
// quality check on the saved bytes, not evidence that the card is unrelated.
function rejectVideo(meta, params) {
  if (!meta || !meta.width || !meta.height || !Number.isFinite(meta.duration) || meta.duration <= 0) return '媒体无有效视频轨道';
  const {width, height, duration} = meta;
  if (params.ratio !== '1:1' && width === 480 && height === 480 && Math.abs(duration - 119 / 24) < 0.015) return 'Muse 头像动画';
  const [x,y] = String(params.ratio || '').split(':').map(Number);
  if (!x || !y || Math.abs((width / height) / (x / y) - 1) > 0.075) return '画幅不符';
  return '';
}

function makeInbox(payload) {
  const saved = payload.saved || [];
  return {
    jobId: payload.jobId, endMarker: payload.endMarker, params: payload.params || {},
    expected: Math.max(1, Math.min(4, Math.floor(Number(payload.count) || 1))),
    indices: new Set(saved.map((o) => o.index)),
    oldIndices: new Set(saved.filter((o) => !o.sha256).map((o) => o.index)),
    hashes: new Set(saved.map((o) => o.sha256).filter(Boolean)),
    isolated: !!payload.isolated, used: new WeakSet(), attempts: new Map(), previewed: new WeakMap(),
    probes: new Map(), preview: null, wake: null, retry: '', retries: 0,
    outputs: [], lastReason: '', modelLimited: false,
  };
}

function previewTrigger(card,attempt=0) {
  const tile = resultTile(card);
  const unsafe = /下载|删除|重试|重新生成|重做|移除|取消|复制|分享|举报|编辑|更多|download|delete|retry|remove|(?:re)?generate(?![a-z])|cancel|share|report|copy|edit|menu|more/i;
  const named = /播放|预览|查看视频|打开视频|(?:^|[\W_])(play|preview|view video|open video)(?:[\W_]|$)/i;
  const controls = 'button,[role="button"],[data-testid],[data-pel-click]';
  const fileCard = isVideoFileTile(tile);
  const actionLabel = el => {
    const value=label(el);
    // A title such as "generated-video.mp4" describes the file, not an
    // action. Do not mistake the filename for a regenerate/delete control.
    if (!fileCard) return value;
    return value.replace(/[^\s"'<>]*\.(?:mp4|webm|mov)(?=$|[\s0-9?#，。'"<>])/gi,' ');
  };
  const items = [];
  const label = el=>['aria-label','title','data-testid','data-pel-click'].map(k=>el.getAttribute(k)).concat(el.textContent?.slice(0,90)).join(' ');
  function offer(el) {
    if (!el || !tile.contains(el) || !isVisible(el) || !isEnabled(el) || items.includes(el) ||
        el.closest('a,[download],[aria-busy="true"],[aria-haspopup="menu"],input,'+NON_RESULT_UI+','+USER_TURN) ||
        el.closest('form') && !el.closest('button[type=button],[role=button]:not(button)')) return;
    const button=el.closest('button,[role="button"]');
    if (button && (unsafe.test(actionLabel(button)) || !isEnabled(button) ||
        (!named.test(label(button)) && !button.matches(CARD_SELECTOR+','+MEDIA_SELECTOR) &&
          !button.querySelector('img,video,canvas,picture,'+CARD_SELECTOR+','+MEDIA_SELECTOR) &&
          !(fileCard && /\.(mp4|webm|mov)/i.test(label(button)))))) return;
    if (!unsafe.test(actionLabel(el))) items.push(el);
  }
  if (tile.matches(controls) && named.test(label(tile))) offer(tile);
  for (const el of tile.querySelectorAll(controls)) if (named.test(label(el))) offer(el);
  if (card.matches(CARD_SELECTOR+','+MEDIA_SELECTOR) &&
      !/正在生成|生成中|排队中|generating|processing/i.test(card.innerText || '')) {
    if (fileCard) {
      for (const row of tile.querySelectorAll('div,span')) {
        if (/\.(mp4|webm|mov)\b/i.test(row.innerText||'') && !row.querySelector('button,[role=button]')) offer(row);
      }
    }
    const box=card.getBoundingClientRect();
    const hit=document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);
    if (hit && hit!==card && card.contains(hit) && hit instanceof HTMLElement &&
        !hit.closest('button,[role=button]') && !hit.matches('video')) offer(hit);
    for (const child of tile.querySelectorAll('img,canvas,picture,video[poster]')) {
      const b=child.getBoundingClientRect();
      if (b.width>=48 && b.height>=32 && !child.matches('video[loop]')) offer(child);
    }
    offer(card);
    if (tile!==card) offer(tile);
  }
  return items[attempt%items.length] || null;
}

// Only viewer surfaces, never a page-wide fallback for arbitrary <video>s.
// The caller also snapshots existing surfaces immediately before the click.
function overlayPlayers() {
  const roots = new Set();
  for (const el of document.querySelectorAll('video,a[download][href],[data-download-url],[data-video-url]')) {
    if (el.closest(NON_RESULT_UI+','+USER_TURN+','+IGNORE_MEDIA) || guideFor(el)) continue;
    let root = el.closest(OVERLAY);
    if (!root && el.matches('video') && !el.closest(REPLY+','+CARD_SELECTOR+','+MEDIA_SELECTOR)) {
      for (let p=el; p && p!==document.body; p=p.parentElement) {
        if (getComputedStyle(p).position!=='fixed') continue;
        const b=p.getBoundingClientRect();
        if (b.width>=innerWidth*.55 && b.height>=innerHeight*.50 && !p.querySelector(USER_TURN+','+REPLY)) root=p;
        break;
      }
    }
    if (!root || root.querySelectorAll('video').length>1 || root.querySelector(USER_TURN)) continue;
    if (isVisible(root) || isVisible(el)) roots.add(root);
  }
  return [...roots];
}

// A trusted save click in a single preview also arms a separate manual
// fallback. Leave the site's own action intact; never download from a timer.
document.addEventListener('click',event=>{
  if (!event.isTrusted || event.button!==0 || location.origin!=='https://muse.ai') return;
  const el=event.target.closest?.('button,a,[role="button"],[role="menuitem"]');
  if (!el || !isVisible(el)) return;
  const save=/^(?:保存|下载|另存为|保存视频|下载视频|保存到设备|save|download|save video|download video|save as|ダウンロード|保存する)(?:…|\.{3})?$/i;
  if (![el.getAttribute('aria-label'),el.title,el.innerText].some(v=>save.test(norm(v)))) return;
  const parent=el.closest(OVERLAY+','+CARD_SELECTOR+','+MEDIA_SELECTOR);
  const roots=parent?[parent]:overlayPlayers();
  if (roots.length!==1) return;
  const videos=[...roots[0].querySelectorAll('video')].filter(isVisible);
  if (videos.length>1) return;
  const source=videos[0]?.currentSrc || videos[0]?.src || cardMediaUrls(roots[0])[0];
  if (source) ipcRenderer.send('download:intent',source);
},true);

function newViewer(before) {
  const opened=overlayPlayers().filter(root=>!before.has(root));
  return opened.length===1 ? opened[0] : null;
}

// Only associate a newly opened player with the card we actually clicked.
// While a lazy preview loads, keep processing mutations on the other cards.
function activePreview(inbox, pending, token) {
  const preview = inbox.preview;
  if (!preview) return null;
  // A trusted click can open an unrelated preview while a lazy player is loading.
  // Never adopt or close a viewer after the user has taken control.
  if (preview.actionSeq!==video.actionSeq) {
    inbox.preview=null;
    return null;
  }
  if (!preview.viewer) {
    preview.viewer = newViewer(preview.before);
  }
  if (!pending.includes(preview.card) || Date.now() >= preview.until ||
      (preview.viewer && !preview.viewer.isConnected)) {
    if (preview.viewer && pending.includes(preview.card) &&
        [...inbox.probes.values()].some(task => task.viewer === preview.viewer)) return preview;
    inbox.preview = null;
    if (preview.viewer) closeVideoViewer(preview.viewer, token).catch(()=>{});
    return null;
  }
  return preview;
}

function beginProbe(card, src, viewer, inbox) {
  const task = {card,src,viewer,controller:new AbortController(),bytes:0,total:0,
    started:Date.now(),phase:'requesting_media',done:false};
  inbox.probes.set(src, task);
  probeMedia(task, inbox).then(result => {
    if (inbox.probes.get(src) !== task) return;
    task.result = result;
    task.done = true;
    inbox.wake?.();
  });
}

function stopProbes(inbox, token) {
  for (const task of inbox.probes.values()) task.controller.abort();
  inbox.probes.clear();
  if (inbox.preview?.viewer && inbox.preview.actionSeq===video.actionSeq) closeVideoViewer(inbox.preview.viewer,token).catch(()=>{});
  inbox.preview=null;
  inbox.wake?.();
}

// A failed or expired source never occupies an output slot. Validated files
// are committed serially, with task provenance and digest rechecked at commit.
async function collectReadyCards(cards, inbox, token) {
  const pending = cards.filter((card,i)=>!inbox.oldIndices.has(i+1) && !inbox.used.has(card));
  const preview = activePreview(inbox,pending,token);
  const candidates = [];
  let toPreview = null;
  const now=Date.now();
  for (const card of pending) {
    const last=inbox.previewed.get(card);
    if (!last || now-last.scroll >= 10000) {
      if (!manualInProgress()) {
        try { card.scrollIntoView({block:'nearest',inline:'nearest'}); } catch {}
      }
      inbox.previewed.set(card,{...last,scroll:now,click:last?.click || 0});
    }
    const direct=cardMediaUrls(card);
    const viewer=preview?.card===card ? preview.viewer : null;
    for (const src of direct) candidates.push({card,src,viewer:null});
    if (viewer) for (const src of cardMediaUrls(viewer)) candidates.push({card,src,viewer});
    const needsPreview = !direct.length || direct.every(url=>{
      const t=inbox.probes.get(url);
      return (t && !t.bytes && now-t.started>=2500) || inbox.attempts.has(url);
    });
    if (!toPreview && !preview && needsPreview && (!last?.click || (video.autoMode && now-last.click>=7000))) {
      const control=previewTrigger(card,last?.attempt || 0);
      if (control) toPreview={control,card};
    }
  }
  for (const [src,task] of inbox.probes) {
    if (!inbox.isolated && !task.viewer && !task.card.isConnected) {
      const same=candidates.filter(c=>c.src===src && !c.viewer);
      if (same.length===1) task.card=same[0].card;
    }
    const exists=candidates.some(c=>c.src===src && c.card===task.card && c.viewer===task.viewer);
    if (!exists || inbox.used.has(task.card)) {
      task.controller.abort();
      inbox.probes.delete(src);
      continue;
    }
    if (!task.done) continue;
    inbox.probes.delete(src);
    const result=task.result;
    if (result.retry) {
      const n=(inbox.attempts.get(src)?.n||0)+1;
      inbox.attempts.set(src,{n,next:now+mediaRetryMs(n)});
      inbox.retry=result.retry;
      inbox.retries++;
      continue;
    }
    if (result.rejected || inbox.hashes.has(result.sha256)) {
      inbox.attempts.set(src,{next:Infinity});
      inbox.lastReason=result.rejected || '重复视频';
      continue;
    }
    if (token!==state.token) throw new VideoFailure('任务已停止','canceled');
    const verified=videoTurn(inbox.endMarker,inbox);
    if (!task.card.isConnected || !verified?.proof.has(task.card) ||
        (task.viewer && (preview?.viewer!==task.viewer || preview.actionSeq!==video.actionSeq)) ||
        !cardMediaUrls(task.viewer||task.card).includes(src)) continue;
    let index=1;
    while(inbox.indices.has(index)) index++;
    if (index>inbox.expected) return;
    inbox.proof=verified.proof.get(task.card);
    const saved=await commitMedia(result,task.card,index,token,inbox);
    inbox.attempts.set(src,{next:Infinity});
    inbox.hashes.add(saved.sha256);
    inbox.used.add(task.card);
    inbox.indices.add(index);
    inbox.outputs.push(saved);
    inbox.lastReason=''; inbox.retry=''; inbox.retries=0;
    if (inbox.indices.size>=inbox.expected) return;
  }
  if (token!==state.token) throw new VideoFailure('任务已停止','canceled');
  if (toPreview && !inbox.used.has(toPreview.card) && toPreview.card.isConnected &&
      !manualInProgress() && !overlayPlayers().some(isVisible) && videoTurn(inbox.endMarker,inbox)?.cards.includes(toPreview.card)) {
    const {card,control}=toPreview;
    const before=new Set(overlayPlayers());
    inbox.preview={before,card,viewer:null,actionSeq:video.actionSeq,until:Date.now()+5200};
    const progress=inbox.previewed.get(card);
    progress.click=Date.now();
    progress.attempt=(progress.attempt||0)+1;
    inbox.clicks=(inbox.clicks||0)+1;
    clickEl(control);
    inbox.preview.viewer=newViewer(before);
  }
  if (inbox.preview?.viewer && !preview) {
    const {viewer,card}=inbox.preview;
    for (const src of cardMediaUrls(viewer)) candidates.push({card,src,viewer});
  }
  if (pending.length) {
    const card=pending[0], tile=resultTile(card);
    const flags = [
      [isVideoFileTile(tile),'文件'],[card.matches(CARD_SELECTOR),'包装'],[tile.matches(MEDIA_SELECTOR),'媒体'],
      [tile.closest('a'),'链接'],[tile.closest('button,[role=button]'),'按钮'],[tile.closest('form'),'表单'],
      [isVisible(tile),'可见'],[tile.closest('[aria-busy=true]'),'占位'],[toPreview,'可预览'],
      [tile.closest('[aria-haspopup=menu]'),'菜单'],[tile.closest('[download]'),'下载'],
      [tile.querySelector('video'),'内嵌'],[inbox.preview?.viewer,'预览层']
    ].filter(([yes])=>yes).map(([,name])=>name);
    const kinds = Array.from(document.querySelectorAll('video')).slice(-5).map(v=>
      [v.closest(OVERLAY)?'弹窗':v.closest(REPLY)?'会话':v.closest(NON_RESULT_UI)?'非结果':'独立',
        isVisible(v)?'可见':'隐藏',v.currentSrc||v.src?'有源':'无源'].join(''));
    const attrs=tile.getAttributeNames().filter(n=>/^(?:data-(?:hatch|video|test|media)|aria-|role)/.test(n)).slice(0,5);
    inbox.mediaInfo='来源 '+candidates.length+'，预览 '+(inbox.clicks||0)+' 次，'+flags.join('/')+
      '；播放器 '+(kinds.join('/')||'无')+'；'+attrs.join(',');
  }
  // New sources beat retries. A changing URL invalidates its predecessor
  // immediately and the newly available file does not wait for the old timeout.
  candidates.sort((a,b)=>Number(inbox.attempts.has(a.src))-Number(inbox.attempts.has(b.src)));
  for(const {card,src,viewer} of candidates){
    if (inbox.probes.size>=2) break;
    if (inbox.used.has(card) || inbox.probes.has(src) || !card.isConnected ||
        (!video.autoMode && inbox.attempts.has(src)) || (inbox.attempts.get(src)?.next || 0)>Date.now()) continue;
    beginProbe(card,src,viewer,inbox);
  }
}

function describeMedia(inbox, age, cards, autoMode = false) {
  const active=[...inbox.probes.values()];
  const checking=active.find(t=>t.phase==='checking_media');
  const reading=active.filter(t=>t.bytes>0).sort((a,b)=>b.bytes-a.bytes)[0];
  if (checking) return ['checking_media','正在校验视频的画幅、时长和文件指纹'];
  if (reading) {
    const mb=n=>n<1024 ? n+' B' : n<1048576 ? (n/1024).toFixed(1)+' KB' : (n/1048576).toFixed(1)+' MB';
    const percent=reading.total ? Math.min(99,Math.floor(100*reading.bytes/reading.total)) : null;
    return ['receiving_media',percent===null ? `已接收 ${mb(reading.bytes)}，正在下载视频` :
      `正在下载视频 ${percent}%（${mb(reading.bytes)} / ${mb(reading.total)}）`];
  }
  if (active.length) return ['requesting_media','已找到视频地址，等待文件响应'];
  const wait=`已等 ${Math.floor(age/1000)} 秒`;
  if (!cards.length) return ['waiting_media',`视频卡片正在刷新，继续查收（${wait}）`];
  if (inbox.retry) return ['waiting_media',`${inbox.retry}，${autoMode ? '正在自动重试' : '等待新地址'}（${wait}）`];
  if (inbox.lastReason) return ['waiting_media',`已跳过${inbox.lastReason}，等待本任务成片（${wait}）`];
  if (age>=20000) return ['waiting_media','仍在查收，可在原视频预览中右键另存（'+wait+'）'];
  return ['waiting_media',`卡片已出现，等待可用的视频地址（${wait}）`];
}

async function waitForNewVideoCards(args) {
  try { return await monitorVideoTurn(args); }
  finally { if (args.inbox.probes) stopProbes(args.inbox,args.token); }
}

async function monitorVideoTurn({ baseline, inbox, pending = false, token, recheckUntil = 0, retrieveOnly = false }) {
  const {jobId, endMarker, expected} = inbox;
  const started = Date.now();
  const manual = retrieveOnly && !recheckUntil;
  const limit = VIDEO_WAIT_LIMIT_MS + (expected > 1 ? 300000 : 0);
  const deadline = recheckUntil || started + (manual ? 25000 : limit);
  let uncertain = !!(pending || retrieveOnly);
  let located = false;
  let locatedAt = 0;
  let acknowledged = false;
  let lastText = '';
  let lastStage = '';
  let lastNotice = 0;
  let idleSince = 0;
  let errorSince = 0;
  let errorSignal = '';
  let retrySince = 0;
  let firstCardAt = 0;
  let reportedDone = false;
  let nextSearch = started + 2300;
  let previousPages = 0;
  let historyStatus = '';
  while (true) {
    if (token !== state.token) throw new VideoFailure('任务已停止', 'canceled');
    const turn = videoTurn(endMarker,inbox);
    if (!inbox.isolated && (turn?.hasNextTurn || video.manualSend)) {
      // Persist the fence in the trace: removing a virtualized message or
      // clicking 'retrieve' must never make an unrelated file eligible again.
      inbox.isolated=true;
      send('guest:video-progress',{jobId, stage:'turn_guard',text:'检测到后续对话，已隔离其他任务'});
    }
    if (!turn && !located && retrieveOnly && Date.now() >= nextSearch && previousPages < 24) {
      const result = previousMessagePage();
      previousPages++;
      nextSearch = Date.now() + 1050;
      if (historyStatus !== result) {
        historyStatus = result;
        send('guest:video-progress', { jobId, stage: 'history', text: `查找原任务：${result}` });
      }
    }
    if (turn && !located) {
      located = true;
      locatedAt = Date.now();
      if (retrieveOnly) {
        turn.start.parentElement.scrollIntoView({block:'center'});
        send('guest:video-progress', {jobId,stage:'located',text:'已定位原任务，正在查收其回复',
          detail: `当前结果卡片 ${turn.cards.length} 个${turn.hasNextTurn ? '，已隔离后续消息' : ''}，回复 ${turn.after?.length || 0} 字`});
      }
    }
    const cards = (turn?.cards || []).filter((card) => !baseline.nodes.has(card));
    const feedback = readVideoFeedback(turn?.after, endMarker);
    const {after,quota,failure} = feedback;
    const sending = SEND_PENDING_RE.test(after);
    const unconfirmedLabel = UNCONFIRMED_RE.test(after);
    const onlyGuide = turn?.guide && !feedback.started && !feedback.finished && !after.trim() && !cards.length;
    const busy = !inbox.isolated && !!agentStopButton();
    if (feedback.limited) inbox.modelLimited = true;
    if (sending || onlyGuide) uncertain = true;
    if (feedback.started && !quota && !failure) acknowledged = true;
    if (feedback.finished) reportedDone = true;
    if (cards.length || inbox.probes?.size || inbox.preview) {
      if (cards.length && !firstCardAt) firstCardAt = Date.now();
      await collectReadyCards(cards, inbox, token);
      if (inbox.indices.size >= expected) break;
    }
    const now = Date.now();
    const kind = quota ? 'quota' : feedback.resultUnknown ? 'unconfirmed' : failure ? 'generation' : '';
    // A stable, explicit refusal overrides an earlier 'generating' acknowledgement
    // and even a stale stop button. Always let validated media win first.
    const terminal = quota || (kind === 'generation' && feedback.explicitFailure);
    const probing=!!inbox.probes?.size;
    const moving=probing && [...inbox.probes.values()].some(t=>t.phase==='checking_media' || (t.bytes && now-t.lastByte<20000));
    // A stable ambiguous reply offers retrieval only. Leave a grace period
    // for late cards even if an earlier acknowledgment or stop button remains.
    const checkingReceipt = !!kind && (!busy || terminal || feedback.resultUnknown);
    if (checkingReceipt) {
      const signal = terminal || feedback.resultUnknown ? feedback.message : kind;
      if (signal !== errorSignal) { errorSince = now; retrySince = 0; }
      errorSignal = signal;
      const canRetry = video.autoMode === true && !video.retryOf && !retrieveOnly && !uncertain &&
        feedback.retryable && !busy && !sending && !unconfirmedLabel && !inbox.modelLimited &&
        !firstCardAt && !reportedDone && !probing && !inbox.preview && !inbox.indices.size &&
        !inbox.isolated && turn?.count === 1 && !turn.cards.length && !video.manualSend &&
        !video.manualEdit && !video.chatNoted && !manualInProgress() && !composerTextarea()?.value?.trim() &&
        !attachmentCount();
      retrySince = canRetry ? retrySince || now : 0;
      const grace = feedback.resultUnknown ? 8000 : terminal ? (busy ? 3500 : 1500) : 30000;
      const checkingVideo = (terminal || feedback.resultUnknown) &&
        (moving || (probing && now-errorSince < (feedback.resultUnknown ? 30000 : 8000)));
      if (now - errorSince >= grace && !checkingVideo && (!canRetry || now - retrySince >= 5000)) {
        if (inbox.indices.size) break;
        throw new VideoFailure(feedback.message, kind, {quota,terminal,retryable:canRetry,modelLimited:inbox.modelLimited});
      }
    } else {
      errorSignal = '';
      errorSince = 0;
      retrySince = 0;
    }
    if (!located && retrieveOnly && now - started >= 30000) {
      throw new VideoFailure('当前对话未找到原任务标记，请通过溯源定位', 'unconfirmed');
    }
    const stagnant = (sending || (uncertain && !after.trim())) && !busy && !acknowledged &&
      !firstCardAt && !cards.length && !kind && !reportedDone;
    if (turn && !busy && !acknowledged && !reportedDone && !firstCardAt && !kind &&
        SEND_FAILED_RE.test(after) && !unconfirmedLabel && !retrieveOnly) {
      throw new VideoFailure('Muse 明确提示消息未送达', 'delivery');
    }
    idleSince = stagnant ? (idleSince || now) : 0;
    const idle = idleSince ? now - idleSince : 0;
    if (recheckUntil && unconfirmedLabel && idle >= SEND_RECHECK_MS && !inbox.indices.size) {
      throw new VideoFailure('原对话仍显示未确认送达，可稍后查收原任务', 'unconfirmed');
    }
    const allowReload = video.autoMode === true && !retrieveOnly && !inbox.isolated &&
      !video.manualEdit && !video.chatNoted && !manualInProgress();
    if (allowReload && !inbox.indices.size && idle >= (unconfirmedLabel || onlyGuide ? 20000 : SEND_RECHECK_MS)) {
      throw new VideoFailure('正在重新读取原对话', 'recheck', {deadline});
    }
    // One read-only refresh when a stale, idle placeholder has no usable source.
    // Never interrupt a transfer, confirmed ongoing generation, or a partial batch.
    if (allowReload && firstCardAt && now-firstCardAt>=45000 && turn && !turn.hasNextTurn &&
        !kind && !busy && !probing && !inbox.preview && !inbox.indices.size &&
        (!acknowledged || reportedDone) && !cards.some(card=>card.matches('[aria-busy="true"]') ||
          /正在生成|生成中|排队中|generating|processing/i.test(card.innerText || ''))) {
      throw new VideoFailure('视频地址未就绪，重新读取原对话', 'recheck', {deadline:Math.max(deadline,now+90000),media:true});
    }
    // No time limit for acknowledged cloud generation. A missing reply is
    // different: keep the original marker and offer a read-only retry.
    const waitingForCloud = !inbox.isolated && !reportedDone &&
      ((acknowledged && !VIDEO_QUESTION_RE.test(after)) || (busy && !manual));
    const expiry = Math.max(deadline, firstCardAt ? firstCardAt + 60000 : 0, locatedAt + 10000);
    if ((!retrieveOnly || located) && !waitingForCloud && !moving && !checkingReceipt && now >= expiry) {
      if (!inbox.indices.size && inbox.isolated && !cards.length)
        throw new VideoFailure('检测到后续对话，尚无法确认视频归属，未保存其他任务的成片','unconfirmed');
      if (!inbox.indices.size && !firstCardAt) throw new VideoFailure('尚未查到原任务的视频', 'unconfirmed');
      break;
    }
    let stage = 'generating';
    let text = '正在等待原任务视频，出片后自动保存';
    if (inbox.indices.size) {
      stage = 'waiting_more';
      text = `已保存 ${inbox.indices.size}/${expected} 个视频，继续等候其余结果`;
    } else if (feedback.resultUnknown && !moving) {
      stage = 'confirming';
      text = 'Muse 暂未确认结果，正在核对原任务视频，不会重提';
    } else if (terminal && !moving) {
      stage = 'verifying';
      text = retrySince ? '正在复核失败回执和成片，确认后将自动重提一次'
        : quota ? 'Muse 已提示额度不足，正在核对本次回执' : 'Muse 已返回生成失败，正在核对本次回执';
    } else if (inbox.isolated && !cards.length && !kind) {
      stage='confirming';
      text='已隔离后续对话，正在核对原任务的成片归属';
    } else if (firstCardAt) {
      [stage,text]=describeMedia(inbox,now-firstCardAt,cards,video.autoMode);
    } else if (kind) {
      stage = 'verifying';
      text = '正在核对本次任务的返回状态';
    } else if (reportedDone) {
      text = 'Muse 已报告完成，正在查找并校验成片';
    } else if (!inbox.isolated && !busy && VIDEO_QUESTION_RE.test(after)) {
      stage = 'confirming';
      text = 'Muse 请求补充信息，请查看画面。不会自动追加消息';
    } else if (acknowledged) {
      text = 'Muse 已开始生成，出片后自动保存';
    } else if (uncertain) {
      stage = 'confirming';
      text = onlyGuide ? '仅收到新手引导，正在查收任务回执，不会重发'
        : unconfirmedLabel ? '送达尚未确认，正在核对原对话，不会重发'
        : idle >= SEND_STALL_MS ? '回执未更新，继续查收原任务，不会重发' : '正在查收原任务，不会重发';
    }
    const pace = stage === 'waiting_media' ? 5000 : stage === 'receiving_media' ? 900 : 0;
    if (stage !== lastStage || (text !== lastText && now-lastNotice>=pace) || now - lastNotice > 60000) {
      lastText = text;
      lastStage = stage;
      lastNotice = now;
      const detail = firstCardAt ? `卡片出现 ${Math.round((now-firstCardAt)/1000)} 秒，读取失败 ${inbox.retries||0} 次，${inbox.mediaInfo||'等待卡片'}` :
        `已等待 ${Math.round((now-started)/1000)} 秒`;
      send('guest:video-progress', {jobId, stage, text, detail});
    }
    await waitForMediaChange(firstCardAt ? 650 : 1200,inbox);
  }
  const partial = inbox.indices.size < expected;
  const message = partial ? (inbox.lastReason ? `已跳过${inbox.lastReason}，尚未收到全部成片` : firstCardAt ? '卡片尚无可校验片源，可在原视频上右键另存' : '尚未收到全部成片') :
    inbox.modelLimited ? '该账号模型最长支持 10 秒，请核对实际时长' : '';
  return {outputs:inbox.outputs, requestedCount:expected, partial, pendingDownload:partial, message, modelLimited:inbox.modelLimited};
}

async function retrieveVideoJob(payload, token) {
  const { jobId, endMarker } = payload;
  if (!jobId || !/^【最高指令结束·m-[a-z0-9]+】$/i.test(endMarker)) {
    throw new VideoFailure('缺少原任务标记，无法定位视频', 'download');
  }
  send('guest:video-progress', {jobId, stage:'locating', text:'正在原账号定位视频，不会重新生成'});
  return waitForNewVideoCards({
    baseline:{nodes:new Set()}, inbox:makeInbox(payload), token,
    recheckUntil: Number(payload.recheckUntil) || 0, retrieveOnly:true,
  });
}

async function runVideoJob(payload, token) {
  const jobId = String(payload.jobId || '');
  const endMarker = String(payload.endMarker || '');
  const prompt = String(payload.prompt || '');
  const assetCount = Math.max(0, Math.floor(Number(payload.assetCount) || 0));
  if (!endMarker || !prompt) throw new VideoFailure('任务内容不完整', 'ui');
  video.jobId = jobId;
  send('guest:video-progress', { jobId, stage: 'preparing', text: '正在准备视频任务' });

  const composer = await waitForComposer(token, 45000);
  if (token !== state.token) throw new VideoFailure('任务已停止', 'canceled');
  if (!composer) throw new VideoFailure('Muse 工作台未加载完成', 'ui');
  if (video.manualEdit || video.manualSend || composerTextarea()?.value?.trim())
    throw new VideoFailure('输入框已有草稿，未覆盖或发送','ui');
  checkRetrySource();
  if (video.retryOf && attachmentCount()) throw new VideoFailure('输入区已有素材，已停止重提','ui');
  if (!video.retryOf) await clearComposerAttachments(token);
  if (token !== state.token) throw new VideoFailure('任务已停止', 'canceled');
  if (video.manualEdit || video.manualSend) throw new VideoFailure('检测到手动编辑，已停止自动提交','ui');
  await sleep(300);

  // During onboarding the composer may be remounted. Wait for a stable,
  // enabled input and a quiet conversation before attaching or sending.
  const began = Date.now();
  let stableAt = began, previous = null, lastReply = null;
  const ready = await waitUntil(() => {
    const input = composerTextarea();
    const reply = document.querySelectorAll(REPLY + ',' + USER_TURN);
    const last = reply[reply.length - 1];
    if (!input || !isEnabled(input) || input.readOnly || !isVisible(input) ||
        document.readyState === 'loading' || agentStopButton() || previous !== input || last !== lastReply) {
      previous = input;
      lastReply = last;
      stableAt = Date.now();
      return false;
    }
    const initialDelay = !last || isGuideBlock(last) ? 6000 : 3500;
    return Date.now() - began >= initialDelay && Date.now() - stableAt >= 1600;
  }, 45000, token, 250);
  if (!ready && token === state.token) throw new VideoFailure('会话尚在初始化，未提交任务，请稍后重试', 'ui');
  if (video.manualEdit || video.manualSend) throw new VideoFailure('检测到手动编辑，已停止自动提交','ui');
  if (token !== state.token) throw new VideoFailure('任务已停止', 'canceled');

  checkRetrySource();
  if (assetCount > 0) {
    send('guest:video-progress', { jobId, stage: 'uploading', text: `正在上传 ${assetCount} 个参考素材` });
    await requestWorkerUpload(jobId, assetCount, token);
  }

  const baseline = { endMarker, nodes: new Set(videoCards()) };

  send('guest:video-progress', { jobId, stage: 'sending', text: '正在向 Muse 提交任务' });
  const delivery = await submitVideoPrompt(endMarker, prompt, token);
  video.submittedText = prompt.replace(/\r\n?/g,'\n');

  return waitForNewVideoCards({baseline, inbox: makeInbox(payload), token, pending: delivery.pending});
}

/* ------------------------------------------------------------ locate job prompt in conversation */

let locateHighlight = null;

function clearLocateHighlight() {
  if (!locateHighlight) return;
  const { el, previous, timer } = locateHighlight;
  if (timer) clearTimeout(timer);
  locateHighlight = null;
  try {
    for (const [prop, saved] of Object.entries(previous || {})) {
      if (saved && saved.value) el.style.setProperty(prop, saved.value, saved.priority || '');
      else el.style.removeProperty(prop);
    }
  } catch {}
}

function findLocateMarkerNode(marker) {
  if (!document.body) return null;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const text = node.nodeValue || '';
      if (!text.includes(marker)) return NodeFilter.FILTER_SKIP;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_SKIP;
      if (parent.closest('script, style, noscript, template, textarea, option')) return NodeFilter.FILTER_SKIP;
      if (parent.closest('[aria-hidden="true"]')) return NodeFilter.FILTER_SKIP;
      if (!parent.getClientRects || parent.getClientRects().length === 0) return NodeFilter.FILTER_SKIP;
      const style = getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden') return NodeFilter.FILTER_SKIP;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  return walker.nextNode();
}

function locateTargetForNode(node) {
  const parent = node && node.parentElement;
  if (!parent) return null;
  const bubble = parent.closest('.hatch-chat-groupable-bubble, [role="article"], article, [data-hatch-thread-media]');
  if (bubble) return bubble;
  let current = parent;
  for (let i = 0; i < 10 && current && current !== document.body; i++) {
    const className = typeof current.className === 'string' ? current.className : '';
    if (/bubble|message/i.test(className)) return current;
    current = current.parentElement;
  }
  return parent;
}

async function handleLocateMarker(payload) {
  const jobId = String((payload && payload.jobId) || '');
  const marker = String((payload && payload.marker) || '').trim();
  if (!marker) {
    send('guest:locate-result', { jobId, ok: false, error: '缺少任务标记' });
    return;
  }
  for (let attempt = 0; attempt < 16; attempt++) {
    const node = (/^m-[a-z0-9]+$/i.test(marker) && videoTurn(`【最高指令结束·${marker}】`)?.start)
      || findLocateMarkerNode(marker);
    if (node) {
      const target = locateTargetForNode(node) || node.parentElement;
      if (target) {
        clearLocateHighlight();
        const props = ['outline', 'outline-offset', 'box-shadow', 'transition'];
        const previous = {};
        for (const prop of props) {
          previous[prop] = {
            value: target.style.getPropertyValue(prop),
            priority: target.style.getPropertyPriority(prop),
          };
        }
        target.style.setProperty('outline', '2px solid #7f6ef2', 'important');
        target.style.setProperty('outline-offset', '4px', 'important');
        target.style.setProperty('box-shadow', '0 0 0 6px rgba(127,110,242,0.16)', 'important');
        target.style.setProperty('transition', 'outline-color 0.2s ease, box-shadow 0.2s ease', 'important');
        try {
          target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        } catch {
          try { target.scrollIntoView(); } catch {}
        }
        const timer = setTimeout(() => { clearLocateHighlight(); }, 9000);
        locateHighlight = { el: target, previous, timer };
        send('guest:locate-result', { jobId, ok: true });
        return;
      }
    }
    if (attempt > 2 && attempt % 2 === 0) previousMessagePage();
    if (attempt < 15) await sleep(450);
  }
  send('guest:locate-result', { jobId, ok: false, error: '未在当前对话中找到该任务' });
}

ipcRenderer.on('host:locate-marker', (_event, payload) => {
  handleLocateMarker(payload || {}).catch((err) => {
    send('guest:locate-result', {
      jobId: String((payload && payload.jobId) || ''),
      ok: false,
      error: err && err.message ? err.message : '定位失败',
    });
  });
});

ipcRenderer.on('host:auto-mode', (_event, enabled) => {
  video.autoMode = enabled === true;
  if (!video.autoMode && video.retryOf) video.retryCanceled = true;
});

function startVideoJob(payload, retrieveOnly = false) {
  const token = ++state.token;
  cancelPendingTotp();
  state.running = false;
  video.active = true;
  video.autoMode = payload.autoMode === true;
  video.retryOf = retrieveOnly ? null : payload.retryOf;
  video.submittedText = '';
  video.sendAttempted = false;
  video.retryCanceled = false;
  video.manualSend = false;
  video.chatNoted = false;
  video.manualEdit = false;
  video.lastAction = 0;
  video.uploadWaiter = null;
  video.jobId = String((payload && payload.jobId) || '');
  const run = retrieveOnly ? retrieveVideoJob : runVideoJob;
  run(payload || {}, token)
    .then((result) => {
      if (token !== state.token) return;
      video.active = false;
      send('guest:video-result', {
        jobId: video.jobId,
        outputs: result.outputs,
        requestedCount: result.requestedCount,
        partial: !!result.partial,
        pendingDownload: !!result.pendingDownload,
        modelLimited: !!result.modelLimited,
        message: result.message || '',
      });
    })
    .catch((err) => {
      if (token !== state.token) return;
      video.active = false;
      if (err instanceof VideoFailure && err.kind === 'recheck' && !retrieveOnly) {
        send('guest:video-recheck', { jobId: video.jobId, deadline: err.extra.deadline, media: !!err.extra.media });
        return;
      }
      const retrySkipped = !!video.retryOf && !video.sendAttempted;
      if (retrySkipped && !video.manualEdit && !video.manualSend) {
        const draft = composerTextarea();
        if (draft && draft.value === payload.prompt.replace(/\r\n?/g,'\n')) setInputValue(draft,'');
      }
      send('guest:video-error', {
        jobId: video.jobId,
        endMarker: payload.endMarker,
        retryable: !!(video.autoMode && err instanceof VideoFailure && err.extra.retryable),
        retrySkipped,
        retryChanged: retrySkipped && !!err.extra?.retryChanged,
        message: err && err.message ? err.message : String(err),
        kind: err instanceof VideoFailure ? err.kind : 'error',
        terminal: !!(err instanceof VideoFailure && err.extra.terminal),
        quota: !!(err instanceof VideoFailure && err.extra && err.extra.quota),
        modelLimited: !!(err instanceof VideoFailure && err.extra && err.extra.modelLimited),
        partial: false,
      });
    });
}

ipcRenderer.on('host:video-retrieve', (_event, payload) => {
  startVideoJob(payload || {}, true);
});

ipcRenderer.on('host:video-start', (_event, payload) => {
  dbg('video start', { jobId: payload && payload.jobId, count: payload && payload.count });
  startVideoJob(payload || {});
});

ipcRenderer.on('host:video-upload-result', (_event, payload) => {
  if (!video.uploadWaiter) return;
  if (payload && payload.jobId && video.jobId && payload.jobId !== video.jobId) return;
  const finish = video.uploadWaiter;
  video.uploadWaiter = null;
  finish(payload || { ok: false, error: '上传素材失败' });
});

ipcRenderer.on('host:cancel-video', () => {
  if (!video.active && !video.uploadWaiter) return;
  state.token++;
  video.active = false;
  if (video.uploadWaiter) {
    const finish = video.uploadWaiter;
    video.uploadWaiter = null;
    finish({ ok: false, error: '任务已停止', canceled: true });
  }
  cancelPendingTotp();
});

ipcRenderer.on('host:start-login', (_event, credentials) => {
  const token = ++state.token;
  cancelPendingTotp();
  state.running = true;
  runLogin(credentials || {}, token)
    .then(() => {
      if (token === state.token) state.running = false;
    })
    .catch((err) => {
      if (token !== state.token) return;
      state.running = false;
      if (err instanceof LoginFailure) {
        send('guest:login-failed', { message: err.message });
      } else {
        send('guest:login-failed', { message: `自动登录出错：${err && err.message ? err.message : err}` });
      }
    });
});

ipcRenderer.on('host:cancel-login', () => {
  state.token++;
  state.running = false;
  cancelPendingTotp();
  send('guest:progress', { step: '', text: '已取消自动登录' });
});

ipcRenderer.on('host:totp-result', (_event, payload) => {
  dbg('host totp-result', { ok: !!(payload && payload.ok), source: payload && payload.source, error: payload && payload.error });
  if (!payload || !payload.requestId) return;
  const item = state.pendingTotp.get(payload.requestId);
  if (!item) return;
  clearTimeout(item.timer);
  state.pendingTotp.delete(payload.requestId);
  item.resolve(payload);
});

function boot() {
  const start = () => {
    publishMode(true);
    setInterval(() => publishMode(false), 400);
    // Late hydration can change the page without navigation; keep watching.
    setTimeout(() => publishMode(true), 1200);
    setTimeout(() => publishMode(true), 3000);
  };
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}

boot();
