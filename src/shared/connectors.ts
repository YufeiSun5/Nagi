export type ConnectorPlugin = { id: string; version: string; name: string; example: string }
export type ConnectorConnection = { id: string; name: string; plugin: string; version: string; identities: {id:string; name:string}[] }
export type ConnectorState = {
  platform:string; arch:string
  plugins: ConnectorPlugin[]; connections: ConnectorConnection[]
  gateway: { enabled:boolean; host:string; port:number; addresses:{name:string;address:string}[]; online:boolean; error?:string }
}
export type ConnectorRequest = { operation:string; statement?:string; params?:(string|number|boolean|null)[] }
export type ConnectorAdmin = { op:'catalog'|'import' } |
  { op:'install'|'uninstall'; plugin:string; version:string } |
  { op:'save'; id?:string; name:string; plugin:string; version:string; dsn?:string } |
  { op:'remove'|'ping'; id:string } | { op:'issue'; id:string; name:string } | { op:'revoke'|'reveal'; id:string; identity:string } |
  { op:'gateway'; enabled:boolean; host:string; port:number } | {op:'drivers'}
