import type { NativePad } from '../shared/native-gamepad.ts'

/**
 * Runs in the EmulatorJS document's main world. Keep this function independent
 * of the preload's module scope so Electron can serialize it.
 */
export function installNativePlayerGamepads(): void {
  type Pad = {
    id: string
    index: number
    connected: boolean
    mapping: 'standard'
    timestamp: number
    axes: number[]
    buttons: { pressed: boolean; touched: boolean; value: number }[]
  }
  type Bindings = Record<number, { value2?: string | number }>
  type Emulator = {
    started?: boolean
    controls?: Record<number, Bindings>
    checkGamepadInputs?: () => void
    gamepadSelection?: string[]
    gamepad?: { gamepads?: { index: number }[] }
  }
  const page = globalThis as unknown as {
    EJS_emulator?: Emulator
    navigator: { getGamepads(): (Pad | null)[] }
    rommixPlayerPads: { read(): NativePad[] | null }
    requestAnimationFrame(callback: (time: number) => void): void
    dispatchEvent(event: Event): void
    addEventListener(type: string, listener: (event: Event) => void, capture: boolean): void
  }
  const chromiumGetGamepads = page.navigator.getGamepads.bind(page.navigator)
  const slots: ({ nativeIndex: number; pad: Pad; first?: Pad } | null)[] = []
  let usingNative = false
  page.navigator.getGamepads = () => {
    if (!usingNative) return chromiumGetGamepads()
    const emulator = page.EJS_emulator
    // The 4.2.3 handler polls once in its constructor, before subscribing to
    // connections. Let it discover already active pads on its next poll.
    if (emulator?.gamepadSelection && !emulator.gamepad) return []
    const known = emulator?.gamepad?.gamepads
    return slots.map((slot) => {
      if (!slot) return null
      const { pad } = slot
      if (!Array.isArray(known)) return pad
      // The first sample becomes the handler's baseline. Preserve the press
      // that connected this pad (often P2 Start) until it can see an edge.
      if (!known.some((one) => one?.index === pad.index)) {
        slot.first ??= pad
        return {
          ...pad,
          axes: pad.axes.map(() => 0),
          buttons: pad.buttons.map(() => ({ pressed: false, touched: false, value: 0 }))
        }
      }
      const sample = slot.first ?? pad
      slot.first = undefined
      return sample
    })
  }

  // EmulatorJS 4.2.3 ships with empty bindings for players 2–4. Once per
  // session, supply only gameplay buttons for otherwise unconfigured seats.
  let configured: Emulator | undefined
  const configurePlayers = (): void => {
    const emulator = page.EJS_emulator
    if (!emulator?.started || emulator === configured || !emulator.controls?.[0]) return
    configured = emulator
    const controls = emulator.controls
    let changed = false
    for (let player = 1; player < 4; player++) {
      const target = controls[player]
      if (!target || Object.keys(target).length) continue
      for (let button = 0; button < 24; button++) {
        const value2 = controls[0][button]?.value2
        if (value2 === undefined || value2 === '') continue
        target[button] = { value2 }
        changed = true
      }
    }
    if (changed) emulator.checkGamepadInputs?.()
  }

  for (const type of ['gamepadconnected', 'gamepaddisconnected']) {
    page.addEventListener(
      type,
      (event) => {
        if (usingNative && event.isTrusted) event.stopImmediatePropagation()
      },
      true
    )
  }
  const announce = (type: string, pad: Pad): void => {
    const event = new Event(type)
    Object.defineProperty(event, 'gamepad', { value: pad })
    page.dispatchEvent(event)
  }

  const poll = (time: number): void => {
    const incoming = page.rommixPlayerPads.read()
    const wasNative = usingNative
    usingNative = incoming !== null
    const connected = incoming ?? []
    if (connected.length > 1) configurePlayers()
    const indices = new Set(connected.map((pad) => pad.index))
    const removed: Pad[] = []
    const added: Pad[] = []
    slots.forEach((slot, index) => {
      if (!slot || indices.has(slot.nativeIndex)) return
      slots[index] = null
      slot.pad.connected = false
      removed.push(slot.pad)
    })
    for (const input of connected) {
      const slot = slots.find((one) => one?.nativeIndex === input.index)
      const hole = slots.indexOf(null)
      const index = slot?.pad.index ?? (hole < 0 ? slots.length : hole)
      const pad: Pad = {
        id: input.name,
        index,
        connected: true,
        mapping: 'standard',
        timestamp: time,
        axes: [input.axes[0], input.axes[1], input.axes[2] ?? 0, input.axes[3] ?? 0],
        buttons: input.buttons.map((pressed, button) => {
          const analog = button === 6 || button === 7 ? input.triggers?.[button - 6] : undefined
          const value = analog ?? (pressed ? 1 : 0)
          return { pressed, touched: value > 0, value }
        })
      }
      slots[index] = { nativeIndex: input.index, pad, first: slot?.first }
      if (!slot) added.push(pad)
    }
    for (const pad of removed) announce('gamepaddisconnected', pad)
    for (const pad of added) announce('gamepadconnected', pad)
    if (wasNative && !usingNative) {
      for (const pad of chromiumGetGamepads()) {
        if (pad?.connected) announce('gamepadconnected', pad)
      }
    }
    page.requestAnimationFrame(poll)
  }
  page.requestAnimationFrame(poll)
}
