const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('landlordAPI', {
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  dataLoad:    (id) => ipcRenderer.invoke('data-load', id),
  dataSave:    (data, id) => ipcRenderer.invoke('data-save', data, id),
  coList:      () => ipcRenderer.invoke('co-list'),
  coSaveList:  (list) => ipcRenderer.invoke('co-save-list', list),
  readPdf:     (bytes, width) => ipcRenderer.invoke('read-pdf', bytes, width),
  backupNow:   () => ipcRenderer.invoke('backup-now'),
  backupInfo:  () => ipcRenderer.invoke('backup-info'),
  backupChoose: () => ipcRenderer.invoke('backup-choose'),
  backupClearExtra: () => ipcRenderer.invoke('backup-clear-extra')
})
