import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

export function buildGamepad(arch, destination) {
  const goarch = { x64: 'amd64', arm64: 'arm64' }[arch]
  if (!goarch) throw new Error(`Unsupported Linux gamepad architecture: ${arch}`)
  execFileSync(
    'go',
    ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', destination, '.'],
    {
      cwd: resolve(import.meta.dirname, '../src/main/input/gamepad'),
      env: { ...process.env, GOOS: 'linux', GOARCH: goarch, CGO_ENABLED: '0' },
      stdio: 'inherit'
    }
  )
}

if (import.meta.main && process.platform === 'linux') {
  buildGamepad(process.arch, resolve(import.meta.dirname, '../out/linux-gamepad'))
}
