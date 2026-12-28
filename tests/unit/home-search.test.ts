import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { defaultEngines, searchDestination, validEngine } from '../../src/renderer/search-engine.ts'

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
