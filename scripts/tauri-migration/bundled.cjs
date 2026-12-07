const { app } = require('electron')
const { readSnapshot } = require('./reader.cjs')

function argument(name) {
  return process.argv.find((arg) => arg.startsWith(name + '='))?.slice(name.length + 1)
}

app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-component-update')
app.on('session-created', (partition) => {
  partition.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_, done) => done({ cancel: true }))
})

void readSnapshot(argument('--nw-copy'), argument('--nw-stage')).then(() => app.exit(0), () => app.exit(1))
