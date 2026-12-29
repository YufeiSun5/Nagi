import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { addRecentSearch, builtInEngines, searchDestination, validEngine } from '../../src/renderer/search-engine.ts'

const defaultEngines = builtInEngines()

test('only the built-in Bing template uses the regional endpoint for CN', () => {
  const [bing, google] = builtInEngines('CN')
  assert.equal(searchDestination('a & b', bing), 'https://cn.bing.com/search?q=a%20%26%20b')
  assert.equal(searchDestination('https://www.bing.com/', bing), 'https://www.bing.com/')
  assert.deepEqual(google, defaultEngines[1])
  assert.deepEqual(builtInEngines('JP'), defaultEngines)
})

test('workspace search defaults to Bing, encodes keywords once and honours Google', () => {
  const text = '静航 & C++ #1'
  const [bing, google] = defaultEngines
  assert.equal(searchDestination('  ' + text, google), 'https://www.google.com/search?q=' + encodeURIComponent(text))
  assert.equal(searchDestination(text, bing), 'https://www.bing.com/search?q=' + encodeURIComponent(text))
  assert.equal(searchDestination('  ', google), undefined)
})

test('workspace search opens web addresses directly and rejects invalid addresses', () => {
  const [, google] = defaultEngines
  for (const address of ['http://192.168.1.1:8080/', 'https://example.com/?a=b#c']) {
    assert.equal(searchDestination(address, google), address)
  }
  assert.equal(searchDestination('example.org/docs', google), 'https://example.org/docs')
  assert.equal(searchDestination('http://user:pass@localhost/', google), undefined)
  assert.equal(searchDestination('file:///foo', google), undefined)
})

test('custom search works with fixed web origins and one query placeholder', () => {
  const engine = { name: 'Help', template: 'https://example.com/find/{query}?lang=zh' }
  assert.ok(validEngine(engine))
  assert.equal(searchDestination('a/b', engine), 'https://example.com/find/a%2Fb?lang=zh')
  for (const template of ['https://example.com/', 'https://{query}.example.com/', 'javascript:{query}',
    'https://x:y@example.com/?q={query}', 'https://example.com/{query}/{query}']) {
    assert.equal(validEngine({ ...engine, template }), false)
  }
})

test('recent search is bounded, newest first and excludes address bar URLs', () => {
  let recent: string[] = []
  for (let i = 0; i < 12; i++) recent = addRecentSearch(recent, 'search ' + i)
  assert.equal(recent.length, 10)
  assert.equal(recent.at(-1), 'search 2')
  recent = addRecentSearch(recent, ' SEARCH 5 ')
  assert.deepEqual(recent.slice(0, 2), ['SEARCH 5', 'search 11'])
  assert.equal(recent.length, 10)
  for (const input of ['  ', 'https://example.org/?token=x', 'example.org?q=test', 'localhost:9000/#token']) {
    assert.deepEqual(addRecentSearch(recent, input), recent)
  }
})
