// QR Model 2, version 8-L. Its two equal blocks leave room for both maximal DNS labels.
const size = 49
const dataPerBlock = 97
const parityPerBlock = 24
const label = '[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?'
const privateUrl = new RegExp(`^https://${label}\\.${label}\\.ts\\.net:10443/(?![\\s\\S])`)

function multiply(left: number, right: number) {
  let product = 0
  while (right) {
    if (right & 1) product ^= left
    left <<= 1
    if (left & 256) left ^= 0x11d
    right >>>= 1
  }
  return product
}

function parity(data: number[]) {
  let generator = [1]
  let root = 1
  for (let i = 0; i < parityPerBlock; i++) {
    const next = Array<number>(generator.length + 1).fill(0)
    for (let j = 0; j < generator.length; j++) {
      next[j] ^= generator[j]
      next[j + 1] ^= multiply(generator[j], root)
    }
    generator = next
    root = multiply(root, 2)
  }
  const remainder = [...data, ...Array<number>(parityPerBlock).fill(0)]
  for (let i = 0; i < data.length; i++) {
    const factor = remainder[i]
    for (let j = 0; j < generator.length; j++) {
      remainder[i + j] ^= multiply(generator[j], factor)
    }
  }
  return remainder.slice(data.length)
}

function codewords(url: string) {
  const bits: number[] = []
  function append(value: number, length: number) {
    for (let shift = length - 1; shift >= 0; shift--) bits.push(value >>> shift & 1)
  }
  append(4, 4) // Byte mode.
  append(url.length, 8)
  for (const char of url) append(char.charCodeAt(0), 8)
  append(0, 4) // Terminator also aligns this byte-mode segment to a whole byte.
  const data: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    data.push(bits.slice(i, i + 8).reduce((value, bit) => value * 2 + bit, 0))
  }
  for (let pad = 0; data.length < 2 * dataPerBlock; pad++) {
    data.push(pad % 2 ? 0x11 : 0xec)
  }
  const first = data.slice(0, dataPerBlock)
  const second = data.slice(dataPerBlock)
  const eccFirst = parity(first)
  const eccSecond = parity(second)
  return [...first.flatMap((word, i) => [word, second[i]]),
    ...eccFirst.flatMap((word, i) => [word, eccSecond[i]])]
}

const masks = [
  (x: number, y: number) => (x + y) % 2 === 0,
  (_x: number, y: number) => y % 2 === 0,
  (x: number) => x % 3 === 0,
  (x: number, y: number) => (x + y) % 3 === 0,
  (x: number, y: number) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x: number, y: number) => x * y % 2 + x * y % 3 === 0,
  (x: number, y: number) => (x * y % 2 + x * y % 3) % 2 === 0,
  (x: number, y: number) => ((x + y) % 2 + x * y % 3) % 2 === 0,
]

function matrix(words: number[], mask: number) {
  const modules = Array.from({length: size}, () => Array<boolean>(size).fill(false))
  const fixed = Array.from({length: size}, () => Array<boolean>(size).fill(false))
  function set(x: number, y: number, dark: boolean) {
    if (x < 0 || y < 0 || x >= size || y >= size) return
    modules[y][x] = dark
    fixed[y][x] = true
  }
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const radius = Math.max(Math.abs(dx), Math.abs(dy))
        set(cx + dx, cy + dy, radius !== 2 && radius !== 4)
      }
    }
  }
  for (const [cx, cy] of [[24, 6], [6, 24], [24, 24], [42, 24], [24, 42], [42, 42]]) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
      }
    }
  }

  const version = 0x085bc // Version 8 and its BCH check bits.
  for (let i = 0; i < 18; i++) {
    const x = size - 11 + i % 3
    const y = Math.floor(i / 3)
    const dark = (version >>> i & 1) !== 0
    set(x, y, dark)
    set(y, x, dark)
  }
  const formatData = 8 | mask // L error correction.
  let formatRemainder = formatData << 10
  for (let i = 14; i >= 10; i--) {
    if (formatRemainder >>> i & 1) formatRemainder ^= 0x537 << (i - 10)
  }
  const format = ((formatData << 10) | formatRemainder) ^ 0x5412
  for (let i = 0; i < 15; i++) {
    const dark = (format >>> i & 1) !== 0
    if (i < 8) {
      set(8, i < 6 ? i : i + 1, dark)
      set(size - i - 1, 8, dark)
    } else {
      set(i === 8 ? 7 : 14 - i, 8, dark)
      set(8, size - 15 + i, dark)
    }
  }
  set(8, size - 8, true)

  let index = 0
  let upwards = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right--
    for (let row = 0; row < size; row++) {
      const y = upwards ? size - row - 1 : row
      for (const x of [right, right - 1]) {
        if (fixed[y][x]) continue
        const dark = (words[index >>> 3] >>> (7 - index % 8) & 1) !== 0
        modules[y][x] = dark !== masks[mask](x, y)
        index++
      }
    }
    upwards = !upwards
  }
  return modules
}

function linePenalty(line: boolean[]) {
  let penalty = 0
  let run = 0
  let previous: boolean | undefined
  let window = 0
  for (let i = 0; i < line.length; i++) {
    const dark = line[i]
    run = dark === previous ? run + 1 : 1
    if (run >= 5) penalty += run === 5 ? 3 : 1
    previous = dark
    window = (window << 1 | Number(dark)) & 0x7ff
    if (i >= 10 && (window === 0b10111010000 || window === 0b00001011101)) penalty += 40
  }
  return penalty
}

function penalty(modules: boolean[][]) {
  let result = 0
  let darkCount = 0
  for (let y = 0; y < size; y++) {
    result += linePenalty(modules[y]) + linePenalty(modules.map(row => row[y]))
    for (let x = 0; x < size; x++) {
      const dark = modules[y][x]
      if (dark) darkCount++
      if (x > 0 && y > 0 && dark === modules[y][x - 1] &&
          dark === modules[y - 1][x] && dark === modules[y - 1][x - 1]) result += 3
    }
  }
  return result + Math.floor(Math.abs(100 * darkCount / (size * size) - 50) / 5) * 10
}

export function connectQr(url: string): boolean[][] {
  if (!privateUrl.test(url)) throw new RangeError('Invalid private HTTPS URL')
  const words = codewords(url)
  let best = matrix(words, 0)
  let lowest = penalty(best)
  for (let mask = 1; mask < masks.length; mask++) {
    const candidate = matrix(words, mask)
    const score = penalty(candidate)
    if (score < lowest) {
      lowest = score
      best = candidate
    }
  }
  return best
}
