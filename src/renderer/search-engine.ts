export type SearchEngine = { name: string; template: string }

export function builtInEngines(region?: string): SearchEngine[] {
  const bing = region === 'CN' ? 'cn.bing.com' : 'www.bing.com'
  return [
    { name: 'Bing', template: 'https://' + bing + '/search?q={query}' },
    { name: 'Google', template: 'https://www.google.com/search?q={query}' }
  ]
}

function webAddress(value: string) {
  const url = URL.parse(value)
  return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 2048
    ? url.href : undefined
}

export function validEngine(engine: SearchEngine) {
  if (typeof engine?.name !== 'string' || !engine.name.trim() || engine.name.length > 32 ||
    typeof engine.template !== 'string' || !/^https?:\/\/[^/?#\s{}]+[/?#]/i.test(engine.template) ||
    engine.template.split('{query}').length !== 2) return false
  const url = webAddress(engine.template.replace('{query}', 'nagi-test'))
  return !!url && url.includes('nagi-test')
}

const hostPattern = /^(localhost|\[[a-f\d:]+\]|[\p{L}\d_-]+(?:\.[\p{L}\d_-]+)+)(:\d+)?([/?#]\S*)?$/iu

export const historyLimit = 10

export function addRecentSearch(previous: string[], input: string) {
  const text = input.trim()
  // Do not store direct URLs, including their query strings and fragment tokens.
  if (!text || /^https?:/i.test(text) || hostPattern.test(text)) return previous
  return [text, ...previous.filter(item => item.toLowerCase() !== text.toLowerCase())].slice(0, historyLimit)
}

export function searchDestination(input: string, engine: SearchEngine) {
  const text = input.trim()
  if (!text) return
  if (/^https?:\/\//i.test(text)) return webAddress(text)
  if (hostPattern.test(text)) {
    return webAddress('https://' + text)
  }
  if (/^[a-z][\w+.-]*:\/\//i.test(text)) return
  return webAddress(engine.template.replace('{query}', encodeURIComponent(text)))
}
