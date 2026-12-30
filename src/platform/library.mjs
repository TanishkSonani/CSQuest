import {writeObjectChunk,completeObjectUpload,OBJECT_PART_BYTES} from './object-upload.mjs';
import {recordChunk,verifyManifest,uploadChunks,checksum} from './upload-integrity.mjs';
import {createLibraryExperience,recordLibraryActivity} from './library-experience.mjs';
import {syncObjectInventory} from './object-inventory.mjs';
import {refreshDriveSettings,handleDriveSettings} from './library-drive-settings.mjs';
import {libraryScope,assertLibraryScope,libraryWriteScope,assertLocationWrite,assertEntryWrite,canWriteLocation} from './library-scope.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {readBody,assertSameOrigin} from './accounts.mjs';
import {transaction} from './database.mjs';
import {streamLibraryFile,libraryMediaTypes as types} from './library-files.mjs';
import {createLibraryAccess} from './library-access.mjs';
import {createLibraryTools,recordLibraryUndo} from './library-tools.mjs';
import {libraryDrives,inspectDrive,measureLibraryDrive,openLibraryFile,libraryError,CHUNK_BYTES,RESUME_CHECK_BYTES} from './storage.mjs';

const fail=(status,message)=>{throw libraryError(status,message);};
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const filename=value=>{if(typeof value!=='string'||!value.trim()||value.length>200||/[\x00-\x1f\x7f/\\]/.test(value)||['.','..'].includes(value.trim()))fail(400,'Use a name of 1–200 characters without slashes or control characters.');return value.trim();};
const publicEntry=e=>({id:e.id,drive:e.drive,parent:e.parent_id,name:e.final_name||e.name,kind:e.kind,size:Number(e.size),uploaded:Number(e.uploaded),status:e.status,createdAt:e.created_at,updatedAt:e.updated_at});
export function createLibrary({pool,drives=libraryDrives(),ownerId=process.env.LIBRARY_OWNER_ID,inspect=inspectDrive}={}){
 for(const drive of drives.filter(d=>d.kind==='object'))drive.objectStore.setKeyResolver?.(async id=>(await pool.query("SELECT object_key FROM csquest_library_entries WHERE id=$1 AND owner_id=$2 AND drive='object'",[id,ownerId])).rows[0]?.object_key);
 let receivingChunks=0;
 const rows=async(db,drive)=>(await db.query('SELECT * FROM csquest_library_entries WHERE drive=$1',[drive])).rows;
 const get=async(db,id,owner)=>{
  if(!uuid(id))fail(400,'Invalid file or folder ID.');
  const entry=(await db.query('SELECT * FROM csquest_library_entries WHERE id=$1 AND owner_id=$2',[id,owner])).rows[0];
  if(!entry)fail(404,'File or folder not found.');return entry;
 };
 const parent=async(db,id,drive,owner)=>{if(!id)return null;const e=await get(db,id,owner);if(e.kind!=='folder'||e.status!=='ready'||e.drive!==drive)fail(400,'Choose a folder on this drive.');return e.id;};
 // A single lock also protects local roots that share one physical filesystem.
 const lock=db=>db.query("SELECT pg_advisory_xact_lock(hashtextextended('csquest:library:storage',0))");
 const sharing=createLibraryAccess({pool,ownerId,drives,inspect,lock});
 const tools=createLibraryTools({pool,ownerId,drives,inspect,lock,get,parent,cleanup,rows,sharing});
 const experience=createLibraryExperience({pool,ownerId,drives,get,sharing});
 async function measure(db,drive){
  return measureLibraryDrive(drive,drives,(await db.query('SELECT * FROM csquest_library_entries')).rows,inspect);
 }
 async function resumeChecks(entry,drive){
  const size=Number(entry.uploaded);if(!size)return [];
  if(drive.kind==='object')return entry.object_upload?.checks||[];
  const handle=await openLibraryFile(drive,entry.id);
  try{
   if((await handle.stat()).size<size)fail(409,'Upload data is missing or shortened. Cancel this transfer and upload the original file again.');
   const ranges=[{start:0,length:Math.min(size,RESUME_CHECK_BYTES)}];
   if(size>RESUME_CHECK_BYTES)ranges.push({start:size-RESUME_CHECK_BYTES,length:RESUME_CHECK_BYTES});
   for(const range of ranges){
    const data=Buffer.alloc(range.length);let read=0;
    while(read<data.length){const result=await handle.read(data,read,data.length-read,range.start+read);if(!result.bytesRead)fail(409,'Upload data changed. Cancel this transfer and retry.');read+=result.bytesRead;}
    range.sha256=createHash('sha256').update(data).digest('hex');
   }
   return ranges;
  }finally{await handle.close();}
 }
 async function cleanup(db,drive,entries){
  const lookup=new Map(entries.map(e=>[e.id,e])),depth=e=>{let n=0;while(e?.parent_id&&n<100){n++;e=lookup.get(e.parent_id);}return n;};
  for(const e of entries.filter(e=>e.status==='deleting'||e.status==='uploading'&&new Date(e.expires_at).getTime()<Date.now()).sort((a,b)=>depth(b)-depth(a))){
   if(drive.kind==='object'&&(e.kind==='file'||e.object_key))await drive.objectStore.remove(e.id,e.object_upload);
   if(e.kind==='file')await fs.unlink(path.join(drive.root,e.id)).catch(error=>{if(error.code!=='ENOENT')throw error;});
   await db.query('DELETE FROM csquest_library_entries WHERE id=$1',[e.id]);
  }
 }
 return async function handleLibrary({req,res,url,send,actor}){
  if(!url.pathname.startsWith('/api/library/'))return false;
  let chunkSlot=false;
  try{
   const rawRoute=url.pathname.slice('/api/library/'.length);
   await refreshDriveSettings(pool,drives);
   if(await sharing.publicRequest({route:rawRoute,req,res,url,send}))return true;
   const publicContext=await sharing.authorizeUpload({route:rawRoute,req,res,url});
   const route=publicContext?.route||rawRoute;if(publicContext)actor={id:ownerId};
   const role=publicContext?.readOnly?'viewer':await sharing.role(pool,actor),scope=publicContext?.readOnly?{ids:publicContext.ids}:await libraryScope(pool,actor,ownerId);
   const writeScope=await libraryWriteScope(pool,actor,ownerId);
   if(!publicContext&&await handleDriveSettings({route,req,send,actor,role,pool,drives,lock,ownerId}))return true;
   if(!publicContext&&await experience({route,req,res,url,send,actor,role,scope}))return true;
   if(await tools({route,req,res,url,send,actor,role,scope,writeScope}))return true;
   const methods={access:['GET','POST'],'access-remove':['POST'],'public-links':['GET','POST'],'public-link-remove':['POST'],storage:['GET'],uploads:['GET'],details:['GET'],list:['GET'],folders:['GET'],folder:['POST'],move:['POST'],prepare:['POST'],upload:['GET','POST'],chunk:['PUT'],complete:['POST'],cancel:['POST'],rename:['POST'],delete:['POST'],file:['GET','HEAD']};
   if(!methods[route])fail(404,'Library action not found.');
   if(!methods[route].includes(req.method))fail(405,'Method not allowed.');
   if(!['GET','HEAD'].includes(req.method))assertSameOrigin(req);
   const management=await sharing.manage({route,req,actor});if(management){send(200,management);return true;}
   if(!['storage','details','list','folders','file'].includes(route))await sharing.assertWrite(pool,actor);
   if(route==='storage'){
    const volumes=[];
    for(const drive of drives.filter(d=>!scope||scope.drives.has(d.id))){
     try{
      if(drive.kind==='object')await syncObjectInventory({pool,ownerId,drive,lock});
      const volume=await transaction(pool,async db=>{
       await lock(db);
       await inspect(drive);await cleanup(db,drive,await rows(db,drive.id));
       return measure(db,drive);
      });volumes.push(volume);
     }catch(error){console.error('Library drive unavailable:',drive.id,error.code||error.message);volumes.push({id:drive.id,name:drive.name,quota:drive.quota,kind:drive.kind||'disk',bucket:drive.bucket,online:false,error:'Drive unavailable. Check its mount and service permissions.'});}
    }
    const disks=volumes.filter(v=>v.kind!=='object'),shared=disks.length>1&&disks.every(v=>v.online&&v.device===disks[0].device);
    send(200,{role,drives:volumes.map(({device,...v})=>({...v,canWrite:canWriteLocation(writeScope,v.id,null),...(role!=='owner'?{total:null,free:null,buffer:null}:{}),shared})),checkedAt:new Date().toISOString(),chunkBytes:CHUNK_BYTES});return true;
   }
   if(route==='uploads'){
    const pending=(await pool.query("SELECT * FROM csquest_library_entries WHERE owner_id=$1 AND status='uploading' AND expires_at>now() ORDER BY created_at",[ownerId])).rows.map(publicEntry);
    send(200,{uploads:pending.filter(e=>canWriteLocation(writeScope,e.drive,e.parent))});return true;
   }
   if(route==='upload'&&req.method==='GET'){
    const entry=await get(pool,url.searchParams.get('id'),ownerId);
    assertLocationWrite(writeScope,entry.drive,entry.parent_id);
    if(entry.kind!=='file')fail(400,'Choose an uploaded file.');
    if(entry.status!=='uploading'&&entry.status!=='ready')fail(404,'Upload is no longer available.');
    if(entry.status==='uploading'&&new Date(entry.expires_at).getTime()<Date.now())fail(410,'This upload session expired. Dismiss the transfer and start a new upload.');
    const drive=drives.find(d=>d.id===entry.drive);await inspect(drive);
    send(200,{...publicEntry(entry),verified:!!entry.integrity_checksum,chunks:await uploadChunks(pool,entry.id),chunkBytes:CHUNK_BYTES,resumeChecks:entry.status==='uploading'?await resumeChecks(entry,drive):[]});return true;
   }
   if(route==='details'){
    const entry=await get(pool,url.searchParams.get('id'),ownerId);assertLibraryScope(scope,entry.id);
    if(entry.status!=='ready')fail(404,'File or folder is not ready.');
    const drive=drives.find(d=>d.id===entry.drive);await inspect(drive);
    const location=[];let ancestor=entry.parent_id;
    for(let depth=0;ancestor;depth++){if(depth>=100)fail(409,'Folder structure is invalid.');const p=await get(pool,ancestor,ownerId);if(!scope||scope.ids.has(p.id))location.unshift(p.name);ancestor=p.parent_id;}
    const detail={...publicEntry(entry),driveName:drive.name,location,integrityVerified:!!entry.integrity_checksum,integrityChecksum:entry.integrity_checksum,extension:entry.kind==='file'?path.extname(entry.name).toLowerCase():null,mediaType:types[path.extname(entry.name).toLowerCase()]||null};
    if(entry.kind==='file'){
     const handle=await openLibraryFile(drive,entry.id);
     try{const stat=await handle.stat();if(stat.size!==Number(entry.size))fail(409,'Stored file size does not match its inventory.');detail.fileModifiedAt=stat.mtime.toISOString();detail.sizeOnDisk=Number.isFinite(stat.blocks)&&stat.blocks>0?stat.blocks*512:null;}finally{await handle.close();}
    }else{
     const children=(await pool.query("SELECT kind,count(*)::int AS count FROM csquest_library_entries WHERE parent_id=$1 AND owner_id=$2 AND status='ready' GROUP BY kind",[entry.id,ownerId])).rows;
     detail.fileCount=children.find(r=>r.kind==='file')?.count||0;detail.folderCount=children.find(r=>r.kind==='folder')?.count||0;
    }
    send(200,detail);return true;
   }
   if(route==='file'){
    const e=await get(pool,url.searchParams.get('id'),ownerId);assertLibraryScope(scope,e.id);
    if(e.kind!=='file'||e.status!=='ready')fail(404,'File is not ready.');
    if(req.method==='GET'&&url.searchParams.get('download')==='1'&&(!req.headers.range||/^bytes=0-/.test(req.headers.range)))await recordLibraryActivity(pool,{ownerId,action:'download_started',entry:e});
    await streamLibraryFile({req,res,url,entry:e,drive:drives.find(d=>d.id===e.drive),inspect});return true;
   }
   if(route==='folders'){
    const drive=drives.find(d=>d.id===url.searchParams.get('drive'));if(!drive)fail(400,'Choose a drive.');if(scope&&!scope.drives.has(drive.id))fail(404,'This drive is outside your Library access.');await inspect(drive);
    const folders=(await pool.query("SELECT * FROM csquest_library_entries WHERE owner_id=$1 AND drive=$2 AND kind='folder' AND status='ready' ORDER BY lower(name)",[ownerId,drive.id])).rows.map(publicEntry);
    send(200,{rootWritable:canWriteLocation(writeScope,drive.id,null),folders:folders.filter(f=>!scope||scope.ids.has(f.id)).map(f=>({...f,canWrite:canWriteLocation(writeScope,f.drive,f.id),parent:scope&&!scope.ids.has(f.parent)?null:f.parent}))});return true;
   }
   if(route==='list'){
    const drive=drives.find(d=>d.id===url.searchParams.get('drive'));if(!drive)fail(400,'Choose a drive.');if(scope&&!scope.drives.has(drive.id))fail(404,'This drive is outside your Library access.');await inspect(drive);
    const folder=await parent(pool,url.searchParams.get('parent'),drive.id,ownerId),breadcrumbs=[];
    if(folder)assertLibraryScope(scope,folder);let ancestor=folder;
    for(let depth=0;ancestor;depth++){
     if(depth>=100)fail(400,'Folder nesting limit reached.');const e=await get(pool,ancestor,ownerId);if(!scope||scope.ids.has(e.id))breadcrumbs.unshift({id:e.id,name:e.name});ancestor=e.parent_id;
    }
    const entries=(await pool.query("SELECT * FROM csquest_library_entries WHERE owner_id=$1 AND drive=$2 AND (parent_id IS NOT DISTINCT FROM $3::uuid OR $3::uuid IS NULL AND id=ANY($4::uuid[])) AND status='ready' ORDER BY kind DESC,lower(name)",[ownerId,drive.id,folder,scope?[...scope.roots]:[]])).rows.map(publicEntry);
    send(200,{entries:entries.filter(e=>!scope||scope.ids.has(e.id)).map(e=>({...e,canWrite:canWriteLocation(writeScope,e.drive,e.parent)})),canWrite:canWriteLocation(writeScope,drive.id,folder),breadcrumbs});return true;
   }
   // Receive the bounded body BEFORE borrowing a transaction connection or taking
   // the shared capacity lock. Slow senders must not serialize all other transfers.
   let chunkData;
   if(route==='chunk'){
    const entry=await get(pool,url.searchParams.get('id'),ownerId),offset=Number(url.searchParams.get('offset'));
    assertLocationWrite(await libraryWriteScope(pool,actor,ownerId),entry.drive,entry.parent_id);
    if(entry.status!=='uploading')fail(409,'Upload is not active.');
    if(!url.searchParams.has('offset')||!Number.isSafeInteger(offset)||offset!==Number(entry.uploaded))fail(409,'Upload offset changed. Resume from its saved position.');
    const length=Number(req.headers['content-length']);
    if(req.headers['content-length']!==undefined&&(!Number.isSafeInteger(length)||length>CHUNK_BYTES||offset+length>Number(entry.size)))fail(413,'Upload chunk is too large.');
    if(receivingChunks>=8)fail(429,'Too many active upload chunks. Retry this transfer shortly.');
    receivingChunks++;chunkSlot=true;
    const chunks=[];let count=0;
    for await(const chunk of req){count+=chunk.length;if(count>CHUNK_BYTES||offset+count>Number(entry.size))fail(413,'Upload chunk is too large.');chunks.push(chunk);}
    if(!count)fail(400,'Upload chunk is empty.');
    chunkData=Buffer.concat(chunks,count);
   }
   const body=route==='chunk'?null:publicContext?.body||await readBody(req);
   const result=await transaction(pool,async db=>{
    let e,drive;
    if(['folder','upload','prepare'].includes(route)){drive=drives.find(d=>d.id===body.drive);if(!drive)fail(400,'Choose a drive.');}
    else{try{e=await get(db,route==='chunk'?url.searchParams.get('id'):body.id,ownerId);}catch(error){if(error.status===404&&['delete','cancel'].includes(route))return {ok:true};throw error;}drive=drives.find(d=>d.id===e.drive);}
    if(['chunk','complete'].includes(route)&&drive.kind==='object')await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['csquest:library:entry:'+e.id]);else await lock(db);
    await sharing.assertWrite(db,actor);
    if(publicContext)await sharing.assertUpload(db,publicContext,e);
    const currentWrite=await libraryWriteScope(db,actor,ownerId);
    if(e)assertEntryWrite(currentWrite,e);else assertLocationWrite(currentWrite,drive.id,body.parent||null);
    // Chunk commits still serialize capacity decisions and durable writes across
    // processes, but never hold the lock while receiving network data.
    await inspect(drive);if(!['chunk','complete'].includes(route))await cleanup(db,drive,await rows(db,drive.id));
    if(e){try{e=await get(db,e.id,ownerId);}catch(error){if(error.status===404&&['delete','cancel'].includes(route))return {ok:true};throw error;}}
    if(route==='prepare'){
     if(!Array.isArray(body.files)||!body.files.length||body.files.length>100)fail(400,'Select between 1 and 100 files at a time.');
     const folder=await parent(db,body.parent,drive.id,ownerId);
     const files=[];let baseDepth=0,ancestor=folder;while(ancestor){baseDepth++;ancestor=(await get(db,ancestor,ownerId)).parent_id;}
     for(const f of body.files){
      if(!f||!Number.isSafeInteger(f.size)||f.size<0)fail(400,'Invalid file size.');
      if(drive.kind==='object'&&f.size>OBJECT_PART_BYTES*10000)fail(413,'This file exceeds the Object Storage multipart limit.');
      let destination=folder,name=filename(f.name);const segments=f.path?String(f.path).split('/'):[];
      if(baseDepth+segments.length>99||segments.some(s=>!s||s==='.'||s==='..'||s.includes('\\')))fail(400,'Invalid directory path.');
      if(segments.length&&segments.at(-1)!==name)fail(400,'Directory filename does not match.');
      for(const segment of segments.slice(0,-1)){
       const label=filename(segment),found=(await db.query("SELECT * FROM csquest_library_entries WHERE owner_id=$1 AND drive=$2 AND parent_id IS NOT DISTINCT FROM $3::uuid AND lower(name)=lower($4)",[ownerId,drive.id,destination,label])).rows[0];
       if(found){if(found.kind!=='folder'||found.status!=='ready')fail(409,'A file conflicts with an uploaded directory.');destination=found.id;}else{destination=(await db.query("INSERT INTO csquest_library_entries(id,owner_id,drive,parent_id,name,kind) VALUES($1,$2,$3,$4,$5,'folder') RETURNING id",[randomUUID(),ownerId,drive.id,destination,label])).rows[0].id;}
      }
      const existing=(await db.query('SELECT * FROM csquest_library_entries WHERE owner_id=$1 AND drive=$2 AND parent_id IS NOT DISTINCT FROM $3::uuid AND lower(name)=lower($4)',[ownerId,drive.id,destination,name])).rows[0];
      let replaceId=null,finalName=null,skip=false;
      if(existing){
       if(body.conflict==='skip')skip=true;
       else if(body.conflict==='keep'){const ext=path.extname(name),stem=name.slice(0,name.length-ext.length);let i=2;do{name=filename(stem.slice(0,170)+` (${i++})`+ext);}while((await db.query('SELECT id FROM csquest_library_entries WHERE owner_id=$1 AND drive=$2 AND parent_id IS NOT DISTINCT FROM $3::uuid AND lower(name)=lower($4)',[ownerId,drive.id,destination,name])).rowCount);}
       else if(body.conflict==='replace'&&existing.kind==='file'&&existing.status==='ready'){replaceId=existing.id;finalName=existing.name;name='upload-'+randomUUID();}
       else fail(409,'A file or folder with this name already exists.');
      }
      files.push({name,size:f.size,parent:destination,replaceId,finalName,skip});
     }
     const total=files.filter(f=>!f.skip).reduce((sum,f)=>sum+f.size,0),usage=await measure(db,drive);
     if(!usage.writable||!Number.isSafeInteger(total)||total>usage.available)fail(507,'The selected files exceed the available library space. No uploads were started.');
     await sharing.checkCaps(db,drive,files);
     const prepared=[];
     for(const file of files){
      if(file.skip){prepared.push({skipped:true,name:file.name,size:file.size});continue;}
      const duplicate=prepared.some(p=>!p.skipped&&p.parent===file.parent&&p.name.toLowerCase()===file.name.toLowerCase());if(duplicate)fail(409,'This selection contains duplicate filenames.');
      const entry=(await db.query("INSERT INTO csquest_library_entries(id,owner_id,drive,parent_id,name,kind,size,status,expires_at) VALUES($1,$2,$3,$4,$5,'file',$6,'uploading',now()+interval '24 hours') RETURNING *",[randomUUID(),ownerId,drive.id,file.parent,file.name,file.size])).rows[0];
      await db.query('UPDATE csquest_library_entries SET parent_id=$2,replace_id=$3,final_name=$4 WHERE id=$1',[entry.id,file.parent,file.replaceId,file.finalName]);entry.parent_id=file.parent;entry.final_name=file.finalName;
      if(publicContext)await db.query('UPDATE csquest_library_entries SET public_link_id=$2,public_session_hash=$3 WHERE id=$1',[entry.id,publicContext.link.id,publicContext.sessionHash]);
      prepared.push({...publicEntry(entry),chunkBytes:CHUNK_BYTES});
     }
     return {uploads:prepared};
    }
    if(route==='folder'||route==='upload'){
     const name=filename(body.name),folder=await parent(db,body.parent,drive.id,ownerId),id=randomUUID();
     if(route==='upload'&&drive.kind==='object'&&body.size>OBJECT_PART_BYTES*10000)fail(413,'This file exceeds the Object Storage multipart limit.');
     if(route==='upload')await sharing.checkCaps(db,drive,[{parent:folder,size:body.size}]);
     if(route==='folder'){
      // Bound the depth of the complete tree, not just its displayed breadcrumb.
      let ancestor=folder,depth=0;while(ancestor){if(++depth>=99)fail(400,'Folder nesting limit reached.');ancestor=(await get(db,ancestor,ownerId)).parent_id;}
      const entry=(await db.query("INSERT INTO csquest_library_entries(id,owner_id,drive,parent_id,name,kind) VALUES($1,$2,$3,$4,$5,'folder') RETURNING *",[id,ownerId,drive.id,folder,name])).rows[0];return publicEntry(entry);
     }
     if(!Number.isSafeInteger(body.size)||body.size<0)fail(400,'Invalid file size.');
     const usage=await measure(db,drive);
     if(!usage.writable||body.size>usage.available)fail(507,'This file exceeds the available library space on this drive.');
     const entry=(await db.query("INSERT INTO csquest_library_entries(id,owner_id,drive,parent_id,name,kind,size,status,expires_at) VALUES($1,$2,$3,$4,$5,'file',$6,'uploading',now()+interval '24 hours') RETURNING *",[id,ownerId,drive.id,folder,name,body.size])).rows[0];
     // Inventory commits before any bytes are written. Chunks create the opaque file.
     return {...publicEntry(entry),chunkBytes:CHUNK_BYTES};
    }
    if(route==='chunk'){
     if(e.status!=='uploading')fail(409,'Upload is not active.');
     if(new Date(e.expires_at).getTime()<Date.now())fail(409,'This upload expired. Cancel it and upload the original file again.');
     const offset=Number(url.searchParams.get('offset'));
     if(!url.searchParams.has('offset')||!Number.isSafeInteger(offset)||offset!==Number(e.uploaded))fail(409,'Upload offset changed. Resume from its saved position.');
     const count=chunkData.length;
     const digest=await recordChunk(db,e,offset,chunkData,req.headers['x-csquest-chunk-sha256']);
     const usage=await measure(db,drive);
     if(!usage.writable||usage.free-count<usage.buffer)fail(507,'Upload paused to preserve space for the platform.');
     if(drive.kind==='object'){
      const state=await writeObjectChunk(drive,e,chunkData,offset);
      if(publicContext)await sharing.assertUpload(db,publicContext,e);
      assertEntryWrite(await libraryWriteScope(db,actor,ownerId),e);
      await db.query("UPDATE csquest_library_entries SET object_upload=$3,uploaded=$2,updated_at=now(),expires_at=now()+interval '24 hours' WHERE id=$1",[e.id,offset+count,state]);
      return {id:e.id,uploaded:offset+count};
     }
     const location=path.join(drive.root,e.id);
     if(!offset){const fresh=await fs.open(location,'ax',0o600).catch(error=>{if(error.code!=='EEXIST')throw error;return null;});await fresh?.close();}
     const handle=await openLibraryFile(drive,e.id,'r+');
     try{if((await handle.stat()).size<offset)fail(409,'Upload data is missing or shortened. Cancel this transfer and upload the original file again.');await handle.truncate(offset);let written=0;while(written<chunkData.length){const part=await handle.write(chunkData,written,chunkData.length-written,offset+written);written+=part.bytesWritten;}await handle.sync();const stored=Buffer.alloc(count);let read=0;while(read<count){const part=await handle.read(stored,read,count-read,offset+read);if(!part.bytesRead)fail(409,'Stored upload chunk is incomplete.');read+=part.bytesRead;}if(checksum(stored)!==digest)fail(422,'Stored upload checksum mismatch. Retry this chunk.');}finally{await handle.close();}
     await db.query("UPDATE csquest_library_entries SET uploaded=$2,updated_at=now(),expires_at=now()+interval '24 hours' WHERE id=$1",[e.id,offset+count]);
     return {id:e.id,uploaded:offset+count};
    }
    if(route==='complete'){
     if(e.status==='ready')return {...publicEntry(e),verified:!!e.integrity_checksum};
     if(e.status!=='uploading'||Number(e.uploaded)!==Number(e.size))fail(409,'Upload has not finished.');
     const verifiedChecksum=await verifyManifest(db,e,body.checksum);
     if(drive.kind==='object'){await completeObjectUpload(drive,e);if(publicContext)await sharing.assertUpload(db,publicContext,e);assertEntryWrite(await libraryWriteScope(db,actor,ownerId),e);}
     else {
     if(Number(e.size)===0){const h=await fs.open(path.join(drive.root,e.id),'ax',0o600).catch(error=>{if(error.code!=='EEXIST')throw error;return null;});await h?.close();}
     const h=await openLibraryFile(drive,e.id,'r+');try{if((await h.stat()).size<Number(e.size))fail(409,'Upload data is missing or shortened. Cancel this transfer and upload the original file again.');await h.truncate(Number(e.size));await h.sync();}finally{await h.close();}
     }
     if(e.replace_id){const original=await get(db,e.replace_id,ownerId);if(original.status!=='ready'||original.parent_id!==e.parent_id||original.name!==e.final_name)fail(409,'The original file changed. Cancel and retry this replacement.');await db.query("UPDATE csquest_library_entries SET name=$2,status='deleting' WHERE id=$1",[original.id,'replaced-'+original.id]);await db.query('UPDATE csquest_library_entries SET name=final_name,final_name=NULL,replace_id=NULL WHERE id=$1',[e.id]);for(const table of ['csquest_library_public_links','csquest_lesson_resources','csquest_resource_notes','csquest_library_preferences'])await db.query(`UPDATE ${table} SET entry_id=$1 WHERE entry_id=$2`,[e.id,original.id]);await db.query('UPDATE csquest_library_playlists SET entry_ids=array_replace(entry_ids,$1::uuid,$2::uuid),updated_at=now() WHERE $1::uuid=ANY(entry_ids)',[original.id,e.id]);}
     const entry=(await db.query("UPDATE csquest_library_entries SET status='ready',expires_at=NULL,updated_at=now(),integrity_checksum=$2 WHERE id=$1 RETURNING *",[e.id,verifiedChecksum])).rows[0];return {...publicEntry(entry),verified:!!verifiedChecksum};
    }
    if(route==='move'){
     if(e.status!=='ready')fail(409,'Finish the upload first.');
     const target=await parent(db,body.parent,drive.id,ownerId);assertLocationWrite(currentWrite,drive.id,target);let ancestor=target,depth=0;
     while(ancestor){if(ancestor===e.id)fail(400,'A folder cannot be moved inside itself or a subfolder.');if(++depth>=99)fail(400,'Folder nesting limit reached.');ancestor=(await get(db,ancestor,ownerId)).parent_id;}
     if(e.kind==='folder'){
      const height=Number((await db.query('WITH RECURSIVE subtree AS (SELECT id,0 AS depth FROM csquest_library_entries WHERE id=$1 UNION ALL SELECT e.id,s.depth+1 FROM csquest_library_entries e JOIN subtree s ON e.parent_id=s.id WHERE e.kind=\'folder\' AND s.depth<100) SELECT max(depth) AS height FROM subtree',[e.id])).rows[0].height);
      if(depth+height>=99)fail(400,'Folder nesting limit reached.');
     }
     const moved=(await db.query('UPDATE csquest_library_entries SET parent_id=$2,updated_at=now() WHERE id=$1 RETURNING *',[e.id,target])).rows[0];return {...publicEntry(moved),undoId:await recordLibraryUndo(db,actor,[{id:e.id,name:e.name,parent:e.parent_id}],[{id:e.id,name:e.name,parent:target}],'Move '+e.name)};
    }
    if(route==='rename'){
     if(e.status!=='ready')fail(409,'Finish the upload first.');
     const entry=(await db.query('UPDATE csquest_library_entries SET name=$2,updated_at=now() WHERE id=$1 RETURNING *',[e.id,filename(body.name)])).rows[0];return {...publicEntry(entry),undoId:await recordLibraryUndo(db,actor,[{id:e.id,name:e.name,parent:e.parent_id}],[{id:e.id,name:entry.name,parent:e.parent_id}],'Rename '+e.name)};
    }
    if(route==='cancel'&&e.status!=='uploading')fail(409,'Upload is no longer active.');
    if(e.kind==='folder'&&(await db.query('SELECT 1 FROM csquest_library_entries WHERE parent_id=$1 LIMIT 1',[e.id])).rowCount)fail(409,'Empty this folder before deleting it.');
    // A committed tombstone makes filesystem deletion restart-safe.
    await db.query("UPDATE csquest_library_entries SET status='deleting' WHERE id=$1",[e.id]);return {ok:true};
   });
   // Perform tombstone cleanup in a new transaction after the mark is durable.
   if(['cancel','delete','complete'].includes(route)){
    await transaction(pool,async db=>{const e=(await db.query('SELECT * FROM csquest_library_entries WHERE id=$1 AND owner_id=$2',[body.id,ownerId])).rows[0];if(!e)return;const drive=drives.find(d=>d.id===e.drive);await lock(db);await inspect(drive);await cleanup(db,drive,await rows(db,drive.id));if(route==='complete'&&drive.kind==='object')await fs.unlink(path.join(drive.root,e.id)).catch(error=>{if(error.code!=='ENOENT')throw error;});});
   }
   send(200,result);
  }catch(error){
   if(res.headersSent){res.destroy();return true;}
   const status=error.status||(error.code==='23505'?409:503);
   if(!error.status&&error.code!=='23505')console.error('Library operation failed:',error.code||error.message);
   send(status,{error:error.status?error.message:error.code==='23505'?'A file or folder with this name already exists.':'Library storage is unavailable. Please refresh and retry.'});
  }finally{if(chunkSlot)receivingChunks--;}
  return true;
 };
}
