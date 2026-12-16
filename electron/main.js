// Desktop wrapper for the office dashboard on the office PC.
// It opens the dashboard served by the Lonestar API and nothing else.
const { app, BrowserWindow, shell } = require('electron');

const DASHBOARD = process.env.LONESTAR_URL || 'http://localhost:8000/dashboard/';
const ORIGIN = new URL(DASHBOARD).origin;

function createWindow() {
  const win = new BrowserWindow({
    width: 1360, height: 900, title: 'Lonestar office dashboard',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  // Links to other sites (maps, QuickBooks) open in the normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (new URL(url).origin !== ORIGIN) { e.preventDefault(); shell.openExternal(url); } });
  win.loadURL(DASHBOARD);
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
