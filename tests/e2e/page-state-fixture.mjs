export const componentAssets = {
  '/state-assets/jquery.js': ['jquery/dist/jquery.min.js', 'text/javascript'],
  '/state-assets/jsgrid.js': ['jsgrid/dist/jsgrid.min.js', 'text/javascript'],
  '/state-assets/jsgrid.css': ['jsgrid/dist/jsgrid.min.css', 'text/css'],
  '/state-assets/jsgrid-theme.css': ['jsgrid/dist/jsgrid-theme.min.css', 'text/css'],
  '/state-assets/tabulator.js': ['tabulator-tables/dist/js/tabulator.min.js', 'text/javascript'],
  '/state-assets/tabulator.css': ['tabulator-tables/dist/css/tabulator.min.css', 'text/css']
}

export function componentPage(kind) {
  const jsgrid = kind === 'jsgrid'
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>State fixture ${kind}</title>
  ${jsgrid ? '<link rel="stylesheet" href="/state-assets/jsgrid.css"><link rel="stylesheet" href="/state-assets/jsgrid-theme.css"><script src="/state-assets/jquery.js"></script><script src="/state-assets/jsgrid.js"></script>' :
    '<link rel="stylesheet" href="/state-assets/tabulator.css"><script src="/state-assets/tabulator.js"></script>'}
  <style>body{margin:24px;font:16px system-ui}button{margin:2px}dialog{width:24rem}#grid{width:72rem}</style>
  <section aria-label="Fixture controls">
    <button id="sort">Sort descending</button><button id="page2">Next page</button>
    <button id="page1">First page</button><button id="replace">Replace first record</button>
    <button id="delay">Delayed acknowledgment</button><button id="disabled" disabled>Unavailable</button>
    <output id="other" aria-label="Heartbeat">Idle</output>
  </section>
  <section aria-label="Inventory"><h2>Inventory</h2><div id="grid"></div></section>
  <form aria-label="Credential fixture"><label>Sign-in name <input value="PRIVATE_ACCOUNT_VALUE"></label>
    <label>Passcode <input type="password" value="PRIVATE_PASSWORD_VALUE"></label></form>
  <div class="monaco-editor"><textarea aria-label="Private editor">PRIVATE_SOURCE_VALUE</textarea></div>
  <dialog aria-label="Edit inventory record">
    <label>Qty <input id="qty" type="number"></label><output role="alert"></output>
    <button id="save">Save</button><button id="cancel">Cancel edit</button>
  </dialog>
  <script>
  const query = selector => document.querySelector(selector)
  const records = Array.from({length:36}, (_, i) => ({id:i+1, Name:'Record '+String(i+1).padStart(2,'0'),
    Qty:i+11, Warehouse: 'Zone '+String(i%4+1), Notes:'Fixture row '+String(i+1)}))
  const grid = query('#grid'), dialog = query('dialog')
  let editing, instance
  let actions = 0
  const editAudit = []
  document.addEventListener('click', event => {
    if(!event.isTrusted) return
    actions++
    const button = event.target.closest('button,input[type=button]')
    const action = button?.getAttribute('title') || button?.textContent?.trim()
    if(action!=='Edit' && action!=='Cancel edit') return
    const row = button.closest('tr,[role=row]')
    const name = row ? row.getAttribute('aria-label') || row.querySelector('td,[role=gridcell]')?.innerText.trim() : editing?.getData().Name
    editAudit.push({action,name})
  }, true)
  Object.defineProperty(window,'fixtureActions',{get:()=>actions})
  Object.defineProperty(window,'fixtureEditAudit',{get:()=>editAudit})
  if (${jsgrid}) {
    $('#grid').jsGrid({width:'100%', data:records, editing:true, sorting:true, paging:true, pageSize:12,
      onItemEditing: event => queueMicrotask(() => {
        const row = query('.jsgrid-edit-row')
        row?.setAttribute('aria-label', event.item.Name)
        row?.setAttribute('data-record-id', String(event.item.id))
      }),
      fields:[{name:'Name',type:'text'}, {name:'Qty',type:'number'}, {name:'Warehouse',type:'text'},
        {name:'Notes',type:'text'}, {type:'control',deleteButton:false,editButtonTooltip:'Edit',cancelEditButtonTooltip:'Cancel edit'}]})
    instance = $('#grid')
  } else {
    instance = new Tabulator(grid,{data:records,layout:'fitColumns',pagination:true,paginationSize:12,
      columns:[{title:'Name',field:'Name'},{title:'Qty',field:'Qty'},{title:'Warehouse',field:'Warehouse'},
        {title:'Notes',field:'Notes'},{title:'Actions',formatter:cell=>{
          const button=document.createElement('button'); button.textContent='Edit';
          button.onclick=()=>{editing=cell.getRow(); query('#qty').value=editing.getData().Qty;
            query('[role=alert]').value=''; dialog.showModal()}
          return button
        }}],
      rowFormatter:row=>row.getElement().setAttribute('data-record-id',String(row.getData().id))})
  }
  query('#sort').onclick = () => ${jsgrid} ? instance.jsGrid('sort',{field:'Name',order:'desc'}) : instance.setSort('Name','desc')
  query('#page2').onclick = () => ${jsgrid} ? instance.jsGrid('openPage',2) : instance.setPage(2)
  query('#page1').onclick = () => ${jsgrid} ? instance.jsGrid('openPage',1) : instance.setPage(1)
  query('#replace').onclick = () => {
    const first=records.shift(); records.push({...first,id:99,Name:'Replacement'})
    if (${jsgrid}) instance.jsGrid('option','data',records)
    else instance.setData(records)
  }
  query('#save').onclick = async () => {
    const qty=Number(query('#qty').value);
    if(qty<1){query('[role=alert]').value='Qty must be positive';return}
    const name=editing.getData().Name
    const response=await fetch('/state-save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,qty})})
    if(!response.ok){query('[role=alert]').value='Request rejected';return}
    await editing.update({Qty:qty}); dialog.close()
  }
  query('#cancel').onclick = () => dialog.close()
  query('#delay').onclick = () => setTimeout(()=>query('#other').value='Acknowledged',250)
  </script></html>`
}
