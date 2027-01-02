'use strict';
// Sales Import: the co-dealer spare sales Excel (16/RS invoices) → sales vouchers in Tally, each party found by its dealer
// code. Sibling of Purchase Import and Credit Note Import (karty, 28 Dec 2026: its own app, first built inside BOH 1.0.239).
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('node:path');
const C = require('./controller.cjs');
const { ensureLicensed, licenseInfo, licenseKeyMatches, licenseExtra } = require('./license/gate.cjs');
const { signIn } = require('./login/gate.cjs');
const { createUserStore } = require('./login/users.cjs');

// The license server does not know this app yet: src/license/config.json is empty and no key is asked for.
const LICENSE_OPTS = { appId: 'sales-import', appName: 'Sales Import', contact: 'Ask Karthik for one.' };
const IDLE_MS = 5 * 60 * 1000;
let users = null;
const userStore = () => (users = users || createUserStore({
  file: path.join(app.getPath('userData'), 'users.json'),
  backup: { save: (data) => licenseExtra(LICENSE_OPTS, 'people', data), load: () => licenseExtra(LICENSE_OPTS, 'people') },
}));
let currentUser = null;
let win = null;
app.commandLine.appendSwitch('lang', 'en-IN');

let running = 0, lastUse = Date.now();
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!win || event.sender !== win.webContents) throw new Error('Not allowed.');
    if (!currentUser) return { ok: false, error: 'Sign in first.' };
    running += 1; lastUse = Date.now();
    try { return { ok: true, value: await fn(...args) }; } catch (error) { return { ok: false, error: String((error && error.message) || error) }; } finally { running -= 1; lastUse = Date.now(); }
  });
}
handle('session:who', () => ({ name: currentUser }));
handle('session:signOut', () => { setTimeout(() => lock(null), 0); return true; });
const word = (v, n = 80) => String(v ?? '').slice(0, n);
handle('users:list', () => userStore().list().map((u) => ({ ...u, you: u.name.toUpperCase() === String(currentUser).toUpperCase() })));
handle('users:add', (n, p, r) => userStore().add(word(n, 60), word(p), word(r)));
handle('users:remove', (n) => userStore().remove(word(n, 60), currentUser));
C.setup({
  dataDir: app.getPath('userData'), getWindow: () => win, currentUser: () => currentUser || '', dialog,
  // Window tests only, never in the packaged app: the file comes from the test instead of the dialogs.
  testFile: (kind) => (app.isPackaged ? '' : (kind === 'out' ? process.env.SI_TEST_OUT : kind === 'register' ? process.env.SI_TEST_REGISTER : process.env.SI_TEST_FILE) || ''),
});
for (const [name, fn] of C.handlers) handle(name, fn);

// ---------- windows, sign-in ----------
function askToSignIn(notice) {
  return signIn({ appName: 'Sales Import', store: userStore(), notice, canReset: () => licenseInfo(LICENSE_OPTS).state === 'ok', keyMatches: (key) => licenseKeyMatches(LICENSE_OPTS, key) });
}
let locking = false;
async function lock(notice) {
  if (locking || !currentUser || !win) return;
  locking = true; currentUser = null;
  const asked = askToSignIn(notice);
  if (win && !win.isDestroyed()) win.hide();
  const name = await asked;
  locking = false;
  if (!name) { app.quit(); return; }
  currentUser = name; lastUse = Date.now();
  if (win && !win.isDestroyed()) { win.show(); win.focus(); win.webContents.send('session', { name }); } else createWindow();
}
setInterval(() => {
  if (!currentUser || !win || locking) return;
  if (running > 0 || C.isPosting()) { lastUse = Date.now(); return; }
  if (Date.now() - lastUse >= IDLE_MS) lock(`Signed out after ${Math.round(IDLE_MS / 60000)} minutes without use. Sign in again to carry on where you were.`);
}, Math.min(15 * 1000, Math.ceil(IDLE_MS / 4))).unref();

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1000, minHeight: 620, title: `Sales Import ${app.getVersion()}`,
    autoHideMenuBar: true, backgroundColor: '#121316', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('before-input-event', () => { lastUse = Date.now(); });
  win.once('ready-to-show', () => { if (currentUser) win.show(); });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'index.html'));
}
app.whenReady().then(async () => {
  const allowed = await ensureLicensed(LICENSE_OPTS);
  if (!allowed) { app.quit(); return; }
  const testUser = !app.isPackaged && process.env.LOGIN_TEST_USER;
  const name = testUser ? String(testUser) : await askToSignIn(null);
  if (!name) { app.quit(); return; }
  currentUser = name; lastUse = Date.now();
  createWindow();
});
app.on('window-all-closed', () => { if (!locking) app.quit(); });
app.on('web-contents-created', (_e, contents) => contents.on('will-attach-webview', (e) => e.preventDefault()));
