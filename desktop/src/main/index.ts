import { app, BrowserWindow, dialog, ipcMain, nativeImage, screen } from 'electron'
import { join } from 'path'
import { ConfigStore } from './modules/ConfigStore'
import { StateManager } from './modules/StateManager'
import { TrayManager } from './modules/TrayManager'
import { selectArea } from './modules/AreaSelector'
import { ensureDesktopRegistered } from './modules/DesktopRegistrar'
import { openPairingWindow } from './modules/PairingWindow'
import { requestScreenPermission, getScreenPermissionStatus } from './modules/ScreenScanner'
import { IPC, AppConfig } from '../shared/ipc-types'

// Start as a background/accessory app — no dock icon, no cmd+tab entry.
// setActivationPolicy is macOS-only; on other platforms this is a no-op.
if (process.platform === 'darwin') {
  app.setActivationPolicy('accessory')
}

let configWindow: BrowserWindow | null = null

function createConfigWindow(): void {
  if (process.platform === 'darwin') {
    app.setActivationPolicy('regular')
  }

  configWindow = new BrowserWindow({
    width: 400,
    height: 650,
    resizable: false,
    title: 'Focus — Settings',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    },
    icon: nativeImage.createEmpty()
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    configWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    configWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  configWindow.on('closed', () => {
    configWindow = null
    if (process.platform === 'darwin') {
      app.setActivationPolicy('accessory')
    }
  })
}

app.whenReady().then(async () => {
  const config = new ConfigStore()

  // Register with the Focus server in the background; never blocks startup.
  ensureDesktopRegistered(config)

  const state = new StateManager(config)

  const tray = new TrayManager(state, config, () => {
    if (configWindow) {
      configWindow.focus()
    } else {
      createConfigWindow()
    }
  })

  ipcMain.handle(IPC.GET_STATE, () => state.current)
  ipcMain.handle(IPC.TOGGLE, () => state.toggle())
  ipcMain.handle(IPC.FORCE_MONITORING, () => state.forceMonitoring())
  ipcMain.handle(IPC.GET_CONFIG, () => config.get())
  ipcMain.handle(IPC.SET_CONFIG, (_event, partial: Partial<AppConfig>) => {
    config.set(partial)
    state.applyConfig(partial)
  })
  ipcMain.handle(IPC.START_AREA_SELECTION, async () => {
    configWindow?.hide()
    const area = await selectArea()
    configWindow?.show()
    if (area) {
      // Replace any existing watch area for the same display, otherwise append.
      const existing = config.get().watchAreas.filter((wa) => wa.displayId !== area.displayId)
      config.set({ watchAreas: [...existing, area] })
    }
    return area
  })
  ipcMain.handle(IPC.GET_DISPLAYS, () => {
    const displays = screen.getAllDisplays()
    const primaryId = screen.getPrimaryDisplay().id
    return displays.map((d, i) => ({ id: d.id, index: i, primary: d.id === primaryId }))
  })
  ipcMain.handle(IPC.GET_DESKTOP_ID, () => config.getServerCredentials().desktopId)
  ipcMain.handle(IPC.PAIR_DEVICE, async () => openPairingWindow(config))
  ipcMain.handle(IPC.GET_SCREEN_PERMISSION, () => getScreenPermissionStatus())
  ipcMain.handle(IPC.OPEN_SCREEN_SETTINGS, () => requestScreenPermission())
  ipcMain.handle(IPC.RESET_APP_DATA, async () => {
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      buttons: ['Cancel', 'Reset and restart'],
      defaultId: 0,
      cancelId: 0,
      message: 'Reset all Focus data?',
      detail:
        'Settings, watch areas and this device\'s registration will be erased. ' +
        'Telegram will need to be paired again. Focus will restart as if it were the first launch.'
    }
    const { response } = configWindow
      ? await dialog.showMessageBox(configWindow, options)
      : await dialog.showMessageBox(options)
    if (response !== 1) return false
    state.shutdown()
    config.reset()
    app.relaunch()
    app.exit(0)
    return true
  })

  state.on('stateChanged', (newState) => {
    tray.update(newState)
    configWindow?.webContents.send(IPC.STATE_CHANGED, newState)
  })
  state.on('screenPermissionDenied', () => {
    configWindow?.webContents.send(IPC.SCREEN_PERMISSION_DENIED)
  })

  // Toggle after listeners are wired so the initial 'active' state propagates to the tray.
  state.toggle()

  app.on('window-all-closed', () => { /* keep running as tray app */ })
  app.on('before-quit', () => {
    state.shutdown()
    tray.destroy()
  })
})
