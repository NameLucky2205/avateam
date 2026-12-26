import assert from 'node:assert/strict';
import {it} from 'vitest';
import {pool,bypassConnect,runWithAccount} from '../db.js';
import {getContactHistory,getContactDealsSum,contactGraph} from '../contacts.js';
import {findContactByEmail,linkMessageToContact} from '../email/contact-link.js';
it('aggregates correspondence without leaking mailboxes, private contacts or hidden comments', async()=>{
const c=await bypassConnect();const original=pool.query;pool.query=c.query.bind(c);
try{
 await c.query('BEGIN');
 const tag='cp-check-'+Date.now();
 const u=Number((await c.query("INSERT INTO users(account_id,login,name) VALUES(1,$1,'Test') RETURNING id",[tag])).rows[0].id);
 const other=Number((await c.query("INSERT INTO users(account_id,login,name) VALUES(1,$1,'Other') RETURNING id",[tag+'other'])).rows[0].id);
 const box=Number((await c.query('INSERT INTO email_mailboxes(account_id,user_id,email_address) VALUES(1,$1,$2) RETURNING id',[u,tag+'@test.invalid'])).rows[0].id);
 const privateBox=Number((await c.query('INSERT INTO email_mailboxes(account_id,user_id,email_address) VALUES(1,$1,$2) RETURNING id',[other,tag+'private@test.invalid'])).rows[0].id);
 async function rec(type:string,title:string,data:Record<string,unknown>={},employer:number|null=null,author=u){return Number((await c.query('INSERT INTO records(account_id,object_type_id,title,data,counterparty_id,author_id) VALUES(1,(SELECT id FROM object_types WHERE account_id=1 AND key=$1),$2,$3::jsonb,$4,$5) RETURNING id',[type,tag+title,JSON.stringify(data),employer,author])).rows[0].id)}
 const org=await rec('counterparty','org',{email:tag+'org@test.invalid'});
 const employee=await rec('contact','employee',{email:tag+'person@test.invalid',emails:tag+'extra@test.invalid'},org);
 const privateEmployee=await rec('contact','private',{email:tag+'secret@test.invalid'},org,other);
 const deleted=await rec('contact','deleted',{email:tag+'deleted@test.invalid'},org);await c.query('UPDATE records SET deleted_at=now() WHERE id=$1',[deleted]);
 async function mail(from:string,{to=[],owner=box,contact=null,direction='in',folder='inbox',sent=true}:{to?:string[];owner?:number;contact?:number|null;direction?:string;folder?:string;sent?:boolean}={}){return Number((await c.query(`INSERT INTO email_messages(account_id,mailbox_id,folder,direction,from_email,to_addrs,contact_id,subject,body_text,sent_at) VALUES(1,$1,$2,$3,$4,$5::jsonb,$6,$7,'body',CASE WHEN $8 THEN now() ELSE NULL END) RETURNING id`,[owner,folder,direction,from,JSON.stringify(to.map(email=>({email}))),contact,tag,sent])).rows[0].id)}
 const inbound=await mail((' '+tag+'person@test.invalid ').toUpperCase());
 const outbound=await mail(tag+'self@test.invalid',{to:[tag+'extra@test.invalid'],direction:'out',folder:'sent'});
 const linked=await mail('unrelated@test.invalid',{contact:employee});
 const direct=await mail(tag+'org@test.invalid');
 const secret=await mail(tag+'person@test.invalid',{owner:privateBox});
 const hiddenPersonMail=await mail(tag+'secret@test.invalid');
 const draft=await mail(tag+'self@test.invalid',{to:[tag+'person@test.invalid'],direction:'out',folder:'drafts',sent:false});
 const trash=await mail(tag+'person@test.invalid',{folder:'trash'});
 const oldDeleted=await mail(tag+'deleted@test.invalid');
 await c.query("INSERT INTO record_actions(record_id,type,text,payload) VALUES($1,'email','duplicate',$2::jsonb)",[employee,JSON.stringify({messageId:linked})]);
 const hiddenAction=Number((await c.query("INSERT INTO record_actions(record_id,type,text,is_hidden) VALUES($1,'comment','hidden',true) RETURNING id",[employee])).rows[0].id);
 await c.query("SET LOCAL ROLE avateam_app");await c.query("SET LOCAL app.current_account='1'");
 await runWithAccount(1,async()=>{
  const owner={userId:u,role:'owner' as const,isStaff:true};
  let h=await getContactHistory(org,owner);let ids=h.actions.filter(x=>x.messageId).map(x=>x.messageId);
  for(const id of [inbound,outbound,linked,direct,hiddenPersonMail])assert(ids.includes(id),'missing '+id);
  for(const id of [secret,draft,trash,oldDeleted])assert(!ids.includes(id),'leaked '+id);
  assert.equal(ids.filter(x=>x===linked).length,1);
  assert(h.actions.some(x=>x.id===hiddenAction));
  const member={userId:u,role:'member' as const,isStaff:false};
  h=await getContactHistory(org,member);assert(!h.actions.some(x=>x.messageId===hiddenPersonMail));assert(!h.actions.some(x=>x.id===hiddenAction));
  assert.equal(await findContactByEmail(1,tag+'extra@test.invalid'),employee);
  assert.equal(await findContactByEmail(1,tag+'deleted@test.invalid'),null);
  assert.equal(await findContactByEmail(2,tag+'person@test.invalid'),null);
  const msg={subject:tag,text:'test body',fromName:null,fromEmail:tag+'extra@test.invalid',direction:'in' as const};
  assert.equal(await linkMessageToContact(1,inbound,msg),employee);
  assert.equal(await linkMessageToContact(1,inbound,msg),employee);
  assert.equal(Number((await c.query("SELECT count(*) AS n FROM record_actions WHERE record_id=$1 AND payload->>'messageId'=$2",[employee,String(inbound)])).rows[0].n),1);
  assert.equal(await linkMessageToContact(1,999999999,msg),null);
  assert.equal((await contactGraph(org,member)).nodes.some(x=>x.id===privateEmployee),false);
  await getContactDealsSum(org,member);
  await rec('contact','duplicate',{email:tag+'extra@test.invalid'});
  assert.equal(await findContactByEmail(1,tag+'extra@test.invalid'),null);
  const ambiguous=await getContactHistory(org,owner);
  assert(!ambiguous.actions.some(x=>x.messageId===outbound));
  console.log('PASS: company/employee history, old unlinked incoming and outgoing, additional addresses, direct company mail, no duplicates, mailbox ownership, member/hidden/deleted isolation, contact lookup and inbound idempotence, graph scope');
 });
}finally{await c.query('ROLLBACK');pool.query=original;c.release();}
},60000);
