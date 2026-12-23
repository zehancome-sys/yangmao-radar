import {SubscriptionService as ArticleSubscriptions,validateSubscriptionConfig} from './article-subscriptions.mjs';

import {extractionQueue} from './today.mjs';

// Both UI generations share one source list, one daily schedule and one collector.
// Article extraction settings remain beside their existing cached results.
export class IntegratedSubscriptions extends ArticleSubscriptions{
  constructor({sourceService,portraitState=async()=>({}),...options}){
    super(options);this.sourceService=sourceService;this.managedInitialization=null;
    sourceService.afterRun=async(ids)=>{
      const settings=await this.status();
      if(!settings.autoExtract)return this.extractBatch(settings);
      try{
        const records=[...new Set(ids)].map(id=>this.library.data.articles[id]).filter(Boolean);
        const queue=extractionQueue({records,sources:settings.sources,portrait:await portraitState(),now:this.now()});
        return this.extractBatch(settings,queue);
      }catch{
        return {attempted:0,extracted:0,extractionMessage:'候选筛选失败，已保留原文，本轮未自动提取'};
      }
    };
  }
  async init(){
    if(!this.managedInitialization)this.managedInitialization=(async()=>{
      await this.library.load();const legacy=this.library.data.subscriptions;
      await super.init();await this.sourceService.load();
      if(!this.sourceService.data.articleSettingsMigrated){
        if(legacy)await this.sourceService.applyArticleSettings(legacy,{seed:true});
        await this.sourceService.change(data=>{data.articleSettingsMigrated=true;});
      }
      const cached=Object.values(this.library.data.articles).filter(row=>!row.body&&row.feedContentComplete&&row.feedText);
      if(cached.length)await this.library.write(data=>{
        for(const row of cached)Object.assign(data.articles[row.id],{body:row.feedText,bodyOrigin:'feed',bodyFetchedAt:row.lastSeenAt});
      });
    })().catch(error=>{this.managedInitialization=null;throw error;});
    return this.managedInitialization;
  }
  async status(){
    const original=await super.status(),state=await this.sourceService.state();
    return {...original,sources:state.sources.map(row=>({...row,kind:row.kind==='rss'?'rss':'web'})),enabled:state.schedule.enabled,
      dailyTime:`${String(state.schedule.hour).padStart(2,'0')}:${String(state.schedule.minute).padStart(2,'0')}`,
      running:state.running,runs:state.runs.map(run=>({...run,extractionMessage:run.extractionMessage||'仅整理标题、来源、日期和正文；AI 提取未启用',reports:run.reports.map(row=>({...row,skipped:row.skipped||0,itemCount:row.itemCount||0,added:row.added||0,changed:row.changed||0}))}))};
  }
  async configure(input){
    const settings=validateSubscriptionConfig(input,await this.status());
    if(input.sources!==undefined)await this.sourceService.applyArticleSettings(settings);
    else if(input.enabled!==undefined||input.dailyTime!==undefined){
      const [hour,minute]=settings.dailyTime.split(':').map(Number);
      await this.sourceService.setSchedule({enabled:settings.enabled,hour,minute});
    }
    await this.library.write(data=>{Object.assign(data.subscriptions,{autoExtract:settings.autoExtract,maxExtract:settings.maxExtract});});
    return this.status();
  }
  async run(trigger='manual'){
    await this.init();await this.sourceService.startRun(null,trigger);await this.sourceService.idle();
    return (await this.status()).runs[0];
  }
  async tick(){await this.init();return this.sourceService.tick();}
}
