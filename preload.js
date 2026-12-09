const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('landlordAPI', {
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  dataLoad:    () => ipcRenderer.invoke('data-load'),
  dataSave:    (data) => ipcRenderer.invoke('data-save', data)
})
