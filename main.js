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
  $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
  if(-not $engine){ $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
  if(-not $engine){ "E\`tNO_OCR_LANGUAGE"; exit 0 }
  $max=[int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  if($Width -gt $max){ $Width=$max }
  "I\`tmax=$max width=$Width"
  $file=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Pdf)) ([Windows.Storage.StorageFile])
  $doc=Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
  "I\`tpages=$($doc.PageCount)"
  for($p=0;$p -lt $doc.PageCount;$p++){
    $page=$doc.GetPage($p)
    $stream=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    $opt=[Windows.Data.Pdf.PdfPageRenderOptions]::new(); $opt.DestinationWidth=[uint32]$Width
    AwaitAct ($page.RenderToStreamAsync($stream,$opt))
    $dec=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $H=[int]$dec.PixelHeight; $W=[int]$dec.PixelWidth
    # the text scanner takes pictures up to $max pixels tall, so tall pages are read in overlapping strips
    $tile=$max; $ov=140; $top=0
    while($top -lt $H){
      $h=[Math]::Min($tile,$H-$top)
      $tr=[Windows.Graphics.Imaging.BitmapTransform]::new()
      $b=New-Object Windows.Graphics.Imaging.BitmapBounds
      $b.X=0; $b.Y=[uint32]$top; $b.Width=[uint32]$W; $b.Height=[uint32]$h
      $tr.Bounds=$b
      $bmp=Await ($dec.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,[Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied,$tr,[Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,[Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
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
ipcMain.handle('read-pdf', async (event, bytes, width) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-pdf-'))
  const pdf = path.join(tmp, 'statement.pdf'), ps1 = path.join(tmp, 'read.ps1')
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
    try { fs.writeFileSync(path.join(__dirname, 'pdf-read-log.txt'), [new Date().toISOString(), 'width ' + width, ...info, ...errors, 'words ' + words.length, ...words.slice(0, 60).map(w => JSON.stringify(w))].join('\n')) } catch (e) {}
    return { ok: words.length > 0, words, info, errors }
  } catch (e) {
    return { ok: false, words: [], info: [], errors: [e.message] }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) {}
  }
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
