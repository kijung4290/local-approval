'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// 앱 안의 설정 화면(file:)과 보관 PC가 보내 주는 결재 화면에 서로 다른 기능만 열어 준다.
if (location.protocol === 'file:') {
  const call = (name) => (value) => ipcRenderer.invoke('setup:' + name, value);
  contextBridge.exposeInMainWorld('setup', {
    ...Object.fromEntries(['info', 'find', 'probe', 'folder', 'backupFile', 'host', 'client', 'demo', 'firewall', 'option', 'open', 'backupNow', 'extraBackup', 'retry', 'reset', 'restore', 'update'].map((name) => [name, call(name)])),
    onChange: (callback) => ipcRenderer.on('setup:change', () => callback())
  });
} else {
  contextBridge.exposeInMainWorld('approvalShell', {
    savePdf: (title) => ipcRenderer.invoke('shell:pdf', String(title)),
    show: () => ipcRenderer.send('shell:show'),
    badge: (count) => ipcRenderer.send('shell:badge', Number(count))
  });
}
