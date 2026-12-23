export function groupSites(results=[]) {
  const groups=new Map();
  for(const hit of results){try{const u=new URL(hit.url);const domain=u.hostname.replace(/^www\./,'');if(!groups.has(domain))groups.set(domain,{id:domain,name:hit.siteName||domain,domain,url:hit.url,homeUrl:u.origin+'/',evidence:[]});const site=groups.get(domain);site.evidence.push({title:hit.title,url:hit.url,snippet:hit.snippet||''});}catch{}}
  return [...groups.values()];
}
