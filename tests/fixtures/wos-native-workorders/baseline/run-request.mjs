import { readFile } from 'node:fs/promises'
import { getWorkOrder, queryWorkOrders } from './workorders.mjs'

const read = name => readFile(new URL(name, import.meta.url), 'utf8').then(JSON.parse)
const [name, id] = process.argv.slice(2)
const [rows, cases] = await Promise.all([read('workorders.json'), read('requests.json')])
if (name !== 'detail' && !Object.hasOwn(cases, name)) {
  throw new Error('Usage: node run-request.mjs initial|mixed|crossArea|empty|invalid, or node run-request.mjs detail WO-0001')
}
const result = name === 'detail' ? getWorkOrder(rows, id) : queryWorkOrders(rows, cases[name])
console.log(JSON.stringify(result))
