import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOperationHandler, operationTools } from '../../scripts/workflow-plugins/table_members.mjs'

const [readTool, modifyTool] = operationTools
const args = { task_path: 'wos4-artifacts/tasks/私人字段验证', session: 'slot1', owner: '开发者_code-ai',
  context_id: 'context', lease_id: 'lease', generation: 2, slot_id: 'slot', page_id: 'page', table_target: 'business-event:模型/测试表' }
const call = async (handle, parameters, name = modifyTool.name) => JSON.parse((await handle({ name, arguments: parameters })).content[0].text)

test('002维护走宿主正常单行差量入口，并保留未知原票', async () => {
  const calls = []
  const handle = createOperationHandler('/private/data', () => assert.fail('不应直接写组件'), {
    resolveWorkspace: async () => '/work/approved',
    run: async (program, argv) => {
      calls.push([program, argv])
      return { stdout: JSON.stringify({ status: 'blocked', reason: 'table_member_original_ticket_unresolved' }) }
    }
  })
  assert.equal((await call(handle, args)).reason, 'table_member_original_ticket_unresolved')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0][1].slice(2, 9), ['table-experiment', '--browser-provider', 'nagi', '--mode', 'modify-members',
    '--table-target', args.table_target])
  for (const invalid of [{ ...args, table_target: 'other:表' }, { ...args, plan: '/other' }, { ...args, action: 'apply' }]) {
    assert.equal((await call(handle, invalid)).reason, 'wos_table_members_arguments_invalid')
  }
  assert.equal(calls.length, 1)
})

test('002原分页读取仍用首尾名称与同版本快照', async () => {
  const fields = []
  const column = { 名称: '工位', 类型: 'String', 值: 'A', 描述: '关联工位' }
  const handle = createOperationHandler('/private/data', ({ arguments: request }) => {
    const field = request.query.field
    fields.push(field)
    return { content: [{ type: 'text', text: JSON.stringify({ status: 'ready', frame_id: 'frame', document: 'doc',
      version: 'doc.1', items: [{ value: column[field] }] }) }] }
  }, { resolveWorkspace: () => assert.fail('只读分页不调用宿主') })
  const observed = await call(handle, { slot_id: 'slot', page_id: 'page', frame_id: 'frame', region: '字段' }, readTool.name)
  assert.deepEqual(fields, ['名称', '类型', '值', '描述', '名称'])
  assert.deepEqual(observed.rows, [{ name: '工位', type: 'String', value: 'A', description: '关联工位' }])
})
