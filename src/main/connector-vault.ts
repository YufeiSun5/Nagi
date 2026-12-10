import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const header = Buffer.from('NG-LINUX-1\0')
type SystemVault = { isEncryptionAvailable():boolean; getSelectedStorageBackend():string; encryptString(s:string):Buffer; decryptString(b:Buffer):string }

export function connectorVault(directory:string, system:SystemVault, platform=process.platform) {
  // Headless Linux has no desktop keyring. Use a separate per-user 0600 key with exclusive creation.
  function linuxKey(create:boolean) {
    const root=join(directory,'connector-secrets')
    if(create)mkdirSync(root,{recursive:true,mode:0o700})
    const folder=lstatSync(root)
    if(!folder.isDirectory() || folder.uid!==process.getuid!() || (folder.mode & 0o077)) throw Error('Connector key directory requires owner-only permissions')
    const path=join(root,'aes-256.key')
    function read(){
      const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW)
      try {
        const s=fstatSync(fd)
        if(!s.isFile() || s.uid!==process.getuid!() || (s.mode & 0o077) || s.size!==32)throw Error('Invalid connector key file')
        return readFileSync(fd)
      } finally {closeSync(fd)}
    }
    try{return read()}catch(e){if(!create || (e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
    const tmp=join(root,randomUUID())
    const fd=openSync(tmp,'wx',0o600)
    try {
      try{writeFileSync(fd,randomBytes(32));fsyncSync(fd)}finally{closeSync(fd)}
      try{linkSync(tmp,path)}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
    } finally {unlinkSync(tmp)}
    return read()
  }
  return {
    seal(value:string){
      if(platform!=='linux' || (system.isEncryptionAvailable() && system.getSelectedStorageBackend()!=='basic_text'))return system.encryptString(value)
      const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',linuxKey(true),iv)
      const ciphertext=Buffer.concat([cipher.update(value,'utf8'),cipher.final()])
      return Buffer.concat([header,iv,cipher.getAuthTag(),ciphertext])
    },
    open(data:Buffer){
      if(platform!=='linux' || !data.subarray(0,header.length).equals(header))return system.decryptString(data)
      const pos=header.length, cipher=createDecipheriv('aes-256-gcm',linuxKey(false),data.subarray(pos,pos+12))
      cipher.setAuthTag(data.subarray(pos+12,pos+28))
      return Buffer.concat([cipher.update(data.subarray(pos+28)),cipher.final()]).toString('utf8')
    }
  }
}
