// The deck's desktop integrations: window chrome and its own custom
// notification sounds and voices (#1207), which the desktop app keeps in its
// data folder rather than the page's IndexedDB.
//
// CommonJS because the window is sandboxed, and a sandboxed preload is not an
// ES module and may require nothing but a short list that includes "electron".
// Deliberately small: audio calls by opaque id, caption colours, a menu, the
// page's zoom, whether the terminal pane has the keys, and the system's
// folder dialog, which returns only the folder the person chose in it, plus
// native paths for File objects explicitly dropped by the user, and the session
// id the app opened the window for (a notification or a tray row).
// No unrestricted path from the page, window handle, generic IPC, or generic read or write
// primitive. main.mjs checks who is calling and notification-audio-store.mjs
// checks what they sent, so nothing here is trusted to have done either.
const { contextBridge, ipcRenderer, webFrame, webUtils } = require("electron");

contextBridge.exposeInMainWorld("ccdeckNotificationAudio", {
  list: () => ipcRenderer.invoke("ccdeck:notification-audio:list"),
  get: id => ipcRenderer.invoke("ccdeck:notification-audio:get", id),
  put: asset => ipcRenderer.invoke("ccdeck:notification-audio:put", asset),
  remove: id => ipcRenderer.invoke("ccdeck:notification-audio:remove", id),
});

// The terminal panel's one question to the app: whether its pane has the
// keys, so the menu's Ctrl shortcuts (reload, close, quit, copy, select all)
// step aside while they belong to the program in the pane. A boolean, nothing
// else.
contextBridge.exposeInMainWorld("ccdeckTerminal", {
  keys: owned => ipcRenderer.invoke("ccdeck:terminal:keys", owned === true),
  paste: () => ipcRenderer.invoke("ccdeck:terminal:paste"),
});

// New session's "Choose another folder…" (internal #106): opens the system's
// folder dialog and hears back the folder the person chose, or null. It takes
// no argument, so the page cannot name a folder for the app to open or read.
contextBridge.exposeInMainWorld("ccdeckFolder", {
  choose: () => ipcRenderer.invoke("ccdeck:folder:choose"),
});

// File objects supplied by a user drop only. webUtils rejects fabricated
// values and returns no path for browser-created files; no filesystem reads.
contextBridge.exposeInMainWorld("ccdeckFiles", {
  paths: files => {
    if (!Array.isArray(files) || files.length > 64) return [];
    try { return files.map(file => webUtils.getPathForFile(file)); }
    catch { return []; }
  },
});

// The desktop opens only memory files the deck still lists for this session.
contextBridge.exposeInMainWorld("ccdeckMemoryFile", {
  open: ref => ipcRenderer.invoke("ccdeck:memory-file:open", ref),
});

// The session a notification or a tray row opened the window on (main.mjs,
// session-link.mjs), taken once: the page asks as it starts and when the app
// says one is waiting, and opens it in Chat. A session id or null, nothing else.
contextBridge.exposeInMainWorld("ccdeckSession", {
  take: () => ipcRenderer.invoke("ccdeck:session:take"),
});

// No window handle or generic IPC is exposed to the page. It may also read its
// own zoom, a number: the traffic lights stand in window points, and the bar
// keeps their room in its own CSS px (src/web/desktop-chrome.ts).
if (!process.argv.includes("--ccdeck-native-chrome")) contextBridge.exposeInMainWorld("ccdeckWindow", {
  platform: process.platform,
  colors: value => ipcRenderer.invoke("ccdeck:window:colors", value),
  menu: () => ipcRenderer.invoke("ccdeck:window:menu"),
  zoom: () => webFrame.getZoomFactor(),
});

// Terminal tear-off: moving a Workspace pane into a window of its own.
// Exposed in every window, custom chrome or native, since the detached ones
// have the native frame and still need to ask. Ids and intents only: main.mjs
// checks every argument again and what the page may ask for is capped there.
const closedListeners = new Set();
// Heard from the moment the preload runs, so a window closed while the page was
// still loading is not lost: kept, a few at most, until somebody listens.
const MAX_HELD_CLOSED = 8;
const heldClosed = [];
ipcRenderer.on("ccdeck:windows:closed", (_event, note) => {
  const id = typeof note === "string" ? note : note?.id;
  if (typeof id !== "string") return;
  const intent = note?.intent === "back" ? "back" : "close";
  if (closedListeners.size === 0) {
    heldClosed.push({ id, intent });
    if (heldClosed.length > MAX_HELD_CLOSED) heldClosed.shift();
    return;
  }
  for (const cb of [...closedListeners]) {
    try { cb(id, intent); } catch { /* one listener's failure is not the others' */ }
  }
});
contextBridge.exposeInMainWorld("ccdeckWindows", {
  open: (id, at, size) => ipcRenderer.invoke("ccdeck:windows:open", id, at, size),
  focus: id => ipcRenderer.invoke("ccdeck:windows:focus", id),
  list: () => ipcRenderer.invoke("ccdeck:windows:list"),
  close: intent => ipcRenderer.invoke("ccdeck:windows:close", intent),
  onClosed: cb => {
    if (typeof cb !== "function") return () => {};
    closedListeners.add(cb);
    for (const note of heldClosed.splice(0)) {
      try { cb(note.id, note.intent); } catch { /* as above */ }
    }
    return () => { closedListeners.delete(cb); };
  },
});
