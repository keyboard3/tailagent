export type Point = {x: number, y: number}
export type Rect = Point & {width: number, height: number}
export type Camera = {scale: number, x: number, y: number}

const width = 1600
const height = 900

export function localPoint(client: Point, viewport: Rect, rotation: 0 | 90 | -90): Point {
  const x = client.x - viewport.x
  const y = client.y - viewport.y
  if (rotation === 90) return {x: y, y: viewport.width - x}
  if (rotation === -90) return {x: viewport.height - y, y: x}
  return {x, y}
}

function fit(area: Rect) {
  return Math.max(0, Math.min(area.width / width, area.height / height))
}

function boundedScale(scale: number) {
  return Math.min(4, Math.max(1, scale))
}

function offset(value: number, overflow: number) {
  if (overflow <= 0) return 0
  return Math.max(-overflow / 2, Math.min(overflow / 2, value))
}

export function constrain(area: Rect, camera: Camera): Camera {
  const scale = boundedScale(camera.scale)
  const ratio = fit(area) * scale
  return {
    scale,
    x: offset(camera.x, width * ratio - area.width),
    y: offset(camera.y, height * ratio - area.height),
  }
}

export function frame(area: Rect, camera: Camera): Rect {
  const {scale, x, y} = constrain(area, camera)
  const ratio = fit(area) * scale
  return {
    x: area.x + (area.width - width * ratio) / 2 + x,
    y: area.y + (area.height - height * ratio) / 2 + y,
    width: width * ratio,
    height: height * ratio,
  }
}

export function zoomAt(area: Rect, camera: Camera, from: Point, to: Point, scale: number): Camera {
  const current = constrain(area, camera)
  const next = boundedScale(scale)
  const factor = next / current.scale
  const cx = area.x + area.width / 2
  const cy = area.y + area.height / 2
  return constrain(area, {
    scale: next,
    x: to.x - cx - (from.x - cx - current.x) * factor,
    y: to.y - cy - (from.y - cy - current.y) * factor,
  })
}

export function desktopPoint(point: Point, rect: Rect): Point | null {
  if (!(point.x >= rect.x && point.x < rect.x + rect.width &&
        point.y >= rect.y && point.y < rect.y + rect.height)) return null
  return {
    x: Math.min(width - 1, Math.floor((point.x - rect.x) * width / rect.width)),
    y: Math.min(height - 1, Math.floor((point.y - rect.y) * height / rect.height)),
  }
}
