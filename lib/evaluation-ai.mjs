import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {contentKey,contentOf,extractionStatus} from './article-content.mjs';
import {groundedEntities} from './article-subscriptions.mjs';

export async function saveJson(file,data){
  await fs.mkdir(path.dirname(file),{recursive:true});
  const temp=file+'.'+randomUUID()+'.tmp';
  try{
    await fs.writeFile(temp,JSON.stringify(data),{flag:'wx',mode:0o600});
    await fs.rename(temp,file);
  }finally{await fs.unlink(temp).catch(()=>{});}
}

export function publicArticle(row){
  if(row.manualImport||row.inputKind==='pasted'||!row.subscriptionSourceId||!row.body||contentOf(row).length<30)return false;
  try{
    const u=new URL(row.url);
    return /^https?:$/.test(u.protocol)&&!u.username&&!u.password;
  }catch{return false;}
}

// Evaluation extractions never update the subscription cache or questionnaire.
export async function analyzeSample({rows,dir,config,analyze,onProgress=()=>{}}){
  if(rows.length>50)throw Error('一次至多评测 50 条');
  const result=new Map(),engine=createHash('sha256').update(JSON.stringify([config.baseUrl,config.model,'eval-v1'])).digest('hex');
  let failures=0;
  for(const row of rows){
    const fingerprint=contentKey(row);
    const file=path.join(dir,'cache',engine+'-'+fingerprint+'.json');
    let extraction=null,origin='skipped';
    if(extractionStatus(row)==='complete'){
      extraction=row.extraction;origin='library';
    }else if(publicArticle(row)){
      try{
        const cached=JSON.parse(await fs.readFile(file,'utf8'));
        if(cached.status==='complete'&&cached.fingerprint===fingerprint&&Array.isArray(cached.entities)){
          extraction=cached;origin='cache';
        }
      }catch(error){if(error.code!=='ENOENT')throw error;}
      if(!extraction&&failures<3){
        const body=contentOf(row);
        try{
          const raw=await analyze({title:row.title,body,useMemory:false},config);
          if(!Array.isArray(raw.entities))throw Error('无效提取');
          const entities=groundedEntities(body,raw.entities);
          extraction={fingerprint,entities,status:'complete',model:config.model,extractedAt:new Date().toISOString(),
            discarded:(Number(raw.discarded)||0)+raw.entities.length-entities.length};
          origin='model';failures=0;
        }catch{failures++;origin='error';}
        if(extraction)await saveJson(file,extraction);
      }
    }
    result.set(row.id,{extraction,origin});
    onProgress({done:result.size,total:rows.length,origin});
  }
  return result;
}
