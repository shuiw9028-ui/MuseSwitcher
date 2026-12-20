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
    if(video.image && channel.startsWith('guest:video-') && payload){
      for(const key of ['message','text','detail','error']){
        if(typeof payload[key]==='string')payload[key]=payload[key].replaceAll('视频','图片').replaceAll('成片','图片').replaceAll('出片','出图').replaceAll('片源','图源');
      }
    }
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

function emptyMuseShell(){
  return roomOrigin()&&document.readyState==='complete'&&!roomNative&&!roomAction&&
    !document.querySelector('textarea,input,iframe,[contenteditable],[role=textbox],[role=dialog],dialog,'+USER_TURN+','+REPLY)&&
    !document.body.innerText.trim();
}
ipcRenderer.on('host:check-empty-shell',()=>{
  if(!chatWatch&&emptyMuseShell())location.reload();
});
function publishMode(force = false) {
  const mode = modeNow();
  if (mode === 'app') dismissShoppingGuide();
  const url = location.href;
  if (!force && mode === state.lastMode && url === state.lastUrl && document.title === state.lastTitle) return;
  state.lastMode = mode;
  state.lastUrl = url;
  state.lastTitle = document.title;
  dbg('mode', mode, url);
  send('guest:mode', { mode, url, title: document.title,
    emptyShell:mode==='other'&&document.readyState==='complete'&&emptyMuseShell() });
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
  // The status of the current turn wins over uncertainty in its explanation.
  // Only a non-terminal update may authorize a read-only status check.
  const unclear = /(?:返回)?结果(?:暂时|暂|仍|尚)?(?:无法确认|不能确认|未能确认|不确定)|(?:暂时|暂|仍|尚)?(?:无法|未能)确认(?:视频)?(?:生成)?结果/;
  const ambiguousLine = !receipt || status==='生成中' ? sentences.find(s=>
    /^(?:已提交|视频已提交|视频模型|服务端返回|视频生成结果|生成结果)/.test(s) && unclear.test(s.replace(/\s/g,''))) : '';
  const explicitFailure = status === '生成失败' && !quota;
  const outcome = (!status || status==='生成中') && unclear.test(reason.replace(/\s/g,'')) ? reason : ambiguousLine || '';
  const resultUnknown = !quota && !explicitFailure && !!outcome &&
    !/(?:未产出视频|未生成视频|未出片|安全检查|审核拦截|政策拒绝|已明确失败|确认未生成)/.test(outcome);
  const lateCheck=explicitFailure && unclear.test(reason.replace(/\s/g,''));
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
  const retryable = explicitFailure && !lateCheck && !conflictingReceipt && !plain.length &&
    !/安全|审核|拦截|政策|限制|违规|额度|已完成|风控|禁止|敏感|不支持|拒绝|超时|未送达|仍在发送|已生成|【最高指令|【提交正文/.test(text) &&
    /^(?:(?:视频工具)?完整性检查(?:未通过|失败)|(?:视频生成|视频|生成)?(?:工具|服务|系统|服务器)(?:暂时不可用|繁忙|内部错误|临时故障))(?:[，,](?:未产出视频|未生成视频|未出片))?[。.!！]?$/.test(reason.replace(/\s+/g,''));
  return {after,quota,failure,explicitFailure,resultUnknown,lateCheck,retryable,message,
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
const OVERLAY = 'dialog,[role="dialog"],[aria-modal="true"],[data-testid*="media-viewer"],[data-testid*="video-viewer"],[data-testid*="image-viewer"],[data-testid*="lightbox" i],[data-hatch-media-viewer],[data-hatch-image-viewer]';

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

// Only consider full-size images in the conversation. The turn router below
// still has to prove ownership and reject user messages, quotes and old turns.
// Attachments normally identify uploads, except on an explicit assistant row.
// Keep all other exclusions for the header, profile, editor, quotes and overlays.
function ignoredPicture(img) {
  if(img.closest(USER_TURN))return true;
  if(!img.closest(ASSISTANT))return !!img.closest(NO_READ);
  return !!img.closest(NO_READ.replace(',[data-hatch-attachment],[data-attachment-id]',''));
}
function pictureCards() {
  return [...document.images].filter(img=>{
    if(!img.complete || Math.min(img.naturalWidth,img.naturalHeight)<128 ||
       img.naturalWidth*img.naturalHeight>40000000 ||
       !img.closest(REPLY+','+MEDIA_SELECTOR+', [data-hatch-image-wrapper]') ||
       ignoredPicture(img) || img.closest(CARD_SELECTOR+',video,[aria-busy=true],a[href*="/profile"]') ||
       guideFor(img) || /头像|表情|avatar|emoji|sticker|placeholder|loading/i.test(img.alt||''))return false;
    const rect=img.getBoundingClientRect();
    return Math.max(rect.width,rect.height)>=96 && Math.min(rect.width,rect.height)>=40;
  });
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
       (el.matches('img')?ignoredPicture(el):el.closest(NO_READ+','+USER_TURN)) || guideFor(el)) return false;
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
  const images=guard?.params?.kind==='image' || video.image;
  const key=images&&guard?.params?.previewKey;
  if(key)guard.previewCandidates=[];
  for(const card of images?pictureCards():videoCards()) {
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
    const siblings=owner?.querySelectorAll(images?'img':CARD_SELECTOR);
    if(!images && isolated && siblings?.length>1 && !card.matches(LINKED)) continue;
    const label=card.getAttribute('aria-label') || card.getAttribute('data-file-name') || (images?card.alt:'') || '';
    const file=label.match(/(?:^|\s)(m-[a-z0-9]+)\.(?:mp4|mov|webm|png|jpe?g|webp)(?=$|\s)/i)?.[1];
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
    if(key && card.naturalWidth===key.width && card.naturalHeight===key.height&&
       (!preceding||preceding.id===id)){
      // The original preview was verified and saved before another turn was
      // sent. Only identical bytes can re-establish ownership, not proximity.
      if(guard.matchedCard===card&&guard.matchedSrc===(card.currentSrc||card.src))reason='本任务已保存预览指纹';
      else if(guard.previewCandidates.length<8)guard.previewCandidates.push(card);
    }
    if(!reason) continue;
    cards.push(card);
    proof.set(card,reason);
  }
  // One output was requested. Do not race two contradictory claims to disk.
  if((isolated||images) && guard?.expected===1 && cards.length>1) {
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

function cardMediaUrls(card,ranks) {
  if (!card) return [];
  const tile = resultTile(card);
  const urls = new Set();
  // Source hints control probe order, not the final size comparison.
  const priority=key=>/original|download|file[_-]?url/i.test(key)?4:/hd|high/i.test(key)?3:0;
  function add(value,rank=0) {
    if (typeof value !== 'string') return;
    const raw = value.trim();
    if (!raw || raw.startsWith('#')) return;
    try {
      const url = new URL(raw, document.baseURI);
      if (!/^(https?:|blob:|muse-media:)$/.test(url.protocol)) return;
      if (/\.(?:png|jpe?g|gif|webp|avif|svg|html?)$/i.test(url.pathname)) return;
      urls.add(url.href);
      if(ranks)ranks.set(url.href,Math.max(rank,ranks.get(url.href)||0));
    } catch {}
  }
  function mediaData(value, depth = 0, rank = 0) {
    if (!value || depth > 4) return;
    if (typeof value === 'string') {
      if (depth || /^(?:https?:|blob:|muse-media:|\/|\.\.?\/)/i.test(value)) add(value,rank);
      else if (/^\s*[\[{]/.test(value)) {
        try { mediaData(JSON.parse(value), 1); } catch {}
      }
    } else if (Array.isArray(value)) {
      value.slice(0, 10).forEach((v) => mediaData(v, depth + 1,rank));
    } else if (typeof value === 'object') {
      for (const key of ['videoUrl','video_url','downloadUrl','download_url','url_hd','hd_src','hdUrl','hd_url','sd_src','playbackUrl','playback_url','playable_url','playableUrl','streamUrl','stream_url','file_url','original_url','playUrl','play_url','mediaUrl','media_url','originalUrl','fileUrl','src','url','video','media','sources','files']) {
        if (value[key]) mediaData(value[key], depth + 1,Math.max(rank,priority(key)));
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
  for (const el of all('[data-video-url],[data-media-url],[data-src],[data-url],[data-hatch-thread-media],[data-download-url],[data-file-url],[data-play-url],[data-video-src],[data-playback-url],[data-stream-url],[data-original-url],[data-hd-src],[data-hd-url]')) {
    for (const key of ['data-video-url','data-download-url','data-media-url','data-src','data-url','data-file-url','data-play-url','data-video-src','data-playback-url','data-stream-url','data-original-url','data-hd-src','data-hd-url']) add(el.getAttribute(key),priority(key));
    mediaData(el.getAttribute('data-hatch-thread-media'));
  }
  const anchor=tile.parentElement?.closest('a[href]');
  if (anchor && anchor.querySelectorAll(CARD_SELECTOR+','+MEDIA_SELECTOR).length===1 &&
      (anchor.hasAttribute('download') || VIDEO_SRC_NAME_RE.test(anchor.href) ||
       (isVideoFileTile(tile) && /^https:/.test(anchor.href) && anchor.href!==location.href))) add(anchor.href,anchor.hasAttribute('download')?4:0);
  for (const link of all('a[href]')) {
    const href = link.getAttribute('href');
    if ((isVideoFileTile(tile) && tile.querySelectorAll('a[href]').length===1 &&
        /^https:/.test(link.href) && href && !href.startsWith('#')) || link.hasAttribute('download') || /^(blob:|muse-media:)|\.(mp4|webm|mov)(?:[?#]|$)|\/(?:video|download|media)(?:\/|\?)/i.test(href)) add(href,link.hasAttribute('download')||/download/i.test(href)?4:0);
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
  const sourceName=inbox.params?.kind==='image'?inbox.jobId+'-图片.png':pickOutputName(card).replace(/\.(?:mp4|mov|webm)$/i, '.'+ext);

  const type=inbox.params?.kind==='image'?'图片':'视频';
  send('guest:video-progress', {jobId, stage:'downloading', text:`已校验${type} ${width}×${height}，正在保存`,
    detail:'归属依据：'+inbox.proof+'；来源：'+(result.origin||'任务卡片')+`，${width}×${height}`});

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
      attributeFilter: ['src','href','data-hatch-thread-media','data-video-url','data-src','data-media-url','data-download-url','data-video-src','data-file-url','data-play-url','data-playback-url','data-stream-url','data-original-url','data-hd-url','data-hd-src','srcset'] });
    document.addEventListener('loadedmetadata', finish, true);
    timer = setTimeout(finish, ms);
    if (inbox) {
      inbox.wake = finish;
      // A completed candidate can remain buffered while a larger one loads.
      // Waking repeatedly for it starves the page's timers and network events.
      if ([...inbox.probes.values()].some(p=>p.done&&!p.observed)) finish();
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
  if (params.ratio === 'smart') return ''; // provenance and avatar checks still apply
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
    task.finishedAt = Date.now();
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
async function pictureDigest(buffer){
  const hash=await crypto.subtle.digest('SHA-256',buffer);
  return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
}

// A reply's currentSrc is often only the thumbnail. Never invent size
// parameters: consider only variants explicitly supplied by this one attachment.
const PICTURE_BOX='picture,[data-hatch-image-wrapper],'+MEDIA_SELECTOR+',[data-attachment-id]';
function pictureScope(img){
  let scope=img;
  for(let el=img.parentElement;el && el!==document.body;el=el.parentElement){
    if(el.querySelectorAll('img').length>1)break;
    if(el.matches(PICTURE_BOX+',a[href],button,[role=button],'+REPLY))scope=el;
    if(el.matches(REPLY+','+OVERLAY))break;
  }
  return scope;
}

function pictureSources(img,scope,viewer=false){
  const entries=new Map();
  function add(raw,rank,hint=0){
    if(typeof raw!=='string' || !raw.trim() || raw.startsWith('#'))return;
    try{
      const src=new URL(raw,document.baseURI).href;
      if(!/^(?:https?:|blob:|data:image\/(?:png|jpeg|webp|avif|gif)[;,])/i.test(src))return;
      const previous=entries.get(src);
      if(!previous||previous.rank<rank)entries.set(src,{src,rank,hint,viewer});
    }catch{}
  }
  if(img){
    add(img.currentSrc,1);add(img.src,1);
    const sources=[img,...(img.closest('picture')?.querySelectorAll('source[srcset]')||[])];
    for(const el of sources){
      for(const match of (el.srcset||'').matchAll(/(?:^|,\s*)(\S+?)\s+(\d+(?:\.\d+)?)[wx](?=\s*(?:,|$))/g))
        add(match[1],2,Number(match[2]));
    }
  }
  const keys=['data-original-url','data-original-src','data-full-src','data-full-url','data-download-url','data-hd-src','data-fullsize-url','data-file-url','data-image-url','data-original'];
  const selector=keys.map(k=>'['+k+']').join(',')+',a[href],'+MEDIA_SELECTOR;
  for(const el of new Set([img,scope,...scope.querySelectorAll(selector)])){
    if(!el || el.closest(USER_TURN+',nav,aside,[data-testid*="avatar" i]'))continue;
    for(const k of keys){
      const value=el.getAttribute(k);
      if(value && /^(?:https?:|blob:|data:image\/|\.?\/)/i.test(value))add(value,4);
    }
    if(el.matches('a[href]') && (el.hasAttribute('download') || el.contains(img) && /\.(?:png|jpe?g|webp|avif)(?:$|[?#])/i.test(el.href) ||
      /^(下载原图|下载图片|保存图片|download(?: image| original)?)$/i.test(el.getAttribute('aria-label')||'')))add(el.getAttribute('href'),4);
    if(el.hasAttribute('data-hatch-thread-media')){
      try{
        const m=JSON.parse(el.getAttribute('data-hatch-thread-media'));
        for(const item of [m,m?.image,m?.media]){
          for(const k of ['originalUrl','original_url','downloadUrl','download_url','fullUrl','full_url','fileUrl','file_url','imageUrl','image_url'])
            add(item?.[k],4);
        }
      }catch{}
    }
  }
  return [...entries.values()];
}

// Only inspect a viewer newly opened from the verified card. If a person
// interacts, neither adopt nor close the person's viewer.
// A 498px-wide chat card is a placeholder even when it decodes correctly.
// Never use CSS size as evidence that the underlying bytes are full size.
function smallPreview(w,h){
  return Math.max(w,h)<=512 || w===498 || h===498;
}
function pictureTrace(detail){
  send('guest:picture-trace',{jobId:video.jobId,detail});
}
function viewerInfo(root){
  const r=root.getBoundingClientRect();
  const imgs=[...root.querySelectorAll('img')].slice(0,5).map(i=>i.naturalWidth+'×'+i.naturalHeight);
  const widgets=[...root.querySelectorAll('input,textarea,canvas,video')].slice(0,4).map(i=>i.localName==='input'?i.type:i.localName);
  return root.localName+' '+Math.round(r.width)+'×'+Math.round(r.height)+'；图片 '+(imgs.join('/')||'无')+'；控件 '+(widgets.join('/')||'无');
}
// A Muse viewer may include a history strip and an entire editor. Do not
// traverse its links: only the newly opened main picture can be a source.
// Sample actual decoded pixels (not the CSS layout or a screenshot). In a
// mixed viewer the selected file must visually match the task's own preview.
async function pictureSample(bytes){
  const img=await createImageBitmap(new Blob([bytes]),{resizeWidth:32,resizeHeight:24,resizeQuality:'high'});
  try{
    const canvas=document.createElement('canvas');
    canvas.width=32;canvas.height=24;
    const c=canvas.getContext('2d');
    c.drawImage(img,0,0);
    return c.getImageData(0,0,32,24).data;
  }finally{img.close();}
}
async function matchesPreview(low,high){
  if(!low||Math.abs((low.width/low.height)/(high.width/high.height)-1)>.035)return false;
  const [a,b]=await Promise.all([pictureSample(low.buffer),pictureSample(high.buffer)]);
  let sum=0,large=0;
  for(let i=0;i<a.length;i+=4){
    const d=(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]))/3;
    sum+=d;if(d>32)large++;
  }
  return sum/(a.length/4)<10&&large<.055*(a.length/4);
}
function viewerImages(root,card,before){
  const found=[];
  for(const img of root.querySelectorAll('img')){
    if(img===card||before.has(img)||!isVisible(img)||!img.complete||img.closest('nav,aside,[data-testid*="avatar" i],'+USER_TURN+','+QUOTE+',[aria-hidden=true],[hidden],[aria-busy=true]'))continue;
    const r=img.getBoundingClientRect();
    if(Math.max(r.width,r.height)<180||Math.min(img.naturalWidth,img.naturalHeight)<128||
       r.right<0||r.bottom<0||r.left>=innerWidth||r.top>=innerHeight)continue;
    if(Math.abs(img.naturalWidth/img.naturalHeight/(card.naturalWidth/card.naturalHeight)-1)>.035)continue;
    if([TASK_ID,MESSAGE_ID,REPLY_TO,['data-attachment-id']].some(keys=>{
      const a=card.closest(attrSelector(keys)),b=img.closest(attrSelector(keys));
      return a&&b&&attrOf(a,keys)!==attrOf(b,keys);
    }))continue;
    if(/blur\((?!0px)/.test(getComputedStyle(img).filter))continue;
    found.push({img,area:r.width*r.height});
  }
  return found.sort((a,b)=>b.area-a.area);
}
async function pictureViewer(card,token){
  const button=card.closest('button,[role=button],[aria-haspopup=dialog]');
  const link=card.closest('a[href]');
  const skip=reason=>{pictureTrace('未打开大图：'+reason);};
  if(manualInProgress())return skip('原界面正在操作或存在草稿');
  if(card.closest('form,[download],[aria-haspopup=menu]'))return skip('卡片位于表单、下载或菜单控件内');
  if(link && !link.getAttribute('href').startsWith('#'))return skip('卡片是独立链接');
  if(button&&(!isEnabled(button)||/删除|重试|保存|下载|分享|编辑|重新生成|save|download|retry|delete|share|edit|generate/i.test(button.getAttribute('aria-label')||'')))return skip('非查看动作');
  const overlayRoots=()=>{
    const nodes=[...document.querySelectorAll(OVERLAY)].filter(isVisible);
    return nodes.filter(el=>!nodes.some(other=>other!==el&&other.contains(el)));
  };
  if(overlayRoots().length)return skip('原界面已有窗口');
  const seq=video.actionSeq, before=new Set(document.images);
  const cw=card.naturalWidth,ch=card.naturalHeight;
  const clickable=button||card.closest(PICTURE_BOX)||/zoom-in|pointer/.test(getComputedStyle(card).cursor);
  if(!clickable&&!smallPreview(cw,ch))return;
  if(!clickEl(card))return skip('点击失败');
  pictureTrace('已请求查看任务卡片 '+cw+'×'+ch);
  let root,changed=0,prior,priorImg,openedAt=0,snapshot='',snapAt=0;
  const started=Date.now(),until=started+30000;
  while(Date.now()<until&&token===state.token&&seq===video.actionSeq&&card.isConnected){
    const opened=overlayRoots();
    if(!opened.length){
      const portals=new Set();
      for(const img of document.images){
        if(before.has(img)||img===card||img.closest(NO_READ+','+USER_TURN+','+REPLY)||!isVisible(img))continue;
        for(let el=img.parentElement;el&&el!==document.body;el=el.parentElement){
          if(getComputedStyle(el).position!=='fixed')continue;
          const r=el.getBoundingClientRect();
          if(r.width>=innerWidth*.6&&r.height>=innerHeight*.6&&!el.contains(card)){portals.add(el);break;}
        }
      }
      opened.push(...portals);
    }
    if(opened.length>1)return skip('出现多个浮层');
    if(!opened.length&&(!root&&Date.now()-started>5500||root))break;
    if(opened.length===1){
      if(root&&root!==opened[0])return skip('大图容器已更换');
      root=opened[0];openedAt||=Date.now();
      const all=[...root.querySelectorAll('img')];
      const mixed=!!root.querySelector(USER_TURN+',video,input,textarea')||all.length>1;
      const candidates=viewerImages(root,card,before);
      const stateInfo=all.map(i=>{
        const r=i.getBoundingClientRect();
        return [i.naturalWidth+'×'+i.naturalHeight,Math.round(r.width)+'×'+Math.round(r.height),
          (i.currentSrc||i.src)===(card.currentSrc||card.src)?'同源':'',candidates.some(c=>c.img===i)?'候选':''].filter(Boolean).join('/');
      }).filter((_,n)=>Math.max(all[n].getBoundingClientRect().width,all[n].getBoundingClientRect().height)>=160).slice(0,6).join('，');
      if(snapshot!==stateInfo&&Date.now()-snapAt>700){pictureTrace('查看窗口：'+all.length+' 张；'+stateInfo);snapshot=stateInfo;snapAt=Date.now();}
      const active=candidates.filter(x=>x.area>=candidates[0].area*.65);
      const clear=active.filter(x=>!smallPreview(x.img.naturalWidth,x.img.naturalHeight));
      const img=clear.length===1?clear[0].img:(!mixed&&active.length===1?active[0].img:null);
      if(img){
        const key=[img.currentSrc||img.src,img.naturalWidth,img.naturalHeight,img.srcset].join('|');
        if(prior!==key||priorImg!==img){changed=Date.now();prior=key;priorImg=img;}
        const canRead=!smallPreview(img.naturalWidth,img.naturalHeight);
        const scope=mixed?(img.closest('picture')||img):root;
        if((canRead&&Date.now()-changed>=1600)||(!mixed&&Date.now()-openedAt>2000&&pictureSources(img,scope,true).some(e=>e.rank>1&&e.src!==img.currentSrc))){
          await img.decode().catch(()=>{});
          if(img.complete&&root.contains(img)&&seq===video.actionSeq&&
             key===[img.currentSrc||img.src,img.naturalWidth,img.naturalHeight,img.srcset].join('|'))
            return {root,img,seq,scope,mixed};
        }
      }else priorImg=null;
    }
    await sleep(180);
  }
  pictureTrace('等待大图 '+Math.round((Date.now()-started)/100)/10+' 秒；'+(root?viewerInfo(root):'未找到窗口'));
  if(root?.isConnected&&video.actionSeq===seq&&root.querySelector('img')&&!root.contains(card))
    await closeVideoViewer(root,token);
}

async function readPicture(img,src,inbox,signal) {
  const blocked=hash=>inbox.hashes.has(hash)||inbox.params.excludedHashes?.includes(hash)||inbox.params.otherOutputs?.includes(hash);
  let bytes,decoded;
  try{
    const response=await fetch(src,{signal,credentials:'same-origin',cache:'force-cache'});
    if(response.ok && response.status!==206 && Number(response.headers.get('content-length')||0)<=64*1024*1024){
      const blob=await response.blob();
      if(blob.size && blob.size<=64*1024*1024 && !/^(?:text\/|image\/svg)/i.test(blob.type))bytes=await blob.arrayBuffer();
    }
  }catch{}
  if(signal.aborted)throw Error('图片地址响应超时');
  // srcset density descriptors can make naturalWidth smaller than the file.
  // Decode the actual bytes and never resize to the CSS or thumbnail width.
  if(bytes){
    const sha256=await pictureDigest(bytes);
    if(blocked(sha256))throw Error('重复图片或参考图');
    decoded=await createImageBitmap(new Blob([bytes]));
    if(bytes.byteLength>24 && new DataView(bytes).getUint32(0)===0x89504e47){
      const {width,height}=decoded;
      decoded.close();
      return {width,height,duration:0,ext:'png',buffer:bytes,sha256};
    }
  }
  if(!decoded && (!img || (img.currentSrc||img.src)!==src))throw Error('无法读取图片版本');
  const width=decoded?.width||img.naturalWidth,height=decoded?.height||img.naturalHeight;
  const canvas=document.createElement('canvas');
  try {
    if(Math.min(width,height)<128||width*height>40000000)throw Error('图片尺寸不适用');
    canvas.width=width;canvas.height=height;
    canvas.getContext('2d').drawImage(decoded||img,0,0,width,height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!blob||blob.size>64*1024*1024)throw Error('无法保存图片');
    const buffer=await blob.arrayBuffer(),sha256=await pictureDigest(buffer);
    if(blocked(sha256))throw Error('重复图片或参考图');
    return {width,height,duration:0,ext:'png',buffer,sha256};
  }finally{decoded?.close();canvas.width=canvas.height=0;}
}

async function bestPicture(card,inbox,token){
  const viewer=await pictureViewer(card,token);
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),16000);
  try{
    const direct=pictureSources(card,pictureScope(card));
    const sources=[...(viewer?pictureSources(viewer.img,viewer.scope,true):[]),...direct];
    const seen=new Set();
    const ranked=sources.sort((a,b)=>b.rank-a.rank || Number(b.viewer)-Number(a.viewer) || b.hint-a.hint)
      .filter(e=>!seen.has(e.src)&&seen.add(e.src));
    // Decode all candidates before deciding. Never upscale a thumbnail.
    const list=ranked.slice(0,6);
    const fallback=ranked.find(e=>e.src===(card.currentSrc||card.src));
    if(fallback&&!list.includes(fallback))list.push(fallback);
    let best,error;
    for(const item of list){
      if(token!==state.token||!card.isConnected||controller.signal.aborted)break;
      try{
        const source=item.viewer?viewer.img:card;
        const result=await readPicture(source,item.src,inbox,AbortSignal.any([controller.signal,AbortSignal.timeout(6500)]));
        if(((item.viewer&&viewer.mixed)||inbox.matchedCard===card)&&!smallPreview(result.width,result.height)){
          const ref=inbox.lowPicture?.src===(card.currentSrc||card.src)?inbox.lowPicture.result:
            await readPicture(card,card.currentSrc||card.src,inbox,AbortSignal.timeout(4800));
          if(!await matchesPreview(ref,result)){
            pictureTrace('大图与本轮卡片画面不匹配，已跳过');continue;
          }
          pictureTrace('已核对本轮预览与大图画面 '+result.width+'×'+result.height);
        }
        const area=result.width*result.height;
        if(Math.min(result.width,result.height)<128 || area>40000000)continue;
        if(!best||area>best.width*best.height)best={...result,...item};
      }catch(err){error=err;}
    }
    pictureTrace('已核对 '+list.length+' 个候选，最大可读 '+(best?best.width+'×'+best.height:'无')+
      (viewer?'，来自查看窗口 '+viewerInfo(viewer.root):'，无可用查看窗口')+(error?'；读取错误 '+error.name:''));
    if(!best)throw error||Error('图片尚不可读');
    if(smallPreview(best.width,best.height)){
      throw Error('仅有 '+best.width+'×'+best.height+' 预览，等待高清原图');
    }
    if(viewer && (viewer.seq!==video.actionSeq || !viewer.root.contains(viewer.img)))throw Error('预览发生变化，重新核对');
    if(best.viewer && (video.actionSeq!==viewer.seq || !viewer.root.isConnected || !viewer.img.isConnected ||
       !pictureSources(viewer.img,viewer.scope,true).some(e=>e.src===best.src)))throw Error('图片预览已变化，重新核对');
    if(!best.viewer && !pictureSources(card,pictureScope(card)).some(e=>e.src===best.src))throw Error('图片来源已变化，重新核对');
    best.origin=best.rank===4?'原图或下载链接':best.viewer?'大图预览':best.rank===2?'多尺寸图片':'卡片图片（未提供更大可读版本）';
    return best;
  }finally{
    clearTimeout(timer);
    if(viewer && video.actionSeq===viewer.seq && viewer.img.isConnected && viewer.root.contains(viewer.img))
      await closeVideoViewer(viewer.root,token);
  }
}

async function collectPicture(cards,inbox,token,turn,feedback){
  if(cards.length!==1 || turn.count!==1 || feedback.quota || feedback.failure)return;
  const card=cards[0],proof=turn.proof.get(card);
  // An untagged reply needs a completion notice or a stable final media row.
  const mediaOnly=card.closest(ASSISTANT) && card.closest(MEDIA_SELECTOR+',[data-hatch-image-wrapper]') &&
    !agentStopButton() && !card.closest('[aria-busy="true"]') && !/生成中|正在生成/.test((card.closest(ASSISTANT)?.textContent||''));
  if(!proof || (proof==='原消息范围' && ((!feedback.finished&&!mediaOnly) || turn.hasNextTurn)))return;
  const src=card.currentSrc||card.src;
  if(!src || inbox.indices.has(1) || inbox.used.has(card))return;
  const now=Date.now();
  if(!inbox.picture || inbox.picture.src!==src || inbox.picture.card!==card){
    inbox.picture={src,card,next:now+(feedback.finished?500:1800)};
    return;
  }
  if(now<inbox.picture.next)return;
  inbox.picture.next=now+4000;
  try{
    send('guest:video-progress',{jobId:video.jobId,stage:'checking_media',text:'等待高清原图加载',
      detail:'卡片 '+card.naturalWidth+'×'+card.naturalHeight+'，正在核对大图像素'});
    if(!inbox.keptPreview&&smallPreview(card.naturalWidth,card.naturalHeight)){
      // Snapshot the verified card before opening a viewer which may unmount it.
      try{
        const low=await readPicture(card,src,inbox,AbortSignal.timeout(4500));
        const check=videoTurn(inbox.endMarker,inbox);
        if(token!==state.token)return;
        if(low.buffer.byteLength<=8388608 && smallPreview(low.width,low.height) &&
           check?.count===1&&check.cards.length===1&&check.proof.get(card)===proof&&
           (proof!=='原消息范围'||!check.hasNextTurn)&&check.after===turn.after&&
           card.isConnected&&(card.currentSrc||card.src)===src){
          inbox.lowPicture={src,result:low};
          send('guest:video-preview',{jobId:inbox.jobId,width:low.width,height:low.height,
            sha256:low.sha256,bytes:new Uint8Array(low.buffer)});
          inbox.keptPreview=true;
        }
      }catch{} // A failed cache write must not stop original retrieval.
    }
    if(token!==state.token||!card.isConnected)return;
    const result=await bestPicture(card,inbox,token);
    if(token!==state.token)return;
    const verified=videoTurn(inbox.endMarker,inbox);
    if(!card.isConnected || verified?.count!==1 || verified.cards.length!==1 ||
       verified.proof.get(card)!==proof || (card.currentSrc||card.src)!==src ||
       (proof==='原消息范围' && verified.hasNextTurn)){
      pictureTrace('原图已读取，关闭查看窗口后未能再次确认原卡片');return;
    }
    const latest=readVideoFeedback(verified.after,inbox.endMarker);
    if(latest.failure||latest.quota||(proof==='原消息范围'&&!latest.finished &&
      (verified.after!==turn.after || (!feedback.finished && agentStopButton()))))return;
    inbox.proof=proof;
    const saved=await commitMedia(result,card,1,token,inbox);
    inbox.hashes.add(saved.sha256);
    inbox.used.add(card);
    inbox.indices.add(1);
    inbox.outputs.push(saved);
  }catch(e){
    if(token!==state.token)throw e;
    inbox.retries++;
    inbox.lastReason=e.name==='SecurityError'?'图片暂不允许读取':String(e.message||'图片尚不可读').slice(0,80);
    if(smallPreview(card.naturalWidth,card.naturalHeight)&&inbox.retries>=3&&inbox.lastReason.includes('仅有 '))
      throw new VideoFailure(inbox.lastReason+'，未将缩略图保存为成品','download');
    inbox.picture.next=Date.now()+Math.min(15000,2000*inbox.retries);
  }
}

async function collectReadyCards(cards, inbox, token) {
  const pending = cards.filter((card,i)=>!inbox.oldIndices.has(i+1) && !inbox.used.has(card));
  const preview = activePreview(inbox,pending,token);
  const candidates = [], ranks=new Map(), ready=new Map();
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
    const direct=cardMediaUrls(card,ranks);
    const viewer=preview?.card===card ? preview.viewer : null;
    for (const src of direct) candidates.push({card,src,viewer:null});
    if (viewer) for (const src of cardMediaUrls(viewer,ranks)) candidates.push({card,src,viewer});
    const mayHaveOriginal = !last?.click && !direct.some(url=>ranks.get(url)>0)
      && !!resultTile(card).querySelector('video,button[aria-label*="预览"],button[aria-label*="查看视频"],[data-testid*="preview"]');
    const needsPreview = mayHaveOriginal || !direct.length || direct.every(url=>{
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
    task.observed=true;
    const result=task.result;
    if (result.retry || result.rejected || inbox.hashes.has(result.sha256)) inbox.probes.delete(src);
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
    // Keep one validated winner per card. A fast preview cannot pre-empt a
    // larger rendition, and a second slot stays available for new sources.
    const prev=ready.get(task.card);
    if(!prev){ready.set(task.card,task);continue;}
    const diff=result.width*result.height-prev.result.width*prev.result.height ||
      (ranks.get(src)||0)-(ranks.get(prev.src)||0) || result.buffer.byteLength-prev.result.buffer.byteLength;
    const winner=diff>0?task:prev, loser=diff>0?prev:task;
    ready.set(task.card,winner);
    inbox.probes.delete(loser.src);
    inbox.attempts.set(loser.src,{next:Infinity});
  }
  for(const task of ready.values()){
    const {src,result,card}=task;
    const rank=ranks.get(src)||0,age=now-task.finishedAt;
    // Allow the card to populate its source list. A stalled inline preview
    // never delays a verified original for the entire network timeout.
    const waiting=candidates.some(c=>{
      if(c.card!==card||c.src===src)return false;
      const other=inbox.probes.get(c.src);
      if(!other)return !inbox.attempts.has(c.src) && age<3500;
      if(other.done)return false;
      return age<1600 || ((ranks.get(c.src)||0)>rank && age<12500) ||
        (other.bytes>0 && now-other.lastByte<20000 && age<30000);
    });
    const grace=rank<3 || Math.min(result.width,result.height)<480;
    if(waiting || (grace && age<1700) || (grace && preview?.card===card && !preview.viewer && age<2700))continue;
    if (token!==state.token) throw new VideoFailure('任务已停止','canceled');
    const verified=videoTurn(inbox.endMarker,inbox);
    if (!task.card.isConnected || !verified?.proof.has(task.card) ||
        (task.viewer && (preview?.viewer!==task.viewer || preview.actionSeq!==video.actionSeq)) ||
        !cardMediaUrls(task.viewer||task.card).includes(src)) {
      inbox.probes.delete(src);
      continue;
    }
    inbox.probes.delete(src);
    result.origin=rank===4?'原片或下载链接':rank===3?'高清链接':task.viewer?'本任务预览层':'本任务视频卡片';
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
    for (const src of cardMediaUrls(viewer,ranks)) candidates.push({card,src,viewer});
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
  candidates.sort((a,b)=>Number(inbox.attempts.has(a.src))-Number(inbox.attempts.has(b.src)) ||
    (ranks.get(b.src)||0)-(ranks.get(a.src)||0));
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
        turn.start.parentElement.scrollIntoView({block:inbox.params?.kind==='image'?'end':'center'});
        send('guest:video-progress', {jobId,stage:'located',text:'已定位原任务，正在查收其回复',
          detail: `当前结果卡片 ${turn.cards.length} 个${turn.hasNextTurn ? '，已隔离后续消息' : ''}，回复 ${turn.after?.length || 0} 字`});
      }
    }
    if(retrieveOnly&&turn?.count===1&&inbox.params?.previewKey&&turn.hasNextTurn&&inbox.previewCandidates?.length&&!manualInProgress()){
      inbox.triedPreviews ||= new WeakMap();
      for(const candidate of inbox.previewCandidates){
        const src=candidate.currentSrc||candidate.src;
        if(!src||inbox.triedPreviews.get(candidate)===src)continue;
        inbox.triedPreviews.set(candidate,src);
        try{
          const low=await readPicture(candidate,src,inbox,AbortSignal.timeout(4000));
          if(token!==state.token)throw new VideoFailure('任务已停止','canceled');
          if(low.sha256!==inbox.params.previewKey.sha256||!candidate.isConnected||src!==(candidate.currentSrc||candidate.src))continue;
          inbox.matchedCard=candidate;inbox.matchedSrc=src;inbox.lowPicture={src,result:low};inbox.keptPreview=true;
          pictureTrace('本轮之后有其他对话，已按本地预览文件指纹确认原卡片');
          break;
        }catch(e){if(token!==state.token)throw e;}
      }
      if(inbox.matchedCard&&inbox.previewCandidates.includes(inbox.matchedCard)&&inbox.matchedSrc===(inbox.matchedCard.currentSrc||inbox.matchedCard.src))continue;
    }
    const cards = (turn?.cards || []).filter((card) => !baseline.nodes.has(card));
    const feedback = readVideoFeedback(turn?.after, endMarker);
    if(inbox.params?.kind==='image'&&!feedback.failure&&!feedback.quota &&
        /^(?:图片已生成|已生成图片|图片生成完成)(?:[，。！!：:\s]|$)/m.test(feedback.after))feedback.finished=true;
    // Hydrate lazy attachments just below the end of a long prompt. Only
    // visit the bounded reply rows, never unrelated history or user uploads.
    if(retrieveOnly&&inbox.params?.kind==='image'&&turn?.count===1&&!cards.length&&
       !manualInProgress()&&(!turn.hasNextTurn||inbox.params.previewKey)&&Date.now()>(inbox.nextImageScroll||0)){
      inbox.nextImageScroll=Date.now()+3200;
      const anchor=turn.start.parentElement;
      if(inbox.params.previewKey&&turn.hasNextTurn)pictureTrace('已定位原任务，等待与预览指纹相同的卡片，当前可见图片 '+pictureCards().length+'，可核对候选 '+(inbox.previewCandidates?.length||0));
      const scope=anchor.closest('[data-hatch-thread],[role=log],main')||document.body;
      const rows=[];
      for(const row of scope.querySelectorAll(USER_TURN+','+REPLY)){
        if(row.contains(anchor)||!(anchor.compareDocumentPosition(row)&Node.DOCUMENT_POSITION_FOLLOWING)||row.closest(NO_READ))continue;
        if(row.closest(USER_TURN)||rows.length>=6)break;
        if(!row.parentElement.closest(REPLY)&&!guideFor(row))rows.push(row);
      }
      if(rows.length){
        const row=rows[(inbox.lazyRow||0)%rows.length];inbox.lazyRow=(inbox.lazyRow||0)+1;
        row.scrollIntoView({block:'center'});
        for(const img of row.querySelectorAll('img[loading="lazy"]'))if(!ignoredPicture(img))img.loading='eager';
      }
    }
    const {after,quota,failure} = feedback;
    const sending = SEND_PENDING_RE.test(after);
    const unconfirmedLabel = UNCONFIRMED_RE.test(after);
    const onlyGuide = turn?.guide && !feedback.started && !feedback.finished && !after.trim() && !cards.length;
    const busy = !inbox.isolated && !!agentStopButton();
    if (inbox.params?.kind!=='image' && feedback.limited) inbox.modelLimited = true;
    if (sending || onlyGuide) uncertain = true;
    if (feedback.started && !quota && !failure) acknowledged = true;
    if (feedback.finished) reportedDone = true;
    if (cards.length || inbox.probes?.size || inbox.preview) {
      if (cards.length && !firstCardAt) firstCardAt = Date.now();
      if(inbox.params?.kind==='image')await collectPicture(cards,inbox,token,turn,feedback);
      else await collectReadyCards(cards, inbox, token);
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
      const grace = feedback.resultUnknown || feedback.lateCheck ? 8000 : terminal ? (busy ? 3500 : 1500) : 30000;
      const checkingVideo = (terminal || feedback.resultUnknown) &&
        (moving || (probing && now-errorSince < (feedback.resultUnknown || feedback.lateCheck ? 30000 : 8000)));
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
      if(inbox.params?.kind==='image'){
        stage='checking_media';
        text=inbox.lastReason?'等待可读原图：'+inbox.lastReason:'已发现图片，正在核对任务归属和原图';
      }else [stage,text]=describeMedia(inbox,now-firstCardAt,cards,video.autoMode);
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

  const baseline = { endMarker, nodes: new Set(video.image?pictureCards():videoCards()) };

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

// "group/sidebar-wrapper" is the entire Muse layout, not a sidebar. Only
// skip that structural wrapper; still reject any enclosing real sidebar.
function outsideRoom(el){
  for(let node=el.closest(SIDE_PANEL);node;node=node.parentElement?.closest(SIDE_PANEL)){
    if(!node.classList.contains('group/sidebar-wrapper')||node.matches('[data-testid*="sidebar" i],[role="complementary"]'))return true;
  }
  return false;
}
// Soft wrapping, zero-width separators and markdown rendering can split a
// control label. Never normalize actual chat text or infer an ACK from prose.
function roomLabel(s){
  return String(s||'').replace(/[\s\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu,'')
    .replace(/(?:【|\[|［)(创作对话|对话正文结束|对话回复|对话结束确认)[·:：]([a-fA-F0-9-]{36})(?:】|\]|］)/gu,
      (_,label,key)=>'【'+label+'·'+key.toLowerCase()+'】');
}
function ownedRoomMessage(el,start,end){
  const text=roomLabel(el.textContent),i=text.indexOf(start);
  return i>=0&&text.indexOf(end,i+start.length)>i;
}
function roomMessage(id,turn){
  if(!roomKeys(id,turn))return null;
  const start='【创作对话·'+id+'】',end='【对话正文结束·'+turn+'】';
  const rows=[...document.querySelectorAll(USER_TURN+','+BUBBLE)].filter(el=>
    !outsideRoom(el)&&!el.closest(NO_READ+','+ASSISTANT+',[contenteditable=true]')&&
    !el.querySelector(QUOTE)&&isVisible(el)&&!guideFor(el)&&
    ownedRoomMessage(el,start,end));
  const found=rows.filter(r=>!rows.some(v=>r!==v&&r.contains(v)));
  return found.length===1?found[0]:null;
}

async function handleLocateMarker(payload) {
  const jobId = String((payload && payload.jobId) || '');
  const marker = String((payload && payload.marker) || '').trim();
  if (!marker) {
    send('guest:locate-result', { jobId, ok: false, error: '缺少任务标记' });
    return;
  }
  for (let attempt = 0; attempt < 16; attempt++) {
    const roomTarget=payload.room?roomMessage(payload.room,payload.turn):null;
    const node = payload.room ? roomTarget : (/^m-[a-z0-9]+$/i.test(marker) && videoTurn(`【最高指令结束·${marker}】`)?.start)
      || findLocateMarkerNode(marker);
    if (node) {
      const target = roomTarget || locateTargetForNode(node) || node.parentElement;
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
  video.image = payload?.params?.kind==='image';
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

// An untagged reply must be in the one bounded exchange after the exact
// submitted turn. Explicit links/tags win; do not adopt arbitrary page text.
let chatWatch;
function bubbleSide(row,anchor){
  if(row.closest(USER_TURN))return 'out';
  if(row.closest(ASSISTANT))return 'in';
  if(!row.matches(BUBBLE))return '';
  const sent=anchor.closest(BUBBLE)||anchor.querySelector(BUBBLE)||anchor;
  const a=sent.getBoundingClientRect(),b=row.getBoundingClientRect();
  const mine=getComputedStyle(sent).backgroundColor,other=getComputedStyle(row).backgroundColor;
  const colored=mine!=='transparent'&&!mine.endsWith(', 0)');
  if((colored&&mine===other)||Math.abs(b.right-a.right)<5&&b.left>=a.left-4)return 'out';
  if((colored&&mine!==other&&b.left<a.left-8)||b.right<a.right-24&&b.left<a.left-8)return 'in';
  return '';
}
const ROOM_FILES='a[download][href],[data-file-url],[data-download-url],'+
  ['pdf','zip','docx','xlsx','pptx','csv','txt','md','srt','mp4','webm','mp3','wav'].map(ext=>'a[href$=".'+ext+'" i]').join(',');
// Actual reply attachments can have attachment ids too. Ignore the composer
// and user turns, not an incoming document just because it carries such an id.
const ROOM_IGNORE=NO_READ.replace(',[data-hatch-attachment],[data-attachment-id]','');
const ROOM_CARDS=MEDIA_SELECTOR+','+CARD_SELECTOR+',[data-video-url],'+ROOM_FILES;
const cleanRoomText=s=>s.replace(/\r\n?/g,'\n').replace(/[\u200b\ufeff]/g,'')
  .replace(/\n(?:[ \t\u00a0]*\n){2,}/g,'\n\n').replace(/^\s*\n|\s+$/g,'');
function roomAttachments(row){
  const result=[];
  const inside=sel=>[...(row.matches(sel)?[row]:[]),...row.querySelectorAll(sel)];
  const items=inside('video,audio,img,'+ROOM_CARDS);
  if(!items.length)return [];
  const videos=new Set(videoCards().filter(el=>row.contains(el)));
  for(const el of items){
    if(!isVisible(el)||el.closest(ROOM_IGNORE+','+USER_TURN)||guideFor(el))continue;
    if(result.some(m=>m.part.contains(el)))continue;
    const card=el.matches(MEDIA_SELECTOR+','+CARD_SELECTOR+',video,[data-video-url]');
    if(card&&[...videos].some(c=>c===el||el.contains(c))){
      const part=[...videos].find(c=>el.contains(c));
      const ranks=new Map(),sources=cardMediaUrls(part,ranks).sort((a,b)=>ranks.get(b)-ranks.get(a));
      result.push({kind:'video',part,src:sources[0]||'',sources});continue;
    }
    if(el.matches('video[loop]'))continue;
    if(el.matches('img')){
      if(Math.min(el.naturalWidth,el.naturalHeight)<64||/emoji|avatar|sticker|loading|头像|表情/i.test(el.alt||'')||
        el.closest(CARD_SELECTOR)||[...videos].some(c=>c.contains(el)))continue;
      const r=el.getBoundingClientRect();if(Math.max(r.width,r.height)<48)continue;
    }
    let kind=el.localName,src=el.currentSrc||el.src||el.querySelector('source[src]')?.src;
    if(el.matches(ROOM_FILES)){
      src=el.getAttribute('data-file-url')||el.getAttribute('data-download-url')||el.href;
      kind='file';
    }else if(!['video','audio','img'].includes(kind))continue;
    if(src)result.push({kind,part:el,src,sources:[src]});
  }
  return result;
}
function pairedMessages(ctx){
  const first=roomMessage(ctx.id,ctx.turn);
  if(!first)return null;
  const anchor=first.closest(USER_TURN)||first;
  const thread='[data-hatch-thread],[data-testid="hatch-thread"],[role="log"],main';
  const root=anchor.closest(thread)||document.body;
  const bound=(el,keys)=>attrOf(el.closest(attrSelector(keys)),keys);
  const mid=bound(anchor,MESSAGE_ID)||bound(first,MESSAGE_ID);
  const rows=[],selector=USER_TURN+','+REPLY+','+ROOM_CARDS;
  let stopped=false,blocked=false;
  for(const row of root.querySelectorAll(selector)){
    if(anchor.contains(row)||row.contains(anchor)||!(anchor.compareDocumentPosition(row)&Node.DOCUMENT_POSITION_FOLLOWING))continue;
    if(row.closest(ROOM_IGNORE)||!isVisible(row)||(row.closest(thread)||document.body)!==root)continue;
    if(outsideRoom(row))continue;
    if(row.closest(USER_TURN)){stopped=true;break;}
    if(row.parentElement.closest(REPLY)||row.parentElement.closest(ROOM_CARDS))continue;
    if(guideFor(row)||row.closest('[role=alert],[role=status],[data-system-message],[data-message-role=system],[data-testid*="notification" i]'))continue;
    const parent=bound(row,REPLY_TO);
    if(parent&&(!mid||parent!==mid)){blocked=true;continue;}
    if(row.querySelector(USER_TURN+','+QUOTE+','+OVERLAY+',[data-hatch-composer-chrome],nav,aside'))continue;
    // Prefer the actual message body over a wrapper with timestamps/actions.
    const bodies=row.matches(ASSISTANT)?[...row.querySelectorAll(BUBBLE)].filter(isVisible):[];
    const body=bodies.length===1?bodies[0]:row;
    const innerTarget=bound(body,REPLY_TO);
    if(innerTarget&&innerTarget!==mid){blocked=true;continue;}
    const copy=body.cloneNode(true);
    copy.querySelectorAll('header,[role=toolbar],time,[data-testid*="avatar" i],button,[role=button],svg,script,style,[hidden],[aria-hidden=true]').forEach(e=>e.remove());
    copy.querySelectorAll('br').forEach(e=>e.replaceWith('\n'));
    // Children first: nested markdown containers must not each append a blank line.
    for(const el of [...copy.querySelectorAll('p,div,li,pre,h1,h2,h3,h4,ol,ul')].reverse()){
      if(el.matches('li'))el.prepend('• ');
      if(el.nextSibling&&el.textContent.trim()&&!el.textContent.endsWith('\n'))el.append('\n');
    }
    let text=cleanRoomText(copy.textContent);
    if(ctx.ending){
      if(roomLabel(text).replace(/[。.!！]$/u,'')===ctx.header&&bubbleSide(row,anchor)==='in'&&row.matches(REPLY))
        rows.push({row,text:ctx.header,parts:[],emphasis:[],strong:true});
      continue;
    }
    const header=text.trimStart().startsWith(ctx.header);
    const strong=header||!!(mid&&mid===parent);
    if(header)text=cleanRoomText(text.trimStart().slice(ctx.header.length).replace(/^[ \t]*\n?/,''));
    if(/【(?:创作对话|对话正文结束|最高指令|本轮用户消息)/.test(text)){stopped=true;break;}
    if(/【(?:对话回复|对话结束确认|任务结果)·/.test(text)){blocked=true;continue;}
    const standalone=!row.matches(REPLY);
    if(!strong){
      let side=bubbleSide(row,anchor);
      if(standalone&&!side){
        // Muse often emits a media-only tile as a sibling of the completion text.
        const a=first.getBoundingClientRect(),b=row.getBoundingClientRect();
        if(b.left<a.left-8&&b.right<a.right-10)side='in';
        else if(b.left>=a.left&&Math.abs(b.right-a.right)<8)side='out';
      }
      if(side==='out'){stopped=true;break;}
      if(!side){blocked=true;continue;}
      if(blocked||/^(?:通知|无关通知|系统消息|推广|正在输入|生成中[｜|]|已完成[｜|]|额度不足[｜|]|生成失败[｜|])/i.test(text.trim()))continue;
    }
    const parts=roomAttachments(row);
    if(standalone)text='';
    if(!text.trim()&&!parts.length)continue;
    const emphasis=[...copy.querySelectorAll('strong,b,h1,h2,h3,h4')].map(n=>n.textContent.trim())
      .filter(v=>v&&v.length<=400&&text.includes(v)).slice(0,100);
    if(strong)blocked=false;
    rows.push({row,text,parts,emphasis,strong});
  }
  const compact=v=>String(v||'').normalize('NFKC').replace(/[\s•*_#`~]/g,'');
  // A reply can span multiple bubbles, including attachment-only siblings. An
  // explicit link or a restored prefix can establish the first reply; never
  // cross the next outgoing message, a different task marker or reply target.
  const lead=rows.findIndex(r=>r.strong),prefix=compact(ctx.prefix).slice(0,100);
  let begin=lead>=0?lead:0;
  if(prefix){
    const match=rows.findIndex(r=>compact(r.text).startsWith(prefix));
    if(match>=0)begin=match;
    else if(lead<0)return null;
  }
  const chosen=rows.slice(begin);
  if(!ctx.prefix&&compact(chosen[0]?.text).length>=70)ctx.prefix=chosen[0].text.slice(0,180);
  const answers=[],media=[],emphasis=[];
  for(const {row,text,parts,emphasis:bold} of chosen){
    for(const m of parts)media.push({...m,index:answers.length,row});
    answers.push(text);emphasis.push(bold);
  }
  return {answers,media,stopped,emphasis,fallback:lead<0};
}

const roomMime={
  'video/mp4':'mp4','video/quicktime':'mov','video/webm':'webm','image/jpeg':'jpg','image/png':'png',
  'image/gif':'gif','image/webp':'webp','image/avif':'avif','audio/mpeg':'mp3','audio/mp4':'m4a',
  'audio/aac':'aac','audio/ogg':'ogg','audio/flac':'flac','audio/wav':'wav','audio/x-wav':'wav',
  'application/pdf':'pdf','application/zip':'zip','text/plain':'txt','text/csv':'csv','application/json':'json'
};
async function streamRoomFile(ctx,m,src,valid){
  const url=new URL(src,location.href),limit=512*1048576;
  if(!['https:','blob:','data:'].includes(url.protocol)||!valid())return;
  const ctrl=new AbortController();
  ctx.transfer=ctrl;
  let key,timer;
  const arm=()=>{clearTimeout(timer);timer=setTimeout(()=>ctrl.abort(),30000);};
  const call=(op,args)=>ipcRenderer.invoke('room:chunk',op,args);
  try{
    arm();
    const r=await fetch(url,{credentials:'same-origin',signal:ctrl.signal,cache:'no-store'});
    const type=(r.headers.get('content-type')||'').split(';')[0].toLowerCase().trim();
    const hint=(m.part.getAttribute('download')||m.part.innerText||url.pathname).trim().match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
    const ext=roomMime[type]||((!type||/octet-stream|officedocument/.test(type))&&(hint||(m.kind==='video'?'mp4':'')));
    const total=r.headers.get('content-encoding')?0:Number(r.headers.get('content-length'))||0;
    const range=r.headers.get('content-range')?.match(/^bytes 0-(\d+)\/(\d+)$/i);
    if(!r.ok||r.status===202||!r.body||total>limit||!ext||!valid()||
       (r.status===206&&(!range||Number(range[1])+1!==Number(range[2]))))return;
    if(m.kind!=='file'&&!({img:/^(png|webp|gif|jpg|avif)$/,video:/^(mp4|webm|mov)$/,audio:/^(mp3|m4a|wav|aac|ogg|flac)$/})[m.kind]?.test(ext))return;
    key=await call('begin',{ext,size:total});if(!key)return;
    const reader=r.body.getReader(),buffer=new Uint8Array(512*1024);
    let size=0,n=0;
    async function flush(){
      const written=await call('append',{key,offset:size,block:buffer.slice(0,n).buffer});
      if(written!==size+n)throw Error('本地暂存失败');
      size=written;n=0;
    }
    while(valid()){
      arm();
      const {done,value}=await reader.read();
      if(done){
        if(n)await flush();
        if(!valid()||!size||(total&&total!==size))return;
        const result=await call('finish',{key});key=null;return result;
      }
      if(size+n+value.length>limit)return;
      for(let i=0;i<value.length;){
        const step=Math.min(value.length-i,buffer.length-n);
        buffer.set(value.subarray(i,i+step),n);i+=step;n+=step;
        if(n===buffer.length)await flush();
      }
    }
  }finally{
    clearTimeout(timer);ctrl.abort();
    if(ctx.transfer===ctrl)ctx.transfer=null;
    if(key)await call('abort',{key}).catch(()=>{});
  }
}

// A fresh read-only page may open at an old scroll offset. First give
// the newest messages a chance to mount, then search older pages. Do not
// scroll a page the user opened or interacted with.
function roomHistoryStep(ctx){
  if(roomNative||roomAction||ctx.page)return;
  if(!ctx.atTail){
    const row=[...document.querySelectorAll(USER_TURN+','+REPLY)].reverse().find(r=>
      !outsideRoom(r)&&!r.closest(ROOM_IGNORE)&&isVisible(r));
    if(!row)return;
    ctx.atTail=true;
    for(let node=row.parentElement;node;node=node.parentElement){
      if(node.scrollHeight>node.clientHeight+8&&node.clientHeight>=100&&
          (/auto|scroll|overlay/.test(getComputedStyle(node).overflowY)||node===document.scrollingElement)){
        const top=getComputedStyle(node).flexDirection==='column-reverse'?0:node.scrollHeight;
        node.scrollTo({top,behavior:'instant'});break;
      }
    }
  }else previousMessagePage();
}
let roomNative=false,roomAction=0;
ipcRenderer.on('host:room-visible',(_,flag)=>{roomNative=!!flag;if(flag)roomAction++;});
for(const type of ['pointerdown','keydown','wheel'])document.addEventListener(type,e=>{
  if(e.isTrusted)roomAction++;
},{capture:true,passive:true});
function roomPairKey(pair){
  return pair?JSON.stringify([pair.answers,pair.emphasis,pair.media.map(m=>[m.index,m.kind,m.src])]):'';
}
async function roomParts(ctx,pair){
  const parts=[];
  for(const m of pair.media.slice(0,12)){
    const index=m.index,token=m.src||m.part,part=m.part;
    if(ctx!==chatWatch)break;
    const still=()=>ctx===chatWatch&&part.isConnected&&m.row.contains(part);
    let saved=ctx.cache.get(token);
    const identity=m.src||attrOf(part.closest(attrSelector(MESSAGE_ID)),MESSAGE_ID)||part.getAttribute('data-hatch-thread-media');
    const ref=identity?await pictureDigest(new TextEncoder().encode([ctx.id,ctx.turn,index,parts.length,m.kind,identity].join('/'))):'';
    if(!saved&&ref&&ctx.existing.some(o=>o.ref===ref&&o.index===index)){
      const prev=ctx.existing.find(o=>o.ref===ref&&o.index===index);
      if(await ipcRenderer.invoke('room:chunk','exists',{file:prev.file,size:prev.size}).catch(()=>false))saved=prev;
    }
    const read=async(sources,valid)=>{
      for(const src of sources.slice(0,5)){
        if(!valid()||saved)break;
        try{saved=await streamRoomFile(ctx,m,src,valid);}catch{}
      }
    };
    await read(m.sources,still);
    // A lazy Muse card may have only a poster. Inspect only its own newly
    // mounted viewer. Never operate the user's native page or select an old player.
    if(!saved&&still()&&m.kind==='video'&&!ctx.probe&&!roomNative&&!overlayPlayers().length&&
        part.matches(CARD_SELECTOR+','+MEDIA_SELECTOR)&&!document.querySelector('dialog[open]')){
      const seq=roomAction,trigger=previewTrigger(part,ctx.retries),before=new Set(overlayPlayers());
      let viewer;
      if(trigger&&roomPairKey(pairedMessages(ctx))===roomPairKey(pair)){
        try{
          clickEl(trigger);
          const until=Date.now()+14000;
          const valid=()=>still()&&!roomNative&&seq===roomAction;
          while(valid()&&Date.now()<until&&!saved){
            await sleep(320);
            if(!valid())break;
            viewer=viewer||newViewer(before);
            if(!viewer)continue;
            if(!viewer.isConnected||viewer.querySelectorAll('video').length>1)break;
            const sources=cardMediaUrls(viewer);
            if(!sources.length)continue;
            await read(sources,()=>valid()&&viewer.isConnected&&overlayPlayers().includes(viewer));
            break;
          }
        }finally{
          if(viewer?.isConnected&&!roomNative&&seq===roomAction&&ctx===chatWatch)
            await closeVideoViewer(viewer,state.token).catch(()=>{});
        }
      }
    }
    if(saved){
      ctx.cache.set(token,saved);
      parts.push({index,...saved,ref});
    }else parts.push({index,kind:m.kind,pending:true});
  }
  return parts;
}

// A transfer belongs to one webview + dialog + turn. Never send paths to the page.
const roomOrigin=()=>['https://muse.ai','https://www.muse.ai'].includes(location.origin);
const roomKeys=(id,turn)=>[id,turn].every(k=>typeof k==='string'&&/^[a-f0-9-]{36}$/.test(k));
let roomTransfer;
ipcRenderer.on('host:room-file',(_,data)=>{
  const {id,turn,index,offset,chunk}=data||{};
  if(!roomOrigin()||!roomKeys(id,turn)||!Number.isSafeInteger(index)||index<0||
    !(chunk instanceof ArrayBuffer)||chunk.byteLength>1048576||!chunk.byteLength)return;
  if(roomTransfer?.turn!==turn||roomTransfer.id!==id)roomTransfer={turn,id,parts:new Map(),size:0};
  const transfer=roomTransfer, file=transfer.parts.get(index)||{size:0,blocks:[]};
  if(offset!==file.size||transfer.size+chunk.byteLength>256*1048576){roomTransfer=null;return;}
  transfer.size+=chunk.byteLength;
  file.size+=chunk.byteLength;
  file.blocks.push(chunk);
  transfer.parts.set(index,file);
});
function roomFiles({id,turn,files=[]}){
  const transfer=roomTransfer;roomTransfer=null;
  return files.map((f,i)=>{
    const part=transfer?.turn===turn&&transfer.id===id?transfer.parts.get(i):null;
    if(!f.name||/[\/\\\0]/.test(f.name)||(part?.size||0)!==f.size)throw Error('附件传输不完整，请重新选择文件');
    return new File(part?.blocks||[],f.name,{type:f.type,lastModified:f.lastModified});
  });
}
function roomEditor(){
  const scope='[data-hatch-composer-chrome],[data-testid*="composer" i]:not(textarea):not([contenteditable]):not([role=textbox]),[data-hatch-composer],form';
  const editors=[];
  for(const input of document.querySelectorAll('textarea,[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"],[role=textbox]')){
    if(!isVisible(input)||!isEnabled(input)||input.readOnly||input.getAttribute('aria-readonly')==='true'||
        input.closest('aside,nav,[role=search],[inert],[aria-hidden=true],'+USER_TURN+','+REPLY)||
        (!input.matches('textarea')&&(!input.isContentEditable||input.parentElement.isContentEditable)))continue;
    const hint=['aria-label','placeholder','data-placeholder','data-testid'].map(k=>input.getAttribute(k)).join(' ');
    if(/搜索|查找|search|rename|重命名/i.test(hint))continue;
    let root=input.parentElement.closest(scope);
    if(!root?.matches('[data-hatch-composer-chrome],[data-hatch-composer]')&&
        !/消息|訊息|message|ask muse|询问|发给|メッセージ|composer|给 muse/i.test(hint)&&
        !root?.matches('[data-testid*="composer" i]'))continue;
    root=input.closest('[data-hatch-composer-chrome]')||root;
    if(!root){
      root=input.parentElement;
      for(let i=0;i<3&&root.parentElement&&!root.matches('main,body')&&!root.querySelector('button,[role=button]');i++)root=root.parentElement;
    }
    if(!root.matches('body,html')&&!root.querySelector('input[type=password]'))editors.push({input,root});
  }
  return editors.length===1?editors[0]:null;
}
function roomButton(root){
  const eligible=[...root.querySelectorAll('button,[role=button],input[type=submit]')].filter(b=>{
    if(!isVisible(b)||!isEnabled(b)||b.closest('[aria-disabled=true],[inert],'+REPLY+','+USER_TURN)||
       b.matches(':disabled')||getComputedStyle(b).pointerEvents==='none')return false;
    const key=[b.dataset.testid,b.getAttribute('data-pel-click')].join(' ');
    if(/cancel|stop|resend|retry|voice/i.test(key))return false;
    return /composer[-_].*send|chat_send_(?:message|click)|send-message-button/i.test(key)||
       [b.getAttribute('aria-label'),b.title,b.innerText,b.value].some(label=>
        /^(?:发送(?:消息)?|發送(?:訊息)?|傳送|send(?: message)?|送信|メッセージを送信)(?:\s*[(（].+)?$/i.test((label||'').trim()));
  });
  return eligible.length===1?eligible[0]:null;
}
const roomValue=input=>(input.matches('textarea')?input.value:input.innerText||input.textContent||'').replace(/\r\n?/g,'\n');
function roomWrite(input,message){
  if(input.matches('textarea'))return setInputValue(input,message);
  input.focus({preventScroll:true});
  if(roomValue(input).trim())return;
  const selection=getSelection();
  selection.selectAllChildren(input);
  if(!document.execCommand('insertText',false,message)&&!roomValue(input).trim()){
    input.textContent=message;
    input.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:message,bubbles:true,composed:true}));
  }
}
function roomCount(root){
  const count=selector=>[...root.querySelectorAll(selector)].filter(isVisible).length;
  return Math.max(count('[data-pel-click="chat_remove_attachment_click"],button[aria-label="移除附件"],button[aria-label="Remove attachment" i],button[aria-label="移除"]'),
    count('[data-hatch-attachment],[data-attachment-id],[data-testid="attachment-preview"]'));
}
function roomUpload(root,input,files){
  const dt=new DataTransfer();
  files.forEach(f=>dt.items.add(f));
  const pickers=[...root.querySelectorAll('input[type=file]:not(:disabled)')];
  const matches=pickers.filter(p=>(files.length===1||p.multiple)&&files.every(f=>!p.accept||p.accept.split(',').some(token=>{
    const accept=token.trim().toLowerCase();
    return accept==='*/*'||accept==='*'||(accept.startsWith('.')?f.name.toLowerCase().endsWith(accept):
      accept.endsWith('/*')?f.type.startsWith(accept.slice(0,-1)):f.type===accept);
  })));
  if(matches.length){
    const picker=matches[0];
    picker.files=dt.files;
    picker.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
    picker.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
  }else{
    // Sites with an on-demand picker expose the same action through the drop zone.
    for(const type of ['dragenter','dragover','drop'])input.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,composed:true,dataTransfer:dt}));
  }
}
// A user may explicitly confirm the currently visible native page for an
// end-only request. Pin it to this document, original account guest and
// last outgoing row. A reload or navigation cannot replay this permission.
function roomPageAnchor(){
  return [...document.querySelectorAll(USER_TURN+','+BUBBLE)].reverse().find(row=>
    !outsideRoom(row)&&!row.closest(NO_READ+','+ASSISTANT)&&isVisible(row))||null;
}
function currentRoomPage(ctx){
  const p=ctx.page;
  return !!p&&roomNative&&p.href===location.href&&p.action===roomAction&&p.anchor===roomPageAnchor()&&
    p.anchor?.isConnected&&p.text===p.anchor.textContent&&Date.now()-p.at<30000;
}
ipcRenderer.on('host:room-check-page',(_,v)=>{
  const prev=chatWatch;
  if(!roomNative||!prev?.ending||prev.id!==v?.id||prev.turn!==v?.turn||!roomKeys(v.id,v.key))return;
  const anchor=roomPageAnchor();
  prev.pageCheck=anchor&&roomEditor()&&!roomMessage(prev.id,prev.turn)?
    {anchor,text:anchor.textContent,action:roomAction,href:location.href,key:v.key,at:Date.now()}:null;
  send('guest:room',{id:prev.id,turn:prev.turn,pageChecked:v.key,ok:!!prev.pageCheck});
});
async function submitRoom(ctx,message,files,report){
  const start=Date.now();
  let reason='未找到可用的输入框，请在原界面检查登录或弹窗',notice='',last,readyAt=0,uploadAt=0,writes=0,clicked=false;
  const tell=text=>{if(text!==notice){notice=text;report({notice});}};
  const edited=e=>{if(e.isTrusted&&e.target.closest?.('textarea,[contenteditable],input[type=file]'))ctx.manual=true;};
  document.addEventListener('beforeinput',edited,true);
  document.addEventListener('change',edited,true);
  try{
    while(ctx===chatWatch&&Date.now()-(uploadAt||start)<(uploadAt?90000:45000)){
      if(pairedMessages(ctx))return true;
      if(ctx.manual)throw Error('检测到原界面正在编辑，已停止自动发送');
      if(ctx.page&&!currentRoomPage(ctx))throw Error('原界面已改变，请重新核对');
      if(ctx.ending&&ctx.parent&&!ctx.page){
        if(!roomMessage(ctx.id,ctx.parent)){
          if(!roomNative&&(!ctx.searched||Date.now()-ctx.searched>1000)){ctx.searched=Date.now();roomHistoryStep(ctx);}
          reason='未定位本组原消息，请在原界面找到本组后重试';
          tell('正在定位本组原消息…');await sleep(240);continue;
        }
      }
      const editor=roomEditor();
      if(!editor||agentStopButton()){
        last=null;
        if(!editor&&['login','picker'].includes(modeNow()))throw Error('请先在原界面完成登录');
        if(!editor)reason='未找到可用的输入框，请在原界面检查登录或弹窗';
        else reason='Muse 仍在回复上一条消息，未打断';
        tell(editor?'等待上一条回复结束…':'正在等待 Muse 加载输入框…');
      }else{
        const {input,root}=editor, now=Date.now(), draft=roomValue(input), count=roomCount(root);
        const same=draft.trimEnd()===message.trimEnd();
        reason='输入框未稳定，消息没有发送';
        if(draft.trim()&&!same)throw Error('原界面有其他草稿，未覆盖');
        if((!uploadAt&&count)||count>files.length)throw Error('原界面有其他附件，请先核对');
        if(input!==last){last=input;readyAt=now;}
        const busy=[...root.querySelectorAll('[role=progressbar],[aria-busy=true],[data-uploading=true]')].some(isVisible);
        if(busy&&!uploadAt)tell('正在等待输入区加载完成…');
        if(uploadAt&&[...root.querySelectorAll('[data-upload-error],[data-upload-status=error],[data-upload-status=failed]')].some(isVisible))
          throw Error('Muse 未接收附件，请在原界面检查大小或格式');
        if(uploadAt&&(count!==files.length||busy)){
          reason='附件未就绪（'+count+'/'+files.length+'），请在原界面检查格式和上传状态';
          tell('正在核对附件 '+count+' / '+files.length+'…');
          if([...root.querySelectorAll('[role=alert],[data-upload-error]')].some(isVisible)||(!count&&now-uploadAt>12500&&!busy))throw Error(reason);
          readyAt=now;
        }else if(now-readyAt>=450&&!busy){
          if(files.length&&!uploadAt){
            tell('正在上传 '+files.length+' 个附件…');uploadAt=now;readyAt=now;
            roomUpload(root,input,files);
          }else if(!same){
            if(writes>=3)throw Error('输入框被页面重置，请打开原界面检查');
            tell('正在填写并核对消息…');writes++;readyAt=now;
            // Only restore an empty editor before the first click, never resubmit.
            document.removeEventListener('beforeinput',edited,true);
            try{roomWrite(input,message);}finally{document.addEventListener('beforeinput',edited,true);}
          }else{
            reason='消息已填入，但发送按钮不可用，请检查原界面';
            const button=roomButton(root);
            if(button){
              clicked=true;button.click();return true;
            }
            tell('等待 Muse 启用发送按钮…');
          }
        }
      }
      await sleep(160);
    }
    throw Error(reason);
  }catch(err){
    if(clicked)return true;
    if(ctx===chatWatch){
      const visibleEditor=roomEditor();
      // Do not leave the internal wrapper in the user's native draft after
      // a pre-click failure. Never touch a changed draft or pending upload.
      if(writes&&!ctx.manual&&!uploadAt&&(!ctx.page||ctx.page.href===location.href)&&visibleEditor?.input.matches('textarea')&&
          roomValue(visibleEditor.input)===message)setInputValue(visibleEditor.input,'');
      report({unsent:err.message||'输入框或附件未就绪，请打开原界面查看'});
    }
    return false;
  }finally{
    document.removeEventListener('beforeinput',edited,true);
    document.removeEventListener('change',edited,true);
  }
}

// Preflight only; no files, text or click permission have been transferred.
ipcRenderer.on('host:room-prepare',(_,v)=>{
  if(!roomOrigin()||!roomKeys(v?.id,v?.turn)||chatWatch||!Number.isSafeInteger(v.epoch))return;
  const {id,turn,epoch}=v,started=Date.now();
  const check=()=>{
    if(chatWatch||!roomOrigin())return;
    const elapsed=Date.now()-started;
    const ready=!!roomEditor()||['login','picker'].includes(modeNow());
    if(!ready&&elapsed<11000)return setTimeout(check,250);
    const stalled=!ready&&emptyMuseShell();
    send('guest:room',{id,turn,prepared:true,epoch,stalled});
  };
  check();
});

ipcRenderer.on('host:room',async(_,payload)=>{
  if(!roomOrigin())return;
  const {id,turn,text}=payload||{};
  if(!roomKeys(id,turn)||payload.probe&&(text!==null||payload.files?.length||payload.pageKey))return;
  if(chatWatch?.turn===turn&&typeof text==='string')return;
  const before=chatWatch;
  before?.transfer?.abort();
  const ctx=chatWatch={id,turn,prefix:typeof text==='string'?'':String(payload.prefix||'').slice(0,180),start:'【创作对话·'+id+'】',end:'【对话正文结束·'+turn+'】',header:'【对话回复·'+turn+'】'};
  ctx.cache=new Map();ctx.retries=0;ctx.probe=!!payload.probe;
  ctx.existing=Array.isArray(payload.existing)?payload.existing:[];
  if(payload.ending===true){
    if((payload.parent&&!roomKeys(id,payload.parent))||payload.files?.length)return;
    ctx.ending=true;ctx.parent=payload.parent;ctx.header='【对话结束确认·'+turn+'】';
  }
  const report=data=>{if(ctx===chatWatch)send('guest:room',{id,turn,...data});};
  if(payload.pageKey){
    if(ctx.ending&&before?.ending&&before.id===id&&before.pageCheck?.key===payload.pageKey)ctx.page=before.pageCheck;
    if(!currentRoomPage(ctx)){
      report({unsent:'页面已变更或确认超时，未发送结束消息',checked:true});
      return;
    }
  }
  if(typeof text==='string'&&(text.trim()||payload.files?.length)){
    const message=ctx.ending?[ctx.start,
      '用户现在结束本组创作对话。仅关闭上述编号的上下文；如本组不存在，只确认该编号已结束。不要执行原任务，不影响其他对话，不取消已提交的生成。',
      '请仅回复下面这一行确认结束，不要添加其他内容：',ctx.header,ctx.end].join('\n'):
      [ctx.start,'仅处理本组对话，不引用其他会话，不代为切换或释放账号。',
      '本轮每次回复（含进度、最终答复）首行都写 '+ctx.header+'，下一行起正常回答。文件请紧跟本轮回复发出。','【本轮用户消息】',text,ctx.end].join('\n').replace(/\r\n?/g,'\n');
    let files;
    try{files=roomFiles(payload);}catch(e){return report({unsent:e.message});}
    const clicked=await submitRoom(ctx,message,files,report);
    if(ctx!==chatWatch||(!clicked&&!ctx.ending))return;
    files=null;
    if(clicked)report({notice:ctx.ending?'正在确认结束消息是否送达…':'已点击发送，正在确认本轮消息…',checked:true});
    else ctx.notSent=true;
  }
  let key='',changed=0,notice='',stable='',nextTry=0;
  const start=Date.now();
  while(ctx===chatWatch){
    let pair;
    try{pair=pairedMessages(ctx);}
    catch{
      if(!ctx.readError){ctx.readError=true;report({checked:true,notice:'消息区正在更新，正在重新读取…'});}
      await sleep(800);continue;
    }
    const now=Date.now();
    // Only page back in our own background view when recovering history.
    if(!pair&&!stable&&(ctx.ending||text===null)&&!roomNative&&!roomAction&&
       now-start>850&&now-start<24000&&now-(ctx.scrolled||0)>1300){
      ctx.scrolled=now;roomHistoryStep(ctx);
    }
    if(ctx.ending){
      // The same receipt may be mounted twice while swapping a streaming row.
      const exact=pair?.answers.length>0&&pair.answers.every(a=>a===ctx.header)&&!pair.fallback;
      if(!exact)changed=0;
      else if(!changed)changed=now;
      // A global stop button may outlive the acknowledgement. A precise
      // matching receipt must still remain unchanged for a longer interval.
      else if(now-changed>=(!pair.stopped&&agentStopButton()?4200:1200)){report({endAck:ctx.header});break;}
      // Never infer delivery from a click or from a generic "已结束".
      // Distinguish the original, the outbound close and its bound receipt.
      const parent=ctx.parent&&roomMessage(id,ctx.parent);
      if(pair)ctx.seenClose=true;
      const locating=now-start<6500&&!ctx.notSent;
      const phase=pair?'receipt':ctx.seenClose?'lost':parent?'no-request':locating?'locating':'missing';
      const retry=phase==='missing'||(phase==='no-request'&&!locating)||phase==='lost'||(phase==='receipt'&&now-start>24000);
      const status=phase==='receipt'?(retry?'已找到结束消息，暂未收到匹配回执':'等待 Muse 确认结束…'):
        phase==='missing'?'本页未找到本组原消息或结束请求，请先核对原界面':
        phase==='lost'?'结束消息曾出现，当前页面已切换，请返回原会话核对':
        phase==='no-request'?(locating?'已定位原消息，正在查找结束请求…':'已找到原消息，未找到结束请求，可重新请求结束'):
        '正在查找原消息和结束请求…';
      if(status!==notice){notice=status;report({phase,notice:status,checked:true,delayed:retry});}
      await sleep(450);continue;
    }
    if(pair?.answers.length){
      const next=roomPairKey(pair);
      if(key!==next){
        key=next;changed=now;ctx.retries=0;nextTry=0;notice='';
        if(!pair.fallback&&!stable)report({answers:pair.answers,emphasis:pair.emphasis,done:false});
      }
      // Stable means input can resume, not that the assistant has finished
      // all work. Keep the latest exchange alive and emit changed snapshots only.
      const ready=now-changed>=(pair.fallback?2100:1200)&&(pair.stopped||!agentStopButton());
      if(ready&&(stable!==key||nextTry&&now>=nextTry)){
        if(pair.media.length)report({answers:pair.answers,emphasis:pair.emphasis,receiving:true,done:false});
        let parts;
        try{parts=await roomParts(ctx,pair);}
        catch{parts=pair.media.map(m=>({index:m.index,kind:m.kind,pending:true}));}
        if(ctx!==chatWatch)return;
        if(pair.media.length&&roomPairKey(pairedMessages(ctx))!==key){
          report({interrupted:true});await sleep(400);continue;
        }
        stable=key;
        const missing=parts.some(p=>p.pending);
        nextTry=missing&&ctx.retries<3?Date.now()+[3500,9000,25000][ctx.retries++]:0;
        if(!ctx.prefix&&pair.answers[0])ctx.prefix=pair.answers[0].slice(0,180);
        report({answers:pair.answers,emphasis:pair.emphasis,parts,done:true,missing,retrying:!!nextTry});
        if(pair.stopped&&!nextTry&&(!pair.media.length||!missing))break;
      }
    }else if(!stable){
      const status=pair?.stopped?'已有其他对话，未合并无法确认的回复':now-start>45000?'暂无可确认的本轮回复，仍在核对，不会重发':pair?'已定位本轮消息，等待 Muse 回复…':now-start>8000?'本页未找到本轮消息，请核对原界面，不会自动重发':'正在定位本轮消息…';
      if(status!==notice){report({notice:status});notice=status;}
    }
    await sleep(stable&&stable===key?1800:now-start>60000?1200:360);
  }
});

// Start after all guest handlers and room state have been initialized.
boot();
