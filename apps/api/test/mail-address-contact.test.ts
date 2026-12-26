import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { pool,runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { contactFromAddress,contactsByAddress } from '../src/email/mail-contacts.js';
import { categoryUnread,getMessage,getThread,listMessages,listThreads } from '../src/email/model.js';
import { parseMailFilter } from '../src/email/mail-query-filter.js';
import { clientCorrespondenceSql,contactReaderOf } from '../src/email/contact-visibility.js';

const SLOW={ timeout:60000 };
const MARK=`ADDRESSCONTACT${Date.now()}`;
const address=`${MARK.toLowerCase()}@example.test`;
const extra=`extra-${address}`;
let acc:number,owner:number,reader:number,box:number,contactType:number,projectType:number;
let incoming:number,outgoing:number,privateId:number,project:number;
const records:number[]=[];
let viewer:{userId:number;role:string};
const newRecord=async (type:number,title:string,data:object,projectId:number|null=null):Promise<number> => {
  const id=Number((await pool.query(`INSERT INTO records(account_id,object_type_id,title,author_id,data,project_id)
    VALUES($1,$2,$3,$4,$5::jsonb,$6) RETURNING id`,[acc,type,title,owner,JSON.stringify(data),projectId])).rows[0].id);
  records.push(id);return id;
};

beforeAll(async () => {
  acc=await accountId();
  const person=async (suffix:string) => Number((await pool.query(`INSERT INTO users(account_id,login,name,role,kind)
    VALUES($1,$2,$2,'member','staff') RETURNING id`,[acc,MARK+suffix])).rows[0].id);
  owner=await person('owner');reader=await person('reader');viewer={userId:reader,role:'member'};
  await pool.query(`INSERT INTO team_members(team_id,user_id)
    SELECT t.id,u FROM teams t CROSS JOIN unnest($2::bigint[]) u
    WHERE t.account_id=$1 AND t.is_default ON CONFLICT DO NOTHING`,[acc,[owner,reader]]);
  contactType=Number((await pool.query("SELECT id FROM object_types WHERE account_id=$1 AND key='contact'",[acc])).rows[0].id);
  projectType=Number((await pool.query("SELECT id FROM object_types WHERE account_id=$1 AND key='project'",[acc])).rows[0].id);
  box=Number((await pool.query('INSERT INTO email_mailboxes(account_id,user_id,email_address) VALUES($1,$2,$3) RETURNING id',[acc,reader,`${MARK}@own.test`])).rows[0].id);
  const message=async (direction:string,from:string,to:string,contactId:number|null=null):Promise<number> => Number((await pool.query(
    `INSERT INTO email_messages(account_id,mailbox_id,folder,direction,from_email,to_addrs,subject,body_text,contact_id)
     VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,'synthetic',$8) RETURNING id`,
    [acc,box,direction==='in'?'inbox':'sent',direction,from,JSON.stringify([{email:to}]),MARK,contactId],
  )).rows[0].id);
  incoming=await message('in',address,`${MARK}@own.test`);
  outgoing=await message('out',`${MARK}@own.test`,extra);
  project=await newRecord(projectType,MARK+' private',{});
  await pool.query("INSERT INTO project_access(project_id,account_id,owner_id,mode) VALUES($1,$2,$3,'private')",[project,acc,owner]);
  privateId=await newRecord(contactType,MARK+' hidden',{email:`hidden-${address}`},project);
  await message('in',`hidden-${address}`,`${MARK}@own.test`,privateId);
},SLOW.timeout);

afterAll(async () => {
  if (box) await pool.query('DELETE FROM email_mailboxes WHERE id=$1',[box]);
  for (const id of [...records].reverse()) await pool.query('DELETE FROM records WHERE id=$1',[id]);
  if (owner) {
    await pool.query('UPDATE domain_events SET actor_id=NULL WHERE account_id=$1 AND actor_id=ANY($2::bigint[])',[acc,[owner,reader]]);
    await pool.query('DELETE FROM users WHERE account_id=$1 AND id=ANY($2::bigint[])',[acc,[owner,reader]]);
  }
},SLOW.timeout);

describe('добавление контакта из письма (#185)',() => {
  it('новый общий контакт сразу узнаётся другим сотрудником, без дубля и компании',SLOW,async () => {
    expect((await getMessage(viewer,incoming))?.isClient).toBe(false);
    const first=await contactFromAddress({userId:owner,role:'member'},{email:` ${address.toUpperCase()} `,name:MARK+' edited'});
    records.push(first.contacts[0]!.id);
    expect(first.created).toBe(true);
    const again=await contactFromAddress(viewer,{email:address,name:'Не перезаписывать имя'});
    expect(again).toEqual({created:false,contacts:first.contacts});
    expect((await contactsByAddress(viewer,address)).contacts).toEqual(first.contacts);
    const row=(await pool.query('SELECT counterparty_id,data FROM records WHERE id=$1',[first.contacts[0]!.id])).rows[0];
    expect(row.counterparty_id).toBeNull();
    expect(row.data.group).toBeUndefined();
    // Любая коммерческая группа и дополнительный адрес — тоже переписка.
    await pool.query("UPDATE records SET data=data || $2::jsonb WHERE id=$1",[first.contacts[0]!.id,JSON.stringify({group:'Поставщик',emails:`other@example.test; ${extra.toUpperCase()} `})]);
    expect((await contactsByAddress(viewer,extra)).contacts).toEqual(first.contacts);
    expect((await getMessage(viewer,incoming))?.isClient).toBe(true);
    expect((await getMessage(viewer,outgoing))?.isClient).toBe(true);
    expect((await getThread(viewer,`single:${incoming}`))[0]?.isClient).toBe(true);
    const filter=parseMailFilter({category:'clients'});
    expect((await listMessages(viewer,'inbox','',undefined,filter)).map(m => m.id)).toEqual([incoming]);
    expect((await listThreads(viewer,'inbox','',undefined,filter)).flatMap(t => t.messageIds)).toEqual([incoming]);
    expect((await categoryUnread(viewer,{kind:'all'})).clients).toBe(1);
    expect((await runWithAccount(acc+1000000,() => contactsByAddress(viewer,address))).contacts).toEqual([]);
  });
  it('закрытый контакт не раскрывается ни адресом, ни полкой, ни старой ссылкой письма',SLOW,async () => {
    expect((await contactsByAddress(viewer,`hidden-${address}`)).contacts).toEqual([]);
    const messages=await listMessages(viewer,'inbox');
    const hidden=messages.find(m => m.id!==incoming)!;
    expect(hidden.isClient).toBe(false);
    expect(hidden.contactId).toBeNull();
    expect(hidden.contactName).toBeNull();
  });
  it('скрытое поле email не раскрывает контакт через полку; права полей не меняются глобально',SLOW,async () => {
    // CTE подменяет только field_permissions внутри одного SELECT. Настоящие
    // права тестового аккаунта не меняем: другие сьюты работают параллельно.
    for (const field of ['email','emails']) {
      const params:unknown[]=[contactType,field,box];
      const sql=clientCorrespondenceSql(await contactReaderOf(viewer),params);
      const rows=(await pool.query(`WITH field_permissions AS (
        SELECT $1::bigint AS object_type_id,'member'::text AS role,$2::text AS field_key,false AS can_view
      ) SELECT m.id,${sql} AS visible FROM email_messages m WHERE m.mailbox_id=$3`,params)).rows;
      expect(rows.find(r => Number(r.id)===incoming).visible).toBe(field!=='email');
      expect(rows.find(r => Number(r.id)===outgoing).visible).toBe(field!=='emails');
    }
  });
  // Владелец 09.12.2026: к какой организации прикреплён контакт письма — в
  // письме не было видно. Видно, но с тем же доступом, что и сама организация.
  it('письмо называет организацию контакта, закрытую — нет',SLOW,async () => {
    const counterpartyType=Number((await pool.query("SELECT id FROM object_types WHERE account_id=$1 AND key='counterparty'",[acc])).rows[0].id);
    const org=await newRecord(counterpartyType,MARK+' ГКБ №2',{});
    const hiddenOrg=await newRecord(counterpartyType,MARK+' закрытая',{},project);
    const person=await newRecord(contactType,MARK+' лаборатория',{email:`lab-${address}`});
    // Рядовой сотрудник видит записи своей команды: контакт и организация — общие.
    await pool.query(`UPDATE records SET team_id=(SELECT id FROM teams WHERE account_id=$1 AND is_default LIMIT 1)
      WHERE id=ANY($2::bigint[])`,[acc,[person,org]]);
    await pool.query('UPDATE records SET counterparty_id=$2 WHERE id=$1',[person,org]);
    const letter=Number((await pool.query(
      `INSERT INTO email_messages(account_id,mailbox_id,folder,direction,from_email,to_addrs,subject,body_text,contact_id)
       VALUES($1,$2,'inbox','in',$3,'[]'::jsonb,$4,'Зав КДЛ ГБУ ГКБ №2',$5) RETURNING id`,
      [acc,box,`lab-${address}`,MARK,person],
    )).rows[0].id);
    expect((await getMessage(viewer,letter))?.contactOrg).toEqual({ id:org,name:MARK+' ГКБ №2' });
    expect((await getThread(viewer,`single:${letter}`))[0]?.contactOrg).toEqual({ id:org,name:MARK+' ГКБ №2' });
    await pool.query('UPDATE records SET counterparty_id=$2 WHERE id=$1',[person,hiddenOrg]);
    expect((await getMessage(viewer,letter))?.contactOrg).toBeNull();
    await pool.query('UPDATE records SET counterparty_id=NULL WHERE id=$1',[person]);
    await pool.query('DELETE FROM email_messages WHERE id=$1',[letter]);
  });
});
