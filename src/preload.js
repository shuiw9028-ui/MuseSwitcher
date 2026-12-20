'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('museApp', {
  videoOptions: require('./lib/video-options'),
  appInfo: () => ipcRenderer.invoke('app:info'),
  savePreview: id=>ipcRenderer.send('download:confirm',id),
  onDownloadNotice: fn => ipcRenderer.on('download:notice',(_event,details)=>fn(details)),
  cliPrompt: () => ipcRenderer.invoke('agent:prompt'),
  exportCliPrompt: (format) => ipcRenderer.invoke('agent:export-prompt',format),
  agentList: () => ipcRenderer.invoke('agent:list'),
  onAgentConnections: (fn) => ipcRenderer.on('agent:connections',(_event,data)=>fn(data)),
  handleAgent: (handler) => {
    ipcRenderer.on('agent:request',async (_event,{id,command,params})=>{
      try {
        const result = await handler(command,params);
        ipcRenderer.send('agent:response',{id,result});
      } catch(err) {
        ipcRenderer.send('agent:response',{id,error:err.message||'桌面操作失败'});
      }
    });
    ipcRenderer.send('agent:ready');
  },
  setManualMark: (id, mark) => ipcRenderer.invoke('accounts:mark',id,mark),
  setManualQuota: (id, blocked) => ipcRenderer.invoke('accounts:quota',id,blocked),
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  importAccounts: (text) => ipcRenderer.invoke('accounts:import', text),
  deleteAccount: (id) => ipcRenderer.invoke('accounts:delete', id),
  activateAccount: (id) => ipcRenderer.invoke('accounts:activate', id),
  touchAccount: (id) => ipcRenderer.invoke('accounts:touch', id),
  getCredentials: (id) => ipcRenderer.invoke('accounts:credentials', id),
  saveOptions: (action, config) => ipcRenderer.invoke(`video-save:options`, action, config),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  hasSession: (id) => ipcRenderer.invoke('session:has', id),
  clearSession: (id) => ipcRenderer.invoke('session:clear', id),
  logoutAccount: (id) => ipcRenderer.invoke('session:logout', id),
  generateTotp: (accountId, excludeCode) => ipcRenderer.invoke('twofa:generate', { accountId, excludeCode }),
  pickAccountFile: (options) => ipcRenderer.invoke('dialog:pick-account-file', options),
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ''; } catch { return ''; }
  },
  library: (op,payload={}) => ipcRenderer.invoke('library:action',op,payload),
  addAssets: (paths, counts, kind) => ipcRenderer.invoke('assets:add', { paths, counts, kind }),
  loadDraft: kind => ipcRenderer.invoke('draft:load',kind),
  saveDraft: (payload) => ipcRenderer.invoke('draft:save', payload),
  listJobs: () => ipcRenderer.invoke('jobs:list'),
  historyAction: input => ipcRenderer.invoke('history:action',input),
  createJob: (payload) => ipcRenderer.invoke('jobs:create', payload),
  updateJob: (payload) => ipcRenderer.invoke('jobs:update', payload),
  finishJob: (payload) => ipcRenderer.invoke('jobs:finish', payload),
  abandonJob: id => ipcRenderer.invoke('jobs:abandon',id),
  cancelJob: (id) => ipcRenderer.invoke('jobs:cancel', id),
  retryJob: (id) => ipcRenderer.invoke('jobs:retry', id),
  deleteJobs: (ids) => ipcRenderer.invoke('jobs:delete', ids),
  saveRoomFile: file => ipcRenderer.invoke('room:save',file),
  keepPreview: payload => ipcRenderer.invoke('outputs:keep-preview',payload),
  beginOutput: (payload) => ipcRenderer.invoke('outputs:begin', payload),
  appendOutput: (payload) => ipcRenderer.invoke('outputs:append', payload),
  finishOutput: (payload) => ipcRenderer.invoke('outputs:finish', payload),
  abortOutput: (payload) => ipcRenderer.invoke('outputs:abort', payload),
  activateJobPage: (payload) => ipcRenderer.invoke('worker:activate-page', payload),
  uploadWorkerFiles: (payload) => ipcRenderer.invoke('worker:upload-files', payload),
  revealOutput: (payload) => ipcRenderer.invoke('outputs:reveal', payload),
  saveFrame: (bytes,time,to) => ipcRenderer.invoke('outputs:save-frame', bytes, time, to),
  saveOutputAs: (payload) => ipcRenderer.invoke('outputs:save-as', payload),
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    onMaximizeChange: (callback) => {
      const listener = (_event, maximized) => callback(!!maximized);
      ipcRenderer.on('window:maximized-changed', listener);
      return () => ipcRenderer.removeListener('window:maximized-changed', listener);
    },
  },
});
