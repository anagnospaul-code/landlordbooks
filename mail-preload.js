// Only for the "Check email" window: lets that page hand the chosen attachments to LandlordBooks
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('lbBridge', {
  config:  () => ipcRenderer.invoke('mail-config'),
  rememberAccount: (a) => ipcRenderer.invoke('mail-remember', a),
  deliver: (item) => ipcRenderer.invoke('mail-deliver', item),
  finish:  (keys) => ipcRenderer.invoke('mail-finish', keys)
})
