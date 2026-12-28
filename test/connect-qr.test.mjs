import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../web/src/connectQr.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022},
}).outputText
const {connectQr} = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'))

test('encodes private URLs as standard version 8-L byte-mode matrices', () => {
  // Reference matrices generated independently with qrcode 1.5.4, in masks 0, 4 and 2.
  const vectors = [
    ['https://a.b.ts.net:10443/', '9b754584125469407e0211a0e3c50b45e05a06b3bbc30278d6857bd1eb295448'],
    ['https://workstation-1.my-tailnet.ts.net:10443/', '0b369109dac0e9b526aaf8af3305a8c8637b71eb56bcbe5805101e5c02e9ba48'],
    ['https://' + 'a'.repeat(63) + '.' + 'b'.repeat(63) + '.ts.net:10443/', '2f01b2d634350acf4b77081f00c9d5f25a68ebaa626d3b778610408075a01c0e'],
  ]
  for (const [url, expectedHash] of vectors) {
    const matrix = connectQr(url)
    assert.equal(matrix.length, 49)
    assert.ok(matrix.every(row => row.length === 49 && row.every(cell => typeof cell === 'boolean')))
    const actualHash = createHash('sha256').update(matrix.flat().map(Number).join('')).digest('hex')
    assert.equal(actualHash, expectedHash)
  }
})

test('rejects URLs outside the private Serve root', () => {
  const invalid = [
    'http://a.b.ts.net:10443/',
    'https://a.b.ts.net/',
    'https://a.b.ts.net:10444/',
    'https://a.b.ts.net:10443',
    'https://a.b.ts.net:10443/path',
    'https://a.b.ts.net:10443/?test=1',
    'https://a.b.ts.net:10443/#fragment',
    'https://a.b.ts.net:10443/\n',
    'https://user@a.b.ts.net:10443/',
    'https://c.a.b.ts.net:10443/',
    'https://a.b.example.com:10443/',
    'https://127.0.0.1:10443/',
    'https://-a.b.ts.net:10443/',
    'https://a.b-.ts.net:10443/',
    'https://a_b.c.ts.net:10443/',
    'https://%61.b.ts.net:10443/',
    'https://.b.ts.net:10443/',
    'https://' + 'a'.repeat(64) + '.b.ts.net:10443/',
    'https://a.' + 'b'.repeat(64) + '.ts.net:10443/',
  ]
  for (const url of invalid) assert.throws(() => connectQr(url), RangeError, url)
})
