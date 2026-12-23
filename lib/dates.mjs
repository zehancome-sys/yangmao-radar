// Count calendar days in Shanghai, including today, not elapsed local hours.
export const monthWindow=(now=new Date())=>calendarWindow(now,30);
export const todayWindow=(now=new Date())=>calendarWindow(now,15);
function calendarWindow(now,days){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(p=>[p.type,p.value]));
  const endDate=`${parts.year}-${parts.month}-${parts.day}`;
  const start=new Date(endDate+'T00:00:00Z');start.setUTCDate(start.getUTCDate()-(days-1));
  return {startDate:start.toISOString().slice(0,10),endDate,timeZone:'Asia/Shanghai',days};
}
export function publicationDay(value){
  if(typeof value!=='string')return null;
  if(/^(?:[A-Za-z]{3},\s*)?\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{2}:\d{2}(?::\d{2})?\s+(?:GMT|UTC|[+-]\d{4})$/.test(value.trim())){
    const parsed=new Date(value);return Number.isFinite(+parsed)?monthWindow(parsed).endDate:null;
  }
  const date=/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日)?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(value.trim());
  if(!date)return null;
  const day=`${date[1]}-${date[2].padStart(2,'0')}-${date[3].padStart(2,'0')}`,calendar=new Date(day+'T00:00:00Z');
  if(!Number.isFinite(+calendar)||calendar.toISOString().slice(0,10)!==day||Number(date[4]||0)>23||Number(date[5]||0)>59||Number(date[6]||0)>59)return null;
  // Unzoned publication dates are interpreted in the application's Shanghai timezone.
  if(!date[7])return day;
  const parsed=new Date(`${day}T${date[4].padStart(2,'0')}:${date[5]}:${date[6]||'00'}${date[7]}`);
  return Number.isFinite(+parsed)?monthWindow(parsed).endDate:null;
}
