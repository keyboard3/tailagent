import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../web/src/landscape/geometry.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022},
}).outputText
const {localPoint, frame, constrain, zoomAt, desktopPoint} =
  await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'))

const area = {x: 30, y: 10, width: 800, height: 450}
const home = {scale: 1, x: 0, y: 0}

test('undoes CSS rotation relative to the visible viewport', () => {
  const viewport = {x: 10, y: 40, width: 390, height: 844}
  const client = {x: 70, y: 240}
  assert.deepEqual(localPoint(client, viewport, 0), {x: 60, y: 200})
  assert.deepEqual(localPoint(client, viewport, 90), {x: 200, y: 330})
  assert.deepEqual(localPoint(client, viewport, -90), {x: 644, y: 60})
})

test('centers the desktop and locks each axis until it overflows', () => {
  const wide = {...area, width: 1000}
  const tall = {...area, height: 600}
  assert.deepEqual(frame(wide, home), {...area, x: 130})
  assert.deepEqual(frame(tall, home), {...area, y: 85})
  assert.deepEqual(constrain(wide, {scale: 1.25, x: 99, y: -200}), {scale: 1.25, x: 0, y: -56.25})
  assert.deepEqual(constrain(tall, {scale: 1.25, x: 200, y: 50}), {scale: 1.25, x: 100, y: 0})
  assert.deepEqual(constrain(area, {scale: 0, x: 50, y: -90}), home)
  assert.deepEqual(constrain(area, {scale: 8, x: -2000, y: 900}), {scale: 4, x: -1200, y: 675})
})

test('pinch and drag keep the desktop anchor under the moving midpoint within limits', () => {
  const from = {x: 230, y: 135}
  const to = {x: 260, y: 145}
  const anchor = desktopPoint(from, frame(area, home))
  const pinch = zoomAt(area, home, from, to, 2)
  assert.deepEqual(pinch, {scale: 2, x: 230, y: 110})
  assert.deepEqual(desktopPoint(to, frame(area, pinch)), anchor)
  const drag = zoomAt(area, pinch, to, from, 2)
  assert.deepEqual(drag, {scale: 2, x: 200, y: 100})
  const zoom = zoomAt(area, drag, from, from, 10)
  assert.deepEqual(desktopPoint(from, frame(area, zoom)), anchor)
  assert.deepEqual(zoomAt(area, zoom, from, to, 0.5), home)
})

test('maps interior pixels and rejects letterboxing, exclusive edges and empty frames', () => {
  assert.deepEqual(desktopPoint({x: 30, y: 10}, area), {x: 0, y: 0})
  assert.deepEqual(desktopPoint({x: 829.9, y: 459.9}, area), {x: 1599, y: 899})
  for (const point of [{x: 29, y: 10}, {x: 30, y: 9}, {x: 830, y: 10}, {x: 30, y: 460}]) {
    assert.equal(desktopPoint(point, area), null)
  }
  assert.equal(desktopPoint(area, {...area, width: 0}), null)
})
