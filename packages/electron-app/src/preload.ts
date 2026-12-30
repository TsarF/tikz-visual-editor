import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('tikzElectronHost', {
  send: (msg: unknown) => {
    ipcRenderer.send('tikz:ui-msg', msg);
  },
  onMessage: (cb: (msg: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      cb(payload);
    };
    ipcRenderer.on('tikz:host-msg', handler);
    return () => {
      ipcRenderer.removeListener('tikz:host-msg', handler);
    };
  },
});
