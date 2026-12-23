import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {portraitDay,portraitFields} from '../dist/portrait.mjs';
import {SearchError} from './bocha.mjs';

const digest=text=>createHash('sha256').update(text).digest('hex');
const isActivity=row=>Boolean(row.activityId||portraitFields[row.field]?.activityScoped);
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
const shiftDay=(day,days)=>new Date(Date.parse(day+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);

export function memoryLayer(row){
  if(isActivity(row))return 'activity';
  if(portraitFields[row.field]?.preference)return 'preference';
  if(['currentCity','membershipStatus'].includes(row.field))return 'temporary';
  if(['student','developer','schoolName'].includes(row.field))return 'identity';
  return 'resource';
}

// A calendar period is a hard ceiling, even if an older client omitted validUntil.
function scopeLimit(row,deadlines){
  const dates=[row.validUntil,deadlines.get(row.activityId)];
  if(row.field==='currentCity'&&row.confirmedAt)dates.push(portraitDay(row.confirmedAt));
  if(isActivity(row)&&row.period){
    if(datePattern.test(row.period))dates.push(row.period);
    if(/^\d{4}-(0[1-9]|1[0-2])$/.test(row.period)){
      const [year,month]=row.period.split('-').map(Number);
      dates.push(new Date(Date.UTC(year,month,0)).toISOString().slice(0,10));
    }
  }
  return dates.filter(x=>typeof x==='string'&&datePattern.test(x)).sort()[0]||null;
}

export function compactMemory(d,now){
  const today=portraitDay(now),cutoff=shiftDay(today,-30),yesterday=shiftDay(today,-1);
  const deadlines=new Map(d.activities.map(a=>[a.id,a.deadline]));
  d.facts=d.facts.filter(row=>{
    if(row.status==='superseded')return false;
    row.layer=memoryLayer(row);
    if(row.status==='deleted'){
      row.deletedAt||=now.toISOString();
      if(portraitDay(row.deletedAt)<=cutoff)return false;
    }
    row.validUntil=scopeLimit(row,deadlines);
    if(!row.validUntil||row.validUntil>=today)return true;
    // Membership and explicitly dated personal details remain available
    // for reconfirmation for 30 days, never for matching after expiry.
    return !isActivity(row)&&row.field!=='currentCity'&&row.validUntil>=cutoff;
  });
  d.drafts=d.drafts.filter(row=>{
    if(row.status!=='pending')return false;
    row.validUntil=scopeLimit(row,deadlines);
    // Keep a one-day conflict window for a confirmation from an open tab.
    if(row.validUntil&&row.validUntil<yesterday)return false;
    return !row.createdAt||portraitDay(row.createdAt)>cutoff;
  });
  for(const [key,until] of Object.entries(d.suppressed)){
    if(!(Date.parse(until)>+now))delete d.suppressed[key];
  }
  if(d.interview&&d.interview.day!==today){delete d.interview;delete d.selection;}
  for(const [id,end] of deadlines){
    if(end&&datePattern.test(end)&&end<today&&d.dismissed)delete d.dismissed[id];
  }
  d.activities=d.activities.filter(a=>!datePattern.test(a.deadline)||a.deadline>=today);
  // A snapshot is not a second source of truth for expiring conditions.
  // Strip redundant raw values so a deleted or expired fact cannot linger here.
  for(const field of Object.keys(portraitFields))delete d.profile[field];
  delete d.profile.banks;delete d.profile.paymentApps;delete d.profile.cardTypes;
  for(const account of d.profile.platformAccounts||[]){
    delete account.isNewUser;delete account.firstBinding;delete account.firstPayment;
    delete account.membershipStatus;delete account.everSubscribed;
    if(account.expiresAt&&account.expiresAt<cutoff)delete account.expiresAt;
  }
}

async function replace(file,text){
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{
    await fs.writeFile(tmp,text,{mode:0o600,flag:'wx'});
    await fs.rename(tmp,file);
  }finally{await fs.unlink(tmp).catch(()=>{});}
}
async function readOptional(file){
  try{return await fs.readFile(file,'utf8');}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function validateRows(obj){
  if(!Array.isArray(obj?.facts)||!Array.isArray(obj.drafts))throw Error('invalid rows');
}
function validateActivityData(obj){
  if(!Array.isArray(obj.activities)||!obj.suppressed||typeof obj.suppressed!=='object')throw Error('invalid activity data');
}

// The atomic replacement of the small profile is the commit point. A crash
// between the two renames leaves a hash-addressed, recoverable staged ledger.
export class PortraitFiles{
  constructor(file){
    this.file=file;
    this.ledger=file.replace(/\.json$/iu,'')+'.activities.json';
    this.stage=this.ledger+'.next';
    this.hash=null;
  }
  async load(){
    try{
      const text=await readOptional(this.file);
      const raw=await readOptional(this.ledger);
      if(text===null){
        if(raw!==null)throw Error('missing profile');
        return {version:2,revision:0,legacyImported:false,profile:{},preferences:{},facts:[],drafts:[],activities:[],suppressed:{}};
      }
      const core=JSON.parse(text);
      validateRows(core);
      if(!Number.isSafeInteger(core.revision)||!core.profile||typeof core.profile!=='object'||Array.isArray(core.profile))throw Error('invalid profile');
      if(core.version===1){
        validateActivityData(core);
        if(raw!==null)throw Error('ambiguous migration');
        return core;
      }
      if(core.version!==2||typeof core.activityHash!=='string')throw Error('unknown version');
      const {activityHash,...data}=core;
      const staged=raw===null||digest(raw)!==activityHash;
      const ledgerText=staged?await readOptional(this.stage):raw;
      if(ledgerText===null||digest(ledgerText)!==activityHash)throw Error('activity file mismatch');
      const ledger=JSON.parse(ledgerText);
      validateRows(ledger);validateActivityData(ledger);
      if(ledger.version!==1||ledger.facts.some(r=>!isActivity(r))||core.facts.some(isActivity))throw Error('invalid split');
      if(staged)await fs.rename(this.stage,this.ledger);
      else await fs.unlink(this.stage).catch(()=>{});
      this.hash=activityHash;
      const {activities,selection,interview,dismissed,suppressed}=ledger;
      return {...data,activities,selection,interview,dismissed,suppressed,
        facts:[...core.facts,...ledger.facts],drafts:[...core.drafts,...ledger.drafts]};
    }catch{
      throw new SearchError('PORTRAIT_READ','画像或活动记录无法读取，请检查两份配套文件。原文件未被覆盖',500);
    }
  }
  async save(d){
    const {activities,selection,interview,dismissed,suppressed,facts,drafts,...core}=d;
    const ledgerText=JSON.stringify({version:1,activities,selection,interview,dismissed,suppressed,
      facts:facts.filter(isActivity),drafts:drafts.filter(isActivity)});
    const activityHash=digest(ledgerText);
    const text=JSON.stringify({...core,version:2,activityHash,
      facts:facts.filter(r=>!isActivity(r)),drafts:drafts.filter(r=>!isActivity(r))},null,2);
    await fs.mkdir(path.dirname(this.file),{recursive:true});
    if(this.pending){await fs.rename(this.stage,this.ledger);this.pending=false;}
    const changed=activityHash!==this.hash;
    if(changed)await replace(this.stage,ledgerText);
    try{await replace(this.file,text);}
    catch(error){if(changed)await fs.unlink(this.stage).catch(()=>{});throw error;}
    this.hash=activityHash;
    if(changed){
      this.pending=true;
      try{await fs.rename(this.stage,this.ledger);this.pending=false;}
      catch{/* The committed staged file is recovered on next save or startup. */}
    }
  }
}
