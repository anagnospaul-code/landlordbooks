const { app, BrowserWindow, ipcMain, dialog, shell, session } = require('electron')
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


// ── Reading bank statement PDFs with Windows' own PDF reader + text scanner ──
const os = require('os')
const { execFile } = require('child_process')
const PS_READ_PDF = `
# Reads a PDF (emailed or scanned) with Windows' own PDF reader and text scanner (OCR). Nothing to install.
# Prints one line per word: W <page> <x> <y> <width> <height> <text>
param([string]$Pdf,[int]$Width=2550)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $m=[System.WindowsRuntimeSystemExtensions].GetMethods()
  $asTaskOp=($m | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  $asTaskAct=($m | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
  function Await($op,[Type]$t){ $task=$asTaskOp.MakeGenericMethod($t).Invoke($null,@($op)); $task.Wait(-1)|Out-Null; $task.Result }
  function AwaitAct($a){ $task=$asTaskAct.Invoke($null,@($a)); $task.Wait(-1)|Out-Null }
  [void][Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
  [void][Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
  [void][Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]
  [void][Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
  [void][Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
  [void][Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]
  [void][Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics,ContentType=WindowsRuntime]
  [void][Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics,ContentType=WindowsRuntime]
  [void][Windows.Graphics.Imaging.BitmapTransform,Windows.Graphics,ContentType=WindowsRuntime]
  [void][Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
  [void][Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
  [void][Windows.Storage.FileAccessMode,Windows.Storage,ContentType=WindowsRuntime]
  $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
  if(-not $engine){ $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
  if(-not $engine){ "E\`tNO_OCR_LANGUAGE"; exit 0 }
  $max=[int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  if($Width -gt $max){ $Width=$max }
  "I\`tmax=$max width=$Width"
  $file=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Pdf)) ([Windows.Storage.StorageFile])
  $isPdf=$Pdf.ToLower().EndsWith('.pdf')
  if($isPdf){ $doc=Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument]); $pages=$doc.PageCount } else { $pages=1 }
  "I\`tpages=$pages"
  for($p=0;$p -lt $pages;$p++){
    if($isPdf){
      $page=$doc.GetPage($p)
      $stream=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
      $opt=[Windows.Data.Pdf.PdfPageRenderOptions]::new(); $opt.DestinationWidth=[uint32]$Width
      AwaitAct ($page.RenderToStreamAsync($stream,$opt))
    } else {
      # a photo: read it as it is, or shrunk so it is no wider than the scanner allows
      $stream=Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    }
    $dec=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    # photos from a phone are often stored sideways with a note to turn them: use the turned size
    $H=[int]$dec.OrientedPixelHeight; $W=[int]$dec.OrientedPixelWidth; $sc=1.0; $rw=[int]$dec.PixelWidth; $rh=[int]$dec.PixelHeight
    if(-not $isPdf -and $W -gt $max){ $sc=$max/$W; $W=[int]($W*$sc); $H=[int]($H*$sc); $rw=[int]($rw*$sc); $rh=[int]($rh*$sc) }
    # the text scanner takes pictures up to $max pixels tall, so tall pages are read in overlapping strips
    $tile=$max; $ov=140; $top=0
    while($top -lt $H){
      $h=[Math]::Min($tile,$H-$top)
      $tr=[Windows.Graphics.Imaging.BitmapTransform]::new()
      if($sc -lt 1){ $tr.ScaledWidth=[uint32]$rw; $tr.ScaledHeight=[uint32]$rh }
      $b=New-Object Windows.Graphics.Imaging.BitmapBounds
      $b.X=0; $b.Y=[uint32]$top; $b.Width=[uint32]$W; $b.Height=[uint32]$h
      $tr.Bounds=$b
      $bmp=Await ($dec.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,[Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied,$tr,[Windows.Graphics.Imaging.ExifOrientationMode]::RespectExifOrientation,[Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $res=Await ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
      $lo= if($top -eq 0){ -1 } else { $top + $ov/2 }
      $hi= if($top+$h -ge $H){ $H+1 } else { $top + $h - $ov/2 }
      foreach($line in $res.Lines){ foreach($w in $line.Words){
        $r=$w.BoundingRect; $y=$top+$r.Y; $yc=$y+$r.Height/2
        if($yc -ge $lo -and $yc -lt $hi){ "W\`t$p\`t$([int]$r.X)\`t$([int]$y)\`t$([int]$r.Width)\`t$([int]$r.Height)\`t$($w.Text)" }
      } }
      if($top+$h -ge $H){ break }
      $top=$top+$h-$ov
    }
  }
} catch { "E\`t$($_.Exception.Message)" }
`
ipcMain.handle('read-pdf', async (event, bytes, width, ext) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-pdf-'))
  const e = /^(pdf|jpg|jpeg|png|bmp|tif|tiff|gif|heic)$/i.test(ext || '') ? ext.toLowerCase() : 'pdf'
  const pdf = path.join(tmp, 'document.' + e), ps1 = path.join(tmp, 'read.ps1')
  try {
    fs.writeFileSync(pdf, Buffer.from(bytes))
    fs.writeFileSync(ps1, '﻿' + PS_READ_PDF, 'utf8')
    const out = await new Promise(resolve => execFile('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, pdf, String(width || 2550)],
      { maxBuffer: 64 * 1024 * 1024, timeout: 240000, windowsHide: true, encoding: 'utf8' },
      (err, stdout, stderr) => resolve({ err: err ? String(err.message || err) : '', stdout: stdout || '', stderr: stderr || '' })))
    const words = [], info = [], errors = []
    out.stdout.split(/\r?\n/).forEach(l => {
      const f = l.split('\t')
      if (f[0] === 'W' && f.length >= 7) words.push({ p: +f[1], x: +f[2], y: +f[3], w: +f[4], h: +f[5], t: f.slice(6).join(' ') })
      else if (f[0] === 'I') info.push(f.slice(1).join(' '))
      else if (f[0] === 'E') errors.push(f.slice(1).join(' '))
    })
    if (out.err) errors.push(out.err)
    if (out.stderr.trim()) errors.push(out.stderr.trim().slice(0, 500))
    try { fs.writeFileSync(path.join(__dirname, 'pdf-read-log.txt'), [new Date().toISOString(), 'width ' + width, ...info, ...errors, 'words ' + words.length, ...words.map(w => JSON.stringify(w))].join('\n')) } catch (e) {}
    return { ok: words.length > 0, words, info, errors }
  } catch (e) {
    return { ok: false, words: [], info: [], errors: [e.message] }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) {}
  }
})


// Pictures of a statement's pages, to show beside the Verify list (Windows' own PDF reader, nothing to install)
const PS_PDF_PAGES = `
param([string]$Pdf,[string]$Out,[int]$Width=1100)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $m=[System.WindowsRuntimeSystemExtensions].GetMethods()
  $asTaskOp=($m | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  $asTaskAct=($m | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
  function Await($op,[Type]$t){ $task=$asTaskOp.MakeGenericMethod($t).Invoke($null,@($op)); $task.Wait(-1)|Out-Null; $task.Result }
  function AwaitAct($a){ $task=$asTaskAct.Invoke($null,@($a)); $task.Wait(-1)|Out-Null }
  [void][Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
  [void][Windows.Storage.StorageFolder,Windows.Storage,ContentType=WindowsRuntime]
  [void][Windows.Storage.CreationCollisionOption,Windows.Storage,ContentType=WindowsRuntime]
  [void][Windows.Storage.FileAccessMode,Windows.Storage,ContentType=WindowsRuntime]
  [void][Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
  [void][Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
  [void][Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]
  [void][Windows.Graphics.Imaging.BitmapEncoder,Windows.Graphics,ContentType=WindowsRuntime]
  $file=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Pdf)) ([Windows.Storage.StorageFile])
  $doc=Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
  $folder=Await ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($Out)) ([Windows.Storage.StorageFolder])
  for($p=0;$p -lt $doc.PageCount;$p++){
    $page=$doc.GetPage($p)
    $sf=Await ($folder.CreateFileAsync("p$p.png",[Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
    $st=Await ($sf.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
    $opt=[Windows.Data.Pdf.PdfPageRenderOptions]::new(); $opt.DestinationWidth=[uint32]$Width
    $opt.BitmapEncoderId=[Windows.Graphics.Imaging.BitmapEncoder]::PngEncoderId
    AwaitAct ($page.RenderToStreamAsync($st,$opt)); $st.Dispose()
    "P\`t$p"
  }
} catch { "E\`t$($_.Exception.Message)" }
`
ipcMain.handle('pdf-pages', async (event, rel, width) => {
  const file = path.resolve(__dirname, String(rel || ''))
  if (!file.startsWith(ATT_DIR) || !fs.existsSync(file) || !/\.pdf$/i.test(file)) return { ok: false, pages: [], errors: ['no statement file'] }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-pages-'))
  try {
    const ps1 = path.join(tmp, 'pages.ps1'); fs.writeFileSync(ps1, '﻿' + PS_PDF_PAGES, 'utf8')
    const out = await new Promise(resolve => execFile('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, file, tmp, String(width || 1100)],
      { maxBuffer: 16 * 1024 * 1024, timeout: 120000, windowsHide: true, encoding: 'utf8' },
      (err, stdout, stderr) => resolve({ err: err ? String(err.message || err) : '', stdout: stdout || '', stderr: stderr || '' })))
    const pages = [], errors = []
    out.stdout.split(/\r?\n/).forEach(l => { const f = l.split('\t'); if (f[0] === 'E') errors.push(f.slice(1).join(' ')) })
    for (let p = 0; p < 200; p++) { const f = path.join(tmp, 'p' + p + '.png'); if (!fs.existsSync(f)) break; pages.push('data:image/png;base64,' + fs.readFileSync(f).toString('base64')) }
    if (out.err) errors.push(out.err)
    return { ok: pages.length > 0, pages, errors }
  } catch (e) { return { ok: false, pages: [], errors: [e.message] } }
  finally { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) {} }
})

// pdf.js (Mozilla, Apache 2.0) reads the text already inside a downloaded PDF — exact, no scanning
ipcMain.handle('lib-src', async (event, name) => {
  if (!['pdf.min.mjs', 'pdf.worker.min.mjs'].includes(name)) return ''
  try { return fs.readFileSync(path.join(__dirname, 'lib', name), 'utf8') } catch (e) { return '' }
})

// Printing and PDFs: the report is put in a hidden window and printed from there (no pop-up windows)
async function reportWindow(html){
  const tmp = path.join(os.tmpdir(), 'lb-report-' + Date.now() + '.html')
  fs.writeFileSync(tmp, html, 'utf8')
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false } })
  await w.loadFile(tmp)
  return { w, tmp }
}
ipcMain.handle('print-html', async (event, html) => {
  let r
  try {
    r = await reportWindow(String(html || ''))
    return await new Promise(resolve => r.w.webContents.print({ silent: false, printBackground: true }, (ok, why) => resolve({ ok, why: why || '' })))
  } catch (e) { return { ok: false, why: e.message } }
  finally { setTimeout(() => { try { r && r.w.close() } catch (e) {} try { r && fs.unlinkSync(r.tmp) } catch (e) {} }, 1500) }
})
ipcMain.handle('save-pdf', async (event, html, name) => {
  let r
  try {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const def = path.join(app.getPath('documents'), String(name || 'Report').replace(/[^\w .-]+/g, ' ').trim() + '.pdf')
    const pick = await dialog.showSaveDialog(parent, { title: 'Save the report as a PDF', defaultPath: def, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (pick.canceled || !pick.filePath) return { ok: false, canceled: true }
    r = await reportWindow(String(html || ''))
    const pdf = await r.w.webContents.printToPDF({ pageSize: 'Letter', printBackground: true, margins: { marginType: 'default' } })
    fs.writeFileSync(pick.filePath, pdf)
    shell.showItemInFolder(pick.filePath)
    return { ok: true, file: pick.filePath }
  } catch (e) { return { ok: false, why: e.message } }
  finally { setTimeout(() => { try { r && r.w.close() } catch (e) {} try { r && fs.unlinkSync(r.tmp) } catch (e) {} }, 500) }
})

// ── Automatic backups: a copy of every company's books, kept in Backups\Auto (last 30),
//    and also in a second folder Paul picks (Google Drive, a flash drive…) ──
const SETTINGS = path.join(__dirname, 'lb-settings.json')
const AUTO_DIR = path.join(__dirname, 'Backups', 'Auto')
function readSettings () { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')) } catch (e) { return {} } }
function writeSettings (s) { try { fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 1)) } catch (e) {} }
function stamp () { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}.${z(d.getMinutes())}` }
function bookFiles () {
  const list = []
  if (fs.existsSync(DATA_FILE)) list.push([DATA_FILE, 'landlordbooks-data.json'])
  if (fs.existsSync(CO_DIR)) fs.readdirSync(CO_DIR).filter(f => f.endsWith('.json')).forEach(f => list.push([path.join(CO_DIR, f), path.join('Companies', f)]))
  return list
}
function copyBooks (root, name) {
  const dest = path.join(root, name)
  bookFiles().forEach(([src, rel]) => { const to = path.join(dest, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(src, to) })
  // keep the newest 30
  const all = fs.readdirSync(root).filter(f => /^\d{4}-\d{2}-\d{2} \d{2}\.\d{2}$/.test(f)).sort()
  all.slice(0, Math.max(0, all.length - 30)).forEach(f => { try { fs.rmSync(path.join(root, f), { recursive: true, force: true }) } catch (e) {} })
  return dest
}
function doBackup () {
  const s = readSettings(), name = stamp(), out = { ok: true, when: new Date().toISOString(), local: '', extra: '', extraError: '' }
  try { fs.mkdirSync(AUTO_DIR, { recursive: true }); out.local = copyBooks(AUTO_DIR, name) } catch (e) { out.ok = false; out.error = e.message }
  if (s.backupDir) {
    try { if (!fs.existsSync(s.backupDir)) throw new Error('That folder isn\'t there right now (flash drive unplugged?)')
      const root = path.join(s.backupDir, 'LandlordBooks Backups'); fs.mkdirSync(root, { recursive: true }); out.extra = copyBooks(root, name)
    } catch (e) { out.extraError = e.message }
  }
  s.lastBackup = out; writeSettings(s)
  return out
}
ipcMain.handle('backup-now', async () => doBackup())
ipcMain.handle('backup-info', async () => {
  const s = readSettings(); let count = 0
  try { count = fs.readdirSync(AUTO_DIR).length } catch (e) {}
  return { last: s.lastBackup || null, backupDir: s.backupDir || '', count, autoDir: AUTO_DIR }
})
ipcMain.handle('backup-choose', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Where should LandlordBooks also keep backups?', properties: ['openDirectory', 'createDirectory'] })
  if (r.canceled || !r.filePaths[0]) return { ok: false }
  const s = readSettings(); s.backupDir = r.filePaths[0]; writeSettings(s)
  return { ok: true, backupDir: s.backupDir, backup: doBackup() }
})
ipcMain.handle('backup-clear-extra', async () => { const s = readSettings(); delete s.backupDir; writeSettings(s); return { ok: true } })
// back up when the app closes, and once a day when it opens
let backedUpOnQuit = false
app.on('before-quit', () => { if (!backedUpOnQuit) { backedUpOnQuit = true; try { doBackup() } catch (e) {} } })
app.whenReady().then(() => { setTimeout(() => { try { const l = readSettings().lastBackup; if (!l || Date.now() - new Date(l.when) > 20 * 3600 * 1000) doBackup() } catch (e) {} }, 15000) })

// ── Attachments (pictures of bills), kept in Attachments\<company> next to the app ──
const ATT_DIR = path.join(__dirname, 'Attachments')
ipcMain.handle('att-save', async (event, bytes, company, name) => {
  try {
    const dir = path.join(ATT_DIR, safeId(company) || 'atlas'); fs.mkdirSync(dir, { recursive: true })
    const clean = String(name || 'bill').replace(/[^A-Za-z0-9 ._-]/g, '_').slice(-80)
    const file = path.join(dir, new Date().toISOString().slice(0, 10) + ' ' + Date.now().toString(36) + ' ' + clean)
    fs.writeFileSync(file, Buffer.from(bytes))
    return { ok: true, rel: path.relative(__dirname, file) }
  } catch (e) { return { ok: false, msg: e.message } }
})
ipcMain.handle('att-open', async (event, rel) => {
  const file = path.resolve(__dirname, String(rel || ''))
  if (!file.startsWith(ATT_DIR) || !fs.existsSync(file)) return { ok: false, msg: 'That picture is not there anymore.' }
  const err = await shell.openPath(file); return { ok: !err, msg: err }
})


// ── Check email: a small window signs in to Gmail through the Atlas Google setup (read-only) and hands the
//    chosen bills and bank statements to LandlordBooks. Served from localhost, which that setup accepts. ──
const http = require('http')
let mailServer = null, mailPort = 0, mailWin = null
function startMailServer () {
  if (mailServer) return Promise.resolve(mailPort)
  return new Promise(resolve => {
    mailServer = http.createServer((req, res) => {
      if (req.url.split('?')[0] === '/lb-mail.html') {
        try { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(fs.readFileSync(path.join(__dirname, 'lb-mail.html'))) } catch (e) { res.writeHead(500); res.end('missing') }
      } else { res.writeHead(404); res.end() }
    })
    mailServer.listen(0, '127.0.0.1', () => { mailPort = mailServer.address().port; resolve(mailPort) })
  })
}
ipcMain.handle('mail-open', async () => {
  if (mailWin && !mailWin.isDestroyed()) { mailWin.focus(); return { ok: true } }
  const port = await startMailServer()
  const ses = session.fromPartition('persist:lbmail')
  // Google won't sign in inside a window that calls itself "Electron", so this window looks like plain Chrome
  ses.setUserAgent(ses.getUserAgent().replace(/\s*Electron\/\S+/, '').replace(/\s*landlordbooks\/\S+/i, ''))
  mailWin = new BrowserWindow({ width: 980, height: 760, parent: win, title: 'Check email', autoHideMenuBar: true,
    webPreferences: { session: ses, preload: path.join(__dirname, 'mail-preload.js'), contextIsolation: true, nodeIntegration: false } })
  mailWin.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { session: ses } } }))
  mailWin.loadURL(`http://localhost:${port}/lb-mail.html`)
  mailWin.on('closed', () => { mailWin = null })
  return { ok: true }
})
ipcMain.handle('mail-config', async () => {
  let firebase = null
  try { firebase = JSON.parse(fs.readFileSync(path.join(__dirname, 'lb-firebase.json'), 'utf8')) } catch (e) {}
  const s = readSettings()
  return { firebase, accounts: s.mailAccounts || [], seen: s.mailSeen || [] }
})
ipcMain.handle('mail-remember', async (event, a) => {
  const s = readSettings(); a = String(a || '').trim(); if (!a) return { ok: false }
  s.mailAccounts = [a, ...(s.mailAccounts || []).filter(x => x.toLowerCase() !== a.toLowerCase())].slice(0, 5); writeSettings(s); return { ok: true }
})
ipcMain.handle('mail-deliver', async (event, item) => { if (win && !win.isDestroyed()) win.webContents.send('mail-file', item); return { ok: true } })
ipcMain.handle('mail-finish', async (event, keys) => {
  const s = readSettings(); s.mailSeen = [...new Set([...(s.mailSeen || []), ...(keys || [])])].slice(-3000); writeSettings(s)
  if (win && !win.isDestroyed()) win.webContents.send('mail-done', (keys || []).length)
  if (mailWin && !mailWin.isDestroyed()) mailWin.close()
  return { ok: true }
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

// Start-menu shortcut, so Windows lists LandlordBooks as a program
app.whenReady().then(() => {
  if (process.platform !== 'win32') return
  try {
    app.setAppUserModelId('LandlordBooks')
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'LandlordBooks.lnk')
    const ico = path.join(__dirname, 'icon.ico')
    const opts = { target: process.execPath, args: '"' + __dirname + '"', cwd: __dirname, description: 'LandlordBooks', appUserModelId: 'LandlordBooks' }
    if (fs.existsSync(ico)) { opts.icon = ico; opts.iconIndex = 0 }
    shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', opts)
  } catch (e) {}
})
app.whenReady().then(createWindow)
app.on('window-all-closed', () => { app.quit() })
