const crossOriginErrors: Record<string, string> = {
  'net::ERR_CONNECTION_REFUSED': 'connection_refused',
  'net::ERR_CONNECTION_RESET': 'connection_reset',
  'net::ERR_NAME_NOT_RESOLVED': 'dns_failure',
  'net::ERR_TIMED_OUT': 'timeout',
  'net::ERR_CONNECTION_TIMED_OUT': 'timeout',
  'net::ERR_INTERNET_DISCONNECTED': 'offline',
  'net::ERR_ABORTED': 'aborted',
  'net::ERR_CERT_AUTHORITY_INVALID': 'certificate_error',
  'net::ERR_CERT_COMMON_NAME_INVALID': 'certificate_error'
}

export class LoginNetwork {
  private readonly sockets = new Set<string>()
  private readonly sdkRequests = new Set<string>()
  private readonly sdkErrors = new Set<string>()
  private readonly scriptErrors = new Set<string>()
  private counts = { opened: 0, closed: 0, sent: 0, received: 0 }

  constructor(private readonly origin: string, private readonly sdkOrigins: ReadonlySet<string>) {}

  crossOriginRequest(id: string, url: string, type: unknown) {
    const origin = this.originOf(url)
    if (origin === this.origin) return false
    if (origin && this.sdkOrigins.has(origin) && (type === 'XHR' || type === 'Fetch' || type === 'Preflight')) {
      this.sdkRequests.add(id)
    }
    return true
  }

  failed(id: string, params: Record<string, unknown>) {
    if (!this.sdkRequests.delete(id)) return
    this.sdkErrors.add(params.corsErrorStatus ? 'cors' : params.blockedReason ? 'blocked' :
      crossOriginErrors[String(params.errorText)] ?? 'other_transport_error')
  }

  finished(id: string) { this.sdkRequests.delete(id) }

  socketCreated(id: string, url: string) {
    const origin = this.originOf(url.replace(/^ws/, 'http'))
    if (origin && (origin === this.origin || this.sdkOrigins.has(origin))) this.sockets.add(id)
  }

  socketEvent(id: string, kind: keyof LoginNetwork['counts']) {
    if (!this.sockets.has(id)) return
    this.counts[kind]++
    if (kind === 'closed') this.sockets.delete(id)
  }

  noteScript(kind: 'console' | 'exception', message: string) {
    if (/\bsdk\b|云平台|云服务|cloud service/i.test(message) &&
        /错误|失败|超时|异常|error|failed|timeout|unreachable/i.test(message)) this.scriptErrors.add('sdk_error')
    if (kind !== 'exception' && !/^\[(?:error|warning)\]/i.test(message)) return
    const name = /\b(TypeError|ReferenceError|SyntaxError|RangeError|SecurityError|NetworkError|AbortError)\b/.exec(message)?.[1]
    if (name) this.scriptErrors.add(name)
    else if (kind === 'exception') this.scriptErrors.add('other_exception')
  }

  summary() {
    return { websocket: { ...this.counts }, sdk_cross_origin_errors: [...this.sdkErrors].sort(), script_errors: [...this.scriptErrors].sort() }
  }

  private originOf(url: string) {
    try { return new URL(url).origin } catch { return undefined }
  }
}
