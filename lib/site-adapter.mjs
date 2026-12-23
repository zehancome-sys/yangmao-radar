import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {SearchError} from './bocha.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const ADAPTER_VERSION=2;
export function adaptedSource(value){
  const u=new URL(value);if(u.search)return null;
  const host=u.hostname.replace(/^www\./,'');
  if(host==='daydayzhuan.com'&&['/','/yangmao','/yangmao/'].includes(u.pathname))return 'dayday';
  if(host==='saibodan.com'&&u.pathname==='/')return 'saibodan';
  return null;
}
export function adaptedArticle(value){
  const u=new URL(value),host=u.hostname.replace(/^www\./,'');
  return host==='daydayzhuan.com'&&/^\/article\/\d+$/.test(u.pathname)||host==='saibodan.com'&&/^\/deals\/[a-z0-9-]+$/.test(u.pathname);
}
export class SiteAdapter{
  constructor(){this.queue=Promise.resolve();}
  call(data){
    const task=this.queue.then(()=>new Promise((resolve,reject)=>{
      const child=spawn(path.join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python'),['-u',path.join(root,'python','site_worker.py')],{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONUTF8:'1'}});
      let buffer='',result,error,settled=false;
      const finish=(reason,value)=>{if(settled)return;settled=true;clearTimeout(timer);reason?reject(reason):resolve(value);};
      const fail=()=>finish(new SearchError('SITE_ADAPTER',error||'站点适配器未就绪，请检查 Python 依赖；已有缓存已保留',503));
      const timer=setTimeout(()=>{child.kill();finish(new SearchError('SITE_TIMEOUT','站点更新超时，已有缓存已保留',504));},600000);
      child.on('error',fail);child.stdin.on('error',fail);child.stderr.on('data',()=>{});
      child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{
        buffer+=chunk;if(Buffer.byteLength(buffer)>8_000_000){child.kill();fail();return;}
        let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);try{const msg=JSON.parse(line);if(msg.result)result=msg.result;if(msg.error)error=msg.error;}catch{/* Ignore non-protocol package diagnostics. */}}
      });
      child.on('close',code=>code===0&&result?finish(null,result):fail());
      child.stdin.end(JSON.stringify(data)+'\n');
    }));
    this.queue=task.catch(()=>{});return task;
  }
  collect(source,asOf){return this.call({action:'collect',source,asOf});}
  read(url,html){return this.call({action:'read',url,html});}
}
