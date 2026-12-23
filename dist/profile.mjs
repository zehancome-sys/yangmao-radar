const choice=(value,allowed,fallback='unknown')=>allowed.includes(value)?value:fallback;
const bool=value=>choice(value,['yes','no']);
const text=(value,max)=>String(value??'').trim().slice(0,max);
export function normalizePlatformAccounts(rows=[]){
  if(!Array.isArray(rows))return [];
  return rows.slice(0,15).filter(r=>r&&typeof r==='object').map((r,index)=>({
    id:/^[\w-]{1,80}$/.test(r.id||'')?r.id:`account-${index}`,
    platform:text(r.platform,80),isNewUser:bool(r.isNewUser),firstBinding:bool(r.firstBinding),firstPayment:bool(r.firstPayment),everSubscribed:bool(r.everSubscribed),
    membershipStatus:choice(r.membershipStatus,['active','inactive']),membershipName:text(r.membershipName,100),
    expiresAt:/^\d{4}-\d{2}-\d{2}$/.test(r.expiresAt||'')?r.expiresAt:'',
  }));
}
export function readProfileForm(fd,base={},bankIds=['icbc','cmb','abc','rcb']){
  const p={...base};
  for(const key of ['regions','banks','paymentApps','interests','consumptionScenes'])p[key]=fd.getAll(key);
  for(const key of ['currentCity','student','developer','allowPaid','allowBinding','schoolEmail','educationVerification','allowAutoRenew'])p[key]=fd.get(key)||'unknown';
  p.cardTypes=Object.fromEntries(bankIds.map(id=>[id,fd.get(`cardType_${id}`)||'unknown']));
  p.rcbName=text(fd.get('rcbName'),60);p.schoolName=text(fd.get('schoolName'),100);
  p.additionalConditions=text(fd.get('additionalConditions'),2000);p.plannedPurchases=text(fd.get('plannedPurchases'),500);
  p.maxMinutes=Number(fd.get('maxMinutes'))||15;
  const spend=String(fd.get('maxExtraSpend')??'').trim();p.maxExtraSpend=spend!==''&&Number.isFinite(Number(spend))&&Number(spend)>=0?Math.min(1000000,Math.round(Number(spend)*100)/100):null;
  p.platformAccounts=normalizePlatformAccounts(fd.getAll('account_id').map(id=>Object.fromEntries(['platform','isNewUser','firstBinding','firstPayment','everSubscribed','membershipStatus','membershipName','expiresAt'].map(key=>[key,fd.get(`account_${id}_${key}`)]).concat([['id',id]])))).filter(r=>r.platform);
  return p;
}
