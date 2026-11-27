import { generateWorkOrders } from './workorders.mjs'

process.stdout.write(JSON.stringify(generateWorkOrders()))
