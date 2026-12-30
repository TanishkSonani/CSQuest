import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {libraryFixture} from './library-fixture.mjs';

async function upload(f,{drive='boot',parent,name='file.txt',data=Buffer.from('data')}={}){
 const job=await f.ok(await f.req('upload',{drive,parent,name,size:data.length}));
 if(data.length)await f.ok(await f.req(`chunk?id=${job.id}&offset=0`,data,{method:'PUT'}));
 await f.ok(await f.req('complete',{id:job.id}));return job;
}
async function learner(f,username){
 const response=await fetch(f.base+'/api/account/register',{method:'POST',headers:{'Content-Type':'application/json','X-CSQuest-Request':'1'},body:JSON.stringify({username,displayName:username,password:'a long scope test passphrase'})});assert.equal(response.status,200);const cookie=response.headers.get('set-cookie').split(';')[0],{user}=await response.json();
 return {user,request:route=>fetch(f.base+'/api/library/'+route,{headers:{cookie}})};
}

test('optional browse directory scope keeps direct children separate from all locations and preserves pagination',async t=>{
 const f=await libraryFixture(t),a=await f.ok(await f.req('folder',{drive:'boot',name:'A'})),nested=await f.ok(await f.req('folder',{drive:'boot',parent:a.id,name:'Nested'}));
 const direct=await upload(f,{parent:a.id,name:'direct.txt'}),deep=await upload(f,{parent:nested.id,name:'deep.txt'}),root=await upload(f,{name:'root.txt'}),block=await upload(f,{drive:'block',name:'block.txt'});
 assert.deepEqual(new Set((await f.ok(await f.req('browse?q=.txt'))).entries.map(e=>e.id)),new Set([direct.id,deep.id,root.id,block.id]));
 assert.deepEqual((await f.ok(await f.req('browse?q=.txt&drive=boot&parent='+a.id))).entries.map(e=>e.id),[direct.id]);
 assert.deepEqual((await f.ok(await f.req('browse?q=.txt&drive=boot'))).entries.map(e=>e.id),[root.id]);
 assert.deepEqual((await f.ok(await f.req('browse?q=.txt&drive=block&parent='))).entries.map(e=>e.id),[block.id]);
 for(const invalid of ['browse?parent='+a.id,'browse?drive=missing','browse?drive=boot&parent=not-a-uuid'])assert.equal((await f.req(invalid)).status,400);
 assert.equal((await f.req('browse?drive=block&parent='+a.id)).status,404);assert.equal((await f.req('browse?drive=boot&parent='+direct.id)).status,404);
 await f.db.store.pool.query("INSERT INTO csquest_library_entries(id,owner_id,drive,parent_id,name,kind) SELECT gen_random_uuid(),$1,'boot',$2,'search-match-'||lpad(n::text,3,'0'),'folder' FROM generate_series(1,201) n",[f.ownerId,a.id]);
 const first=await f.ok(await f.req('browse?q=search-match&drive=boot&parent='+a.id));assert.equal(first.entries.length,200);assert.equal(first.nextOffset,200);
 const last=await f.ok(await f.req('browse?q=search-match&drive=boot&parent='+a.id+'&offset=200'));assert.equal(last.entries.length,1);assert.equal(last.nextOffset,null);assert.ok(!first.entries.some(e=>e.id===last.entries[0].id));
});

test('directory-scoped search retains permission filtering and cannot escape to hidden directories or drives',async t=>{
 const f=await libraryFixture(t),reader=await learner(f,'scope_reader'),allowed=await f.ok(await f.req('folder',{drive:'boot',name:'Allowed'})),hidden=await f.ok(await f.req('folder',{drive:'boot',name:'Hidden'})),child=await f.ok(await f.req('folder',{drive:'boot',parent:allowed.id,name:'Child'}));
 const visible=await upload(f,{parent:allowed.id,name:'visible.txt'}),nested=await upload(f,{parent:child.id,name:'nested.txt'}),secret=await upload(f,{parent:hidden.id,name:'secret.txt'}),other=await upload(f,{drive:'block',name:'other.txt'});
 await f.db.store.pool.query("INSERT INTO csquest_library_access(owner_id,user_id,role,level,scopes) VALUES($1,$2,'viewer','limited',$3)",[f.ownerId,reader.user.id,JSON.stringify([{drive:'boot',entryId:allowed.id,canWrite:false}])]);
 assert.deepEqual(new Set((await f.ok(await reader.request('browse?q=.txt'))).entries.map(e=>e.id)),new Set([visible.id,nested.id]));
 assert.deepEqual((await f.ok(await reader.request('browse?q=.txt&drive=boot&parent='+allowed.id))).entries.map(e=>e.id),[visible.id]);
 assert.equal((await reader.request('browse?drive=boot&parent='+hidden.id)).status,404);
 assert.equal((await reader.request('browse?drive=block&parent='+allowed.id)).status,404);
 const forbidden=await f.ok(await reader.request('browse?drive=block'));assert.deepEqual(forbidden.entries,[]);assert.ok(!JSON.stringify(forbidden).includes(secret.id));assert.ok(!JSON.stringify(forbidden).includes(other.id));
});

test('expired upload lookup reports 410 after access checks without deleting data; ready files remain complete and cancel-safe',async t=>{
 const f=await libraryFixture(t),folder=await f.ok(await f.req('folder',{drive:'boot',name:'Writable'})),outside=await f.ok(await f.req('folder',{drive:'boot',name:'Private'}));
 const pending=await f.ok(await f.req('upload',{drive:'boot',parent:outside.id,name:'expired.bin',size:8}));await f.ok(await f.req(`chunk?id=${pending.id}&offset=0`,Buffer.from('part'),{method:'PUT'}));
 const ready=await upload(f,{parent:outside.id,name:'complete.txt'});await f.db.store.pool.query("UPDATE csquest_library_entries SET expires_at=now()-interval '1 second' WHERE id=ANY($1::uuid[])",[[pending.id,ready.id]]);
 const reader=await learner(f,'scope_writer');await f.db.store.pool.query("INSERT INTO csquest_library_access(owner_id,user_id,role,level,scopes) VALUES($1,$2,'viewer','limited',$3)",[f.ownerId,reader.user.id,JSON.stringify([{drive:'boot',entryId:folder.id,canWrite:true}])]);
 assert.equal((await reader.request('upload?id='+pending.id)).status,403,'Do not disclose session expiry outside the write scope');
 const expired=await f.req('upload?id='+pending.id);assert.equal(expired.status,410);assert.match((await expired.json()).error,/expired/);
 assert.equal((await f.db.store.pool.query('SELECT status FROM csquest_library_entries WHERE id=$1',[pending.id])).rows[0].status,'uploading');
 assert.equal(await fs.readFile(path.join(f.directory,'boot',pending.id),'utf8'),'part');
 const complete=await f.ok(await f.req('upload?id='+ready.id));assert.equal(complete.status,'ready');
 assert.equal((await f.req('cancel',{id:ready.id})).status,409);assert.equal(await(await f.req('file?id='+ready.id)).text(),'data');
 assert.equal((await f.req('complete',{id:ready.id})).status,200,'Already completed finalization remains idempotent');
 assert.equal(await(await f.req('file?id='+ready.id)).text(),'data');
});
