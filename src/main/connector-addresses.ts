import { networkInterfaces } from 'node:os'

export function lanAddresses(interfaces=networkInterfaces()) {
  const found=Object.entries(interfaces).flatMap(([name,items])=>(items??[])
    .filter(i=>i.family==='IPv4' && !i.internal && !/^(127\.|0\.|198\.(18|19)\.)/.test(i.address))
    .map(i=>({name,address:i.address})))
  const privateIp=(ip:string)=>/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
  const virtual=(name:string)=>/vethernet|vmware|virtualbox|docker|^br-|^veth|^utun|^tun|wsl|hyper-v/i.test(name)
  const rank=(i:{name:string;address:string})=>(virtual(i.name)?4:0)+(privateIp(i.address)?0:2)
  const selected=found.some(i=>privateIp(i.address))?found.filter(i=>privateIp(i.address)):found
  return selected.sort((a,b)=>rank(a)-rank(b)||a.name.localeCompare(b.name))
}
