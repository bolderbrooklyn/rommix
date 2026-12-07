import { PlayerExitHold } from '@shared/hold'
import type { NativeGamepads, NativePad } from '@shared/native-gamepad'

const START = 9
const GUIDE = 16

function used(pad: NativePad): boolean {
  return (
    pad.buttons.some((down, button) => down && button !== GUIDE) ||
    pad.axes.some((axis) => Math.abs(axis) > 0.55)
  )
}

/**
 * EmulatorJS assigns the first controller it sees to player 1. Expose pads
 * as they are used so an idle Steam Input device cannot take that seat.
 * Keep the order when RomM reloads the document on entering an isolated core.
 */
export class PlayerNativeInput {
  private order: number[] = []
  private hold = new PlayerExitHold()
  private released = false
  private last = -Infinity

  pause(): void {
    this.released = false
    this.last = -Infinity
    this.hold = new PlayerExitHold()
  }

  read(state: NativeGamepads, now = performance.now()): { state: NativeGamepads; exit: boolean } {
    if (!state.available) {
      this.pause()
      return { state, exit: false }
    }
    if (now - this.last > 1000) this.pause()
    this.last = now
    if (!this.released) {
      // Ignore a button carried from the window that opened this player.
      this.released = state.pads.every((pad) => !pad.buttons.some(Boolean))
      if (!this.released) return { state: { available: true, pads: [] }, exit: false }
    }

    const visible = state.pads.filter((pad) => !pad.playerHidden)
    const byIndex = new Map(visible.map((pad) => [pad.index, pad]))
    this.order = this.order.filter((index) => byIndex.has(index))
    for (const pad of visible) {
      if (used(pad) && !this.order.includes(pad.index)) this.order.push(pad.index)
    }
    const pads = this.order.flatMap((index) => byIndex.get(index) ?? [])

    // The first remaining player owns exit. Other players still send Start
    // to the game, including when they hold it through a disconnect.
    const first = pads[0]
    const exit = this.hold.read(first?.index, first?.buttons[START] === true, now)
    // Availability describes the input source. It may have no active pads yet.
    return { state: { available: true, pads }, exit }
  }
}
