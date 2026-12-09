const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('path')
const https = require('https')
const fs = require('fs')

// Only ever run ONE copy of the app. Two copies fight over the saved data
// (that's what the "Unable to move the cache: Access is denied" errors mean).
if (!app.requestSingleInstanceLock()) {
  app.quit()
}

// Atlas's books live in landlordbooks-data.json next to the app (as always).
// Every other company gets its own file in the "Companies" folder, listed in Companies/companies.json.
const DATA_FILE = path.join(__dirname, 'landlordbooks-data.json')
const CO_DIR = path.join(__dirname, 'Companies')
const CO_LIST = path.join(CO_DIR, 'companies.json')
const safeId = id => String(id || '').replace(/[^a-z0-9_-]/gi, '')
const fileFor = id => (!id || id === 'atlas') ? DATA_FILE : path.join(CO_DIR, safeId(id) + '.json')

ipcMain.handle('data-load', async (event, id) => {
  try {
    const f = fileFor(id)
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'))
  } catch (e) {}
  return { transactions: [], accounts: null, properties: null }
})

ipcMain.handle('data-save', async (event, data, id) => {
  try {
    const f = fileFor(id)
    if (f !== DATA_FILE && !fs.existsSync(CO_DIR)) fs.mkdirSync(CO_DIR)
    // write to a temporary file first, then swap it in, so a crash can never leave half a file
    fs.writeFileSync(f + '.tmp', JSON.stringify(data), 'utf8')
    fs.renameSync(f + '.tmp', f)
    return { ok: true }
  } catch (e) {
    return { ok: false, msg: e.message }
  }
})

ipcMain.handle('co-list', async () => {
  try { if (fs.existsSync(CO_LIST)) return JSON.parse(fs.readFileSync(CO_LIST, 'utf8')) } catch (e) {}
  return null
})

ipcMain.handle('co-save-list', async (event, list) => {
  try {
    if (!fs.existsSync(CO_DIR)) fs.mkdirSync(CO_DIR)
    fs.writeFileSync(CO_LIST, JSON.stringify(list, null, 1), 'utf8')
    return { ok: true }
  } catch (e) { return { ok: false, msg: e.message } }
})

ipcMain.handle('check-update', async () => {
  const UPDATE_URL = 'https://raw.githubusercontent.com/anagnospaul-code/landlordbooks/main/index.html'
  return new Promise((resolve) => {
    https.get(UPDATE_URL, { headers: { 'User-Agent': 'LandlordBooks-Updater' } }, (res) => {
      if (res.statusCode !== 200) { resolve({ ok: false, msg: `Server returned ${res.statusCode}` }); return }
      let data = ''
      res.on('data', chunk => data += chunk)
      res.on('end', () => {
        try {
          fs.writeFileSync(path.join(__dirname, 'index.html'), data, 'utf8')
          resolve({ ok: true, msg: 'Update installed! Restarting…' })
          setTimeout(() => { app.relaunch(); app.exit(0) }, 1500)
        } catch (e) { resolve({ ok: false, msg: 'Could not write file: ' + e.message }) }
      })
    }).on('error', (e) => { resolve({ ok: false, msg: 'Network error: ' + e.message }) })
  })
})

let win = null

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600,
    title: 'LandlordBooks',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: { nodeIntegration: false, contextIsolation: true, preload: path.join(__dirname, 'preload.js') },
    backgroundColor: '#f0f2f5', show: false
  })
  win.loadFile('index.html')
  win.once('ready-to-show', () => { win.maximize(); win.show() })
  win.setMenuBarVisibility(false)
}

// If Paul double-launches, just bring the existing window forward
app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus() }
})

app.whenReady().then(createWindow)
app.on('window-all-closed', () => { app.quit() })
