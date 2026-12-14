// Preload for the desktop shell: exposes just enough for the outdated-build
// popup in the renderer. Sandboxed; no Node APIs leak past this bridge.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('codechatShell', {
  status: () => ipcRenderer.invoke('shell:status'),
  rebuild: () => ipcRenderer.invoke('shell:rebuild'),
  relaunch: () => ipcRenderer.invoke('shell:relaunch'),
  restoreState: () => ipcRenderer.invoke('shell:restore-state'),
  minimize: () => ipcRenderer.send('shell:minimize'),
  toggleMaximize: () => ipcRenderer.send('shell:toggle-maximize'),
  close: () => ipcRenderer.send('shell:close'),
  newWindow: () => ipcRenderer.send('shell:new-window'),
})
