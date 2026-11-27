import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const installed = '/Applications/Nagi.app'
const output = resolve(root, 'dist/signed/mac-arm64/Nagi.app')

function signature(file, arg) {
  const p = spawnSync('/usr/bin/codesign', [arg, file], {encoding:'utf8'})
  if (p.status !== 0) throw new Error('无法读取静航签名')
  return p.stderr + p.stdout
}
function requirement(file) {
  const req = signature(file, '-dr-').match(/^designated => (.+)$/m)?.[1]
  if (!req) throw new Error('缺少可核验的代码身份')
  return req
}

function main() {
  // 按团队选择正式证书，防止缺少身份时再次生成临时签名的升级包。
  const identities = execFileSync('/usr/bin/security', ['find-identity','-v','-p','codesigning'], { encoding:'utf8' })
  const candidates = [...identities.matchAll(/\b([A-F0-9]{40}) "Developer ID Application: [^"\n]+ \(([A-Z0-9]{10})\)"/g)]
  let team = process.env.NAGI_SIGN_TEAM_ID
  const earlier = existsSync(installed) && signature(installed,'-dvv').match(/^TeamIdentifier=([A-Z0-9]{10})$/m)?.[1]
  if (earlier && team && earlier !== team) throw new Error('所选团队与已安装静航不一致')
  team ||= earlier || undefined
  const matches = candidates.filter(m => !team || team === m[2])
  if (!matches.length) throw new Error('钥匙串缺少匹配的 Developer ID Application 签名身份')
  if (new Set(matches.map(m => m[2])).size !== 1) throw new Error('请用 NAGI_SIGN_TEAM_ID 指定签名团队')
  const run = (bin, args) => execFileSync(bin,args,{cwd:root,stdio:'inherit'})
  run('npm',['run','build'])
  run(resolve(root,'node_modules/.bin/electron-builder'),['--mac','dir','--arm64','-c.forceCodeSigning=true',
    '-c.directories.output=dist/signed','-c.mac.identity='+matches[0][1]])
  run('/usr/bin/codesign',['--verify','--deep','--strict',output])
  const details = signature(output,'-dvv')
  if (!details.includes('TeamIdentifier='+matches[0][2]+'\n') || !/^Identifier=com\.yufei\.nagi$/m.test(details))
    throw new Error('新包签名团队或应用标识不符')
  if (earlier) {
    // 两个方向分别检查一次，确保新旧构建接受对方的指定要求。
    for (const [prior,next] of [[installed,output],[output,installed]])
      run('/usr/bin/codesign',['--verify','-R='+requirement(prior),next])
  }
  console.log(output)
}
try { main() } catch (error) { console.error(error.message); process.exitCode = 1 }
