import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { NativeGamepads, NativePad } from '@shared/native-gamepad'
import { PlayerNativeInput } from './player-input.ts'

const pad = (index: number, ...pressed: number[]): NativePad => ({
  index,
  name: `Pad ${index}`,
  buttons: Array.from({ length: 17 }, (_, button) => pressed.includes(button)),
  axes: [0, 0, 0, 0]
})

const state = (...pads: NativePad[]): NativeGamepads => ({ available: true, pads })

test('the first controller used in the player gets the first slot, ahead of idle pads', () => {
  const input = new PlayerNativeInput()
  const idle = pad(0)
  // This press opened the player in Remix and must not select a controller.
  assert.deepEqual(input.read(state(pad(0, 0), pad(3)), 0).state.pads, [])
  assert.deepEqual(input.read(state(idle, pad(3)), 100).state.pads, [])
  const active = pad(3, 0)
  assert.deepEqual(input.read(state(idle, active), 200).state.pads, [active])
  const second = pad(0, 12)
  assert.deepEqual(input.read(state(second, pad(3)), 300).state.pads, [pad(3), second])
  // Refocusing the same player does not reorder the controllers.
  input.pause()
  assert.deepEqual(input.read(state(idle, pad(3)), 500).state.pads, [pad(3), idle])
})

test('Start hold exits from the same controller, independently of player order', () => {
  const input = new PlayerNativeInput()
  input.read(state(pad(0), pad(3)), 0)
  for (const t of [200, 500, 800, 1100]) {
    assert.equal(input.read(state(pad(0, 9), pad(3)), t).exit, false)
  }
  for (const t of [1400, 1700, 2000, 2300, 2600]) {
    assert.equal(input.read(state(pad(0), pad(3, 9)), t).exit, false)
  }
  const held = input.read(state(pad(0), pad(3, 9)), 2900)
  assert.equal(held.exit, true)
  assert.deepEqual(held.state.pads, [pad(0), pad(3, 9)])
  assert.equal(input.read(state(pad(0), pad(3, 9)), 4000).exit, false)
})

test('Start joins in either order without seating a Steam-managed physical copy', () => {
  for (const [first, second] of [
    [2, 3],
    [3, 2]
  ]) {
    const input = new PlayerNativeInput()
    const frame = (active?: number) => {
      const read = (index: number) => (index === active ? pad(index, 9) : pad(index))
      return state(pad(0), { ...read(2), index: 1, playerHidden: true }, read(2), read(3))
    }
    input.read(frame(), 0)
    assert.deepEqual(input.read(frame(first), 100).state.pads, [pad(first, 9)])
    input.read(frame(), 200)
    assert.deepEqual(input.read(frame(second), 300).state.pads, [pad(first), pad(second, 9)])
    assert.deepEqual(input.read(state(pad(1, 0)), 400).state.pads, [pad(1, 0)])
  }
})
