import { Arch, Platform, build } from 'electron-builder'
import { readdir, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { prepareDesktopApp } from './prepare-app.mjs'

const output = 'dist-windows'
const { appDir, devDependencies } = await prepareDesktopApp(output)

async function recordInstalledFiles({ appOutDir }) {
  const files = []
  const directories = []
  for (const entry of await readdir(appOutDir, { recursive: true, withFileTypes: true })) {
    const path = relative(appOutDir, join(entry.parentPath, entry.name)).replaceAll('/', '\\')
    if (/["$\r\n]/.test(path)) throw new Error('Invalid name in the Windows application bundle')
    if (entry.isFile()) files.push(path)
    if (entry.isDirectory()) directories.push(path)
  }
  const remove = (instruction, path) => `  ${instruction} "$INSTDIR\\${path}"`
  await writeFile(join(output, 'electron-files.nsh'), [
    '!macro removeElectronFiles',
    ...files.sort().map((path) => remove('Delete', path)),
    ...directories.sort().reverse().map((path) => remove('RMDir', path)),
    '!macroend',
    '',
  ].join('\n'))
}

await build({
  targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
  publish: 'never',
  config: {
    appId: 'com.littleboylinlin.newworld',
    productName: 'New World',
    electronVersion: devDependencies.electron,
    electronLanguages: ['en-US'],
    directories: { app: appDir, output, buildResources: 'desktop' },
    // The renderer is already bundled and the desktop shell uses only Electron and Node APIs.
    fileAssociations: [{ ext: 'newworld', name: 'New_World Project', description: 'New_World novel project', role: 'Viewer', mimeType: 'application/vnd.newworld.project+zip' }],
    beforeBuild: () => false,
    afterPack: recordInstalledFiles,
    publish: null,
    win: {
      icon: 'desktop/icon.ico',
      artifactName: 'New-World-Setup-${version}-${arch}.${ext}',
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      createDesktopShortcut: false,
      installerLanguages: ['en_US', 'zh_CN'],
      displayLanguageSelector: false,
      deleteAppDataOnUninstall: false,
      differentialPackage: false,
      include: 'desktop/installer.nsh',
    },
  },
})
