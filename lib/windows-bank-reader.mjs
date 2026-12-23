import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {sourceNetworkSettings} from './source-network.mjs';
import {SearchError} from './bocha.mjs';

export function validateWindowsBankUrl(value) {
  let url;try{url=new URL(value);}catch{throw new SearchError('WINDOWS_BANK_URL','公开接口地址无效',400);}
  if(url.protocol!=='https:'||url.hostname!=='papi.icbc.com.cn'||url.port||url.username||url.password||url.hash||url.pathname!=='/cmspage/columns/webpart/webservice/channelSummaryList')throw new SearchError('WINDOWS_BANK_URL','系统网络备用读取仅允许固定的工行公开列表接口',400);
  return url.href;
}
export function createWindowsBankReader({platform=process.platform,spawnImpl=spawn,settingsLoader=sourceNetworkSettings,scriptLoader=()=>fs.readFile(new URL('./windows-bank-reader.ps1',import.meta.url),'utf8')}={}) {
  return async function readWindowsBank(value,{networkMode='auto'}={}) {
    const url=validateWindowsBankUrl(value);
    if(platform!=='win32')throw new SearchError('WINDOWS_BANK_UNAVAILABLE','系统网络备用读取仅适用于Windows',503);
    if(!['auto','direct','proxy'].includes(networkMode))throw new SearchError('SOURCE_ROUTE','来源网络方式无效',400);
    const settings=await settingsLoader('https:');
    const proxy=networkMode==='direct'?null:settings.proxy;
    if(networkMode==='proxy'&&!proxy)throw new SearchError('SOURCE_PROXY_CONFIG','未配置可用代理',503);
    const script=await scriptLoader();
    return new Promise((resolve,reject)=>{
      // Script text is fixed; URLs and credentials are sent as JSON over stdin.
      const child=spawnImpl('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
      const chunks=[];let bytes=0,settled=false;
      const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill();reject(error);}else resolve(result);};
      const timer=setTimeout(()=>finish(new SearchError('WINDOWS_BANK_TIMEOUT','Windows系统网络读取超时',504)),settings.timeoutMs+5000);
      child.on('error',()=>finish(new SearchError('WINDOWS_BANK_UNAVAILABLE','无法启动Windows系统网络读取组件',503)));
      child.stdin.on('error',()=>finish(new SearchError('WINDOWS_BANK_FAILED','系统网络组件未能接收请求',502)));
      child.stderr.on('data',()=>{});
      child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>3000000)finish(new SearchError('SOURCE_SIZE','系统网络返回数据过大',502));else chunks.push(chunk);});
      child.on('close',()=>{
        if(settled)return;
        try {
          const payload=JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,''));
          if(payload.ok!==true) {
            const detail=typeof payload.detail==='string'&&/^[A-Za-z0-9]{1,80}$/.test(payload.detail)?`（${payload.detail}）`:'';
            finish(new SearchError('WINDOWS_BANK_FAILED','Windows系统网络也未能读取工行公开接口'+detail,502));return;
          }
          if(payload.status!==200){finish(new SearchError('SOURCE_BLOCKED',`Windows系统网络请求返回HTTP ${Number(payload.status)||'未知'}，未继续尝试`,502));return;}
          if(typeof payload.bodyBase64!=='string'||!/^[A-Za-z0-9+/]*={0,2}$/.test(payload.bodyBase64))throw Error('invalid body');
          const body=Buffer.from(payload.bodyBase64,'base64');if(body.length>2000000)throw Error('oversize');
          finish(null,{url,text:body.toString('utf8'),transport:'windows-system'});
        }catch{finish(new SearchError('WINDOWS_BANK_FORMAT','系统网络组件返回格式无效',502));}
      });
      child.stdin.end(JSON.stringify({url,proxy:proxy?.href||null,timeoutMs:settings.timeoutMs}));
    });
  };
}
export const readICBCWithWindows=createWindowsBankReader();
