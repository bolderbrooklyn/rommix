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

test('only the first active player can leave, even with idle and mirrored pads', () => {
  for (const [first, second] of [
    [3, 2],
    [2, 3]
  ]) {
    const input = new PlayerNativeInput()
    const mirror = { ...pad(1, 9), playerHidden: true }
    input.read(state(pad(0), pad(1), pad(2), pad(3)), 0)
    input.read(state(pad(0), pad(first, 0), pad(second)), 100)
    for (const t of [200, 950, 1700, 2500]) {
      const frame = input.read(state(pad(0), mirror, pad(second, 9), pad(first)), t)
      assert.deepEqual(frame.state.pads, [pad(first), pad(second, 9)])
      assert.equal(frame.exit, false)
    }
    const both = state(pad(second, 9), pad(first, 9))
    assert.equal(input.read(both, 2600).exit, false)
    assert.equal(input.read(both, 3400).exit, false)
    assert.equal(input.read(both, 4099).exit, false)
    assert.equal(input.read(both, 4100).exit, true)
    assert.equal(input.read(both, 5200).exit, false)
  }
})

test('disconnect hands exit to the next player only after releasing an existing press', () => {
  const input = new PlayerNativeInput()
  input.read(state(pad(8), pad(5)), 0)
  input.read(state(pad(8, 9), pad(5)), 100)
  input.read(state(pad(8, 9), pad(5, 9)), 900)
  for (const t of [1000, 1600, 2400, 3200]) {
    const frame = input.read(state(pad(5, 9), pad(1, 0)), t)
    assert.equal(frame.exit, false)
    assert.deepEqual(frame.state.pads, [pad(5, 9), pad(1, 0)])
  }
  input.read(state(pad(5), pad(1)), 3300)
  const held = state(pad(1), pad(5, 9))
  assert.equal(input.read(held, 3400).exit, false)
  assert.equal(input.read(held, 4200).exit, false)
  assert.equal(input.read(held, 4900).exit, true)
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
