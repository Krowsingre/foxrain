import * as l from './fox-ledger.mts'
import {DatabaseSync} from 'node:sqlite'
const q=new DatabaseSync(':memory:'), db={exec:async s=>q.exec(s),...Object.fromEntries(['get','all','run'].map(k=>[k,async(s,...a)=>q.prepare(s)[k](...a)])),transaction:async f=>{q.exec('BEGIN');try{await f();q.exec('COMMIT')}catch(e){q.exec('ROLLBACK');throw e}}}
q.exec(l.SCHEMA);await l.prepareLedger(db);await l.saveLinkedItem(db,'bank','Blue')
const t=(id,p=false)=>({transaction_id:id,account_id:'a',date:'2026-12-01',name:'Coffee',amount:5,pending:p,merchant_name:'Cafe'})
const sync=(added,removed=[])=>l.syncItem(db,{sync:async()=>({accounts:[{account_id:'a',name:'Checking',mask:'1234',type:'depository',subtype:'checking',balances:{current:0}}],added,modified:[],removed,has_more:false,next_cursor:'c'})},'bank')
await sync([t('z'),t('p',true)])
let cat=(await l.categories(db)).find(c=>c.kind==='expense').id
await l.setCategory(db,'p',cat);await l.setBusiness(db,'p',false)
await sync([{...t('posted'),name:'Final',pending_transaction_id:'p'}],[{transaction_id:'p'}])
console.log('posted',await db.get("select category_id,is_business from transactions where transaction_id='posted'"))
await l.setBusiness(db,'z',false);await sync([t('a')])
console.log('copies',await db.all('select transaction_id,duplicate_of,is_business from transactions'))
console.log('rows', (await l.transactions(db)).length,(await l.recentTransactions(db)).length)
await l.saveLinkedItem(db,'bank2','Green')
let calls=[];try{await l.syncAll(db,{sync:async id=>{calls.push(id);throw Error('offline')}})}catch{}console.log('attempted',calls)