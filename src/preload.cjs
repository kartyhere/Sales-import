'use strict';
// Sales Import window: every call goes to main.cjs on its channel and comes back as { ok, value } or an error.
const { contextBridge, ipcRenderer } = require('electron');
const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args).then((r) => {
  if (!r || !r.ok) throw new Error((r && r.error) || 'Something went wrong.');
  return r.value;
});
contextBridge.exposeInMainWorld('si', {
  info: call('app:info'),
  getSettings: call('settings:get'),
  saveSettings: call('settings:save'),
  testTally: call('tally:test'),
  masters: (fresh) => call('tally:masters')(!!fresh),
  setDealer: call('dealer:set'),
  saveFound: call('dealer:saveFound'),
  openFile: call('file:open'),
  openRegister: call('register:open'),
  setChecked: call('register:check'),
  setParty: call('party:set'),
  setRate: call('rate:set'),
  importView: call('import:get'),
  check: call('import:check'),
  excel: call('import:excel'),
  preview: call('post:preview'),
  post: call('post:run'),
  dismissFailed: call('failed:dismiss'),
  log: call('log:get'),
  who: call('session:who'),
  signOut: call('session:signOut'),
  listUsers: call('users:list'),
  addUser: call('users:add'),
  removeUser: call('users:remove'),
  onSession: (fn) => { ipcRenderer.removeAllListeners('session'); ipcRenderer.on('session', (_e, p) => fn({ name: String((p && p.name) || '') })); },
  onProgress: (fn) => { ipcRenderer.removeAllListeners('progress'); ipcRenderer.on('progress', (_e, p) => fn({ phase: String(p.phase || ''), done: Number(p.done) || 0, total: Number(p.total) || 0, label: String(p.label || '') })); },
});
