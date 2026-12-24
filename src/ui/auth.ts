import { registerWithPasskey }          from '../auth/passkey.js';
import { loginWithPasskey }             from '../auth/passkey.js';
import {
  sendMagicLink,
  verifyMagicToken,
  verifyMagicTokenResilient,
  peekMagicTokenFromUrl,
  clearMagicTokenFromUrl,
} from '../auth/magic.js';
import {
  sendPasskeySetupEmail,
  verifyPasskeySetupTokenResilient,
  peekPasskeySetupTokenFromUrl,
  clearPasskeySetupTokenFromUrl,
} from '../auth/passkey-setup.js';
import { saveSession, clearSession }   from '../auth/session.js';
import type { AuthResponse }           from '../types.js';

// ── Panel switching ───────────────────────────────────────────────────────────

type Panel = 'login' | 'register' | 'magic';

let magicRecipient = '';
let magicFlowId    = 0;

export function showPanel(panel: Panel): void {
  const ids: Record<Panel, string> = {
    login:    'auth-login-panel',
    register: 'auth-register-panel',
    magic:    'auth-magic-panel',
  };
  for (const [key, id] of Object.entries(ids)) {
    const el = document.getElementById(id);
    if (el) el.style.display = key === panel ? 'flex' : 'none';
  }
  if (panel !== 'magic') magicFlowId++;
  if (panel === 'magic') {
    resetMagicPanel();
    setTimeout(() => document.getElementById('magic-email')?.focus(), 50);
  }
  if (panel === 'register') {
    resetRegisterPanel();
    setTimeout(() => document.getElementById('reg-email')?.focus(), 50);
  }
}

function resetMagicPanel(): void {
  magicFlowId++;
  magicRecipient       = '';
  const emailEl = document.getElementById('magic-email') as HTMLInputElement | null;
  const codeEl  = document.getElementById('magic-code') as HTMLInputElement | null;
  const sendBtn = document.getElementById('magic-btn') as HTMLButtonElement | null;
  const codeBtn = document.getElementById('magic-code-btn') as HTMLButtonElement | null;
  const success = document.getElementById('magic-success');
  if (emailEl) emailEl.style.display = '';
  if (codeEl) {
    codeEl.value         = '';
    codeEl.style.display = 'none';
  }
  if (sendBtn) {
    sendBtn.style.display = '';
    sendBtn.disabled      = false;
    sendBtn.textContent   = 'Send Magic Link';
  }
  if (codeBtn) {
    codeBtn.style.display = 'none';
    codeBtn.disabled      = false;
    codeBtn.textContent   = 'Verify Passcode';
  }
  success?.classList.remove('show');
  if (success) success.textContent = '';
}

function resetRegisterPanel(): void {
  const emailEl = document.getElementById('reg-email') as HTMLInputElement | null;
  const btn     = document.getElementById('register-btn') as HTMLButtonElement | null;
  const success = document.getElementById('register-success');
  if (emailEl) emailEl.style.display = '';
  if (btn) {
    btn.style.display = '';
    btn.disabled      = false;
    btn.textContent   = 'Send confirmation email';
  }
  success?.classList.remove('show');
  if (success) success.textContent = '';
}

// ── Auth screen visibility ────────────────────────────────────────────────────

export function showAuthScreen(): void {
  document.getElementById('auth-screen')!.style.display    = 'flex';
  document.getElementById('magic-verifying')!.style.display = 'none';
  document.getElementById('main-app')!.style.display        = 'none';
}

export function showVerifyingScreen(label = 'Signing you in…'): void {
  document.getElementById('auth-screen')!.style.display    = 'none';
  const verifying = document.getElementById('magic-verifying')!;
  verifying.style.display = 'flex';
  const p = verifying.querySelector('p');
  if (p) p.textContent = label;
  document.getElementById('main-app')!.style.display        = 'none';
}

// ── Error / success banners ───────────────────────────────────────────────────

export function showAuthError(panel: Panel, msg: string): void {
  const el = document.getElementById(`${panel}-error`);
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 8000);
}

function showAuthSuccess(panel: Panel, msg: string): void {
  const el = document.getElementById(`${panel}-success`);
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
}

// ── Loading state ─────────────────────────────────────────────────────────────

function setLoading(btnId: string, on: boolean, label: string): void {
  const btn = document.getElementById(btnId) as HTMLButtonElement | null;
  if (!btn) return;
  btn.disabled    = on;
  btn.textContent = on ? 'Please wait…' : label;
}

// ── Passkey register (email confirmation first) ───────────────────────────────

export async function handleRegisterSendEmail(): Promise<void> {
  const email = (document.getElementById('reg-email') as HTMLInputElement).value.trim();
  if (!email || !email.includes('@')) {
    showAuthError('register', 'Please enter a valid email address');
    return;
  }
  setLoading('register-btn', true, 'Send confirmation email');
  try {
    const { ok, error, detail } = await sendPasskeySetupEmail(email);
    if (error === 'ACCOUNT_EXISTS') {
      showAuthError(
        'register',
        detail ?? 'An account with this email already exists. Sign in, then add a passkey from your profile.',
      );
      return;
    }
    if (error || !ok) {
      showAuthError('register', detail ?? error ?? 'Could not send email');
      return;
    }
    const emailEl = document.getElementById('reg-email') as HTMLInputElement;
    const btn     = document.getElementById('register-btn') as HTMLButtonElement;
    emailEl.style.display = 'none';
    btn.style.display     = 'none';
    showAuthSuccess(
      'register',
      `✉️ Confirmation link sent to ${email}. Open it on this device to register your passkey. Expires in 15 minutes.`,
    );
  } catch {
    showAuthError('register', 'Could not send email. Check your connection.');
  } finally {
    setLoading('register-btn', false, 'Send confirmation email');
  }
}

/** After ?passkey-setup= link verify — create passkey and sign in. */
export async function handlePasskeySetupAndRegister(setupToken: string): Promise<AuthResponse | null> {
  showVerifyingScreen('Creating your passkey…');
  try {
    const result = await registerWithPasskey(setupToken);
    if (result.error) {
      showAuthScreen();
      showPanel('register');
      showAuthError('register', result.error);
      return null;
    }
    return result;
  } catch (e) {
    const err = e as Error;
    showAuthScreen();
    showPanel('register');
    showAuthError(
      'register',
      err.name === 'NotAllowedError' ? 'Biometric prompt cancelled.' : err.message,
    );
    return null;
  }
}

// ── Passkey login ─────────────────────────────────────────────────────────────

export async function handleLogin(): Promise<AuthResponse | null> {
  setLoading('login-btn', true, 'Sign in with Passkey');
  try {
    const result = await loginWithPasskey();
    if (result.error) {
      const msg = result.error === 'Signature verification failed'
        ? 'Passkey sign-in failed on this device. Try a magic link, or sign in in Safari and add a passkey for this app from your profile.'
        : result.error;
      showAuthError('login', msg);
      return null;
    }
    return result;
  } catch (e) {
    const err = e as Error;
    showAuthError('login', err.name === 'NotAllowedError' ? 'Biometric prompt cancelled.' : err.message);
    return null;
  } finally {
    setLoading('login-btn', false, 'Sign in with Passkey');
  }
}

// ── Magic link send ───────────────────────────────────────────────────────────

export async function handleMagicSend(): Promise<void> {
  const emailEl = document.getElementById('magic-email') as HTMLInputElement;
  const email   = emailEl.value.trim();
  if (!email || !email.includes('@')) {
    showAuthError('magic', 'Please enter a valid email address');
    return;
  }
  const btn = document.getElementById('magic-btn') as HTMLButtonElement;
  btn.disabled    = true;
  btn.textContent = 'Sending…';
  magicRecipient  = '';
  const flowId    = magicFlowId;

  try {
    const { ok, error } = await sendMagicLink(email);
    if (flowId !== magicFlowId) return;
    if (error) { showAuthError('magic', error); return; }
    if (ok) {
      const codeEl  = document.getElementById('magic-code') as HTMLInputElement;
      const codeBtn = document.getElementById('magic-code-btn') as HTMLButtonElement;
      emailEl.style.display  = 'none';
      btn.style.display      = 'none';
      codeEl.style.display   = '';
      codeBtn.style.display  = '';
      magicRecipient         = email;
      showAuthSuccess('magic', `✉️ Sign-in email sent to ${email}. Open its button on this device, or enter its 6-digit passcode here.`);
      codeEl.focus();
    }
  } catch {
    if (flowId === magicFlowId) showAuthError('magic', 'Could not send email. Check your connection.');
  } finally {
    if (flowId === magicFlowId && btn.style.display !== 'none') {
      btn.disabled    = false;
      btn.textContent = 'Send Magic Link';
    }
  }
}

export async function handleMagicCodeVerify(): Promise<AuthResponse | null> {
  const email  = magicRecipient;
  const flowId = magicFlowId;
  const code   = (document.getElementById('magic-code') as HTMLInputElement).value.trim();
  if (!email) {
    showAuthError('magic', 'Request a sign-in email first');
    return null;
  }
  if (!/^\d{6}$/.test(code)) {
    showAuthError('magic', 'Enter the 6-digit passcode from the email');
    return null;
  }

  setLoading('magic-code-btn', true, 'Verify Passcode');
  try {
    const result = await verifyMagicToken(code, email);
    if (flowId !== magicFlowId) return null;
    if (result.error || !result.token) {
      const msg = result.error === 'Link expired or already used'
        ? 'That passcode is invalid or expired. Check the email or request a new one.'
        : result.error ?? 'Verification failed';
      showAuthError('magic', msg);
      return null;
    }
    return result;
  } catch {
    if (flowId === magicFlowId) {
      showAuthError('magic', 'Verification failed — please try again.');
    }
    return null;
  } finally {
    if (flowId === magicFlowId) setLoading('magic-code-btn', false, 'Verify Passcode');
  }
}

// ── Magic link verify (called on page load if ?magic= present) ────────────────

export async function handleMagicVerify(): Promise<AuthResponse | null> {
  const token = peekMagicTokenFromUrl();
  if (!token) return null;

  showVerifyingScreen();
  try {
    const outcome = await verifyMagicTokenResilient(token);
    if (outcome.kind === 'fail') {
      showAuthScreen();
      showPanel('magic');
      const msg =
        outcome.error === 'Link expired or already used' || outcome.error === 'Link expired'
          ? 'This link has expired or was already used. Please request a new one.'
          : outcome.error;
      showAuthError('magic', msg);
      if (outcome.clearUrl) clearMagicTokenFromUrl();
      return null;
    }
    clearMagicTokenFromUrl();
    return outcome.data;
  } catch {
    showAuthScreen();
    showPanel('magic');
    showAuthError('magic', 'Verification failed — please try again.');
    return null;
  }
}

// ── Passkey setup link verify (?passkey-setup=) ───────────────────────────────

export async function handlePasskeySetupVerify(): Promise<AuthResponse | null> {
  const token = peekPasskeySetupTokenFromUrl();
  if (!token) return null;

  showVerifyingScreen('Confirming your email…');
  try {
    const outcome = await verifyPasskeySetupTokenResilient(token);
    if (outcome.kind === 'fail') {
      showAuthScreen();
      showPanel('register');
      showAuthError('register', outcome.error);
      if (outcome.clearUrl) clearPasskeySetupTokenFromUrl();
      return null;
    }
    clearPasskeySetupTokenFromUrl();
    return handlePasskeySetupAndRegister(outcome.setupToken);
  } catch {
    showAuthScreen();
    showPanel('register');
    showAuthError('register', 'Verification failed — please try again.');
    return null;
  }
}

// ── Sign out ──────────────────────────────────────────────────────────────────

export function handleSignOut(onDone: () => void): void {
  if (!confirm('Sign out?')) return;
  clearSession();
  onDone();
}
