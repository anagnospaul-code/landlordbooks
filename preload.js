const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('landlordAPI', {
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  dataLoad:    (id) => ipcRenderer.invoke('data-load', id),
  dataSave:    (data, id) => ipcRenderer.invoke('data-save', data, id),
  coList:      () => ipcRenderer.invoke('co-list'),
  coSaveList:  (list) => ipcRenderer.invoke('co-save-list', list),
  readPdf:     (bytes, width, ext) => ipcRenderer.invoke('read-pdf', bytes, width, ext),
  attSave:     (bytes, company, name) => ipcRenderer.invoke('att-save', bytes, company, name),
  attOpen:     (rel) => ipcRenderer.invoke('att-open', rel),
  pdfPages:    (rel, width) => ipcRenderer.invoke('pdf-pages', rel, width),
  libSrc:      (name) => ipcRenderer.invoke('lib-src', name),
  printHtml:   (html) => ipcRenderer.invoke('print-html', html),
  savePdf:     (html, name) => ipcRenderer.invoke('save-pdf', html, name),
  mailOpen:    () => ipcRenderer.invoke('mail-open'),
  onMailFile:  (cb) => ipcRenderer.on('mail-file', (e, item) => cb(item)),
  onMailDone:  (cb) => ipcRenderer.on('mail-done', (e, n) => cb(n)),
  backupNow:   () => ipcRenderer.invoke('backup-now'),
  backupInfo:  () => ipcRenderer.invoke('backup-info'),
  backupChoose: () => ipcRenderer.invoke('backup-choose'),
  backupClearExtra: () => ipcRenderer.invoke('backup-clear-extra')
})
