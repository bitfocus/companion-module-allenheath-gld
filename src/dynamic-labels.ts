import http from 'node:http'
import { SERVICE_SLOTS, serviceSlotLabel, type ServiceSlotId } from './service-layout.js'
import type { ModuleConfig } from './config.js'

export function normalizeVariableTemplate(value:unknown):string {
  return typeof value==='string'?value.trim().slice(0,512):''
}
export function normalizeCompanionPort(value:unknown):number {
  const n=Number(value);return Number.isInteger(n)&&n>=1&&n<=65535?n:8000
}
function references(template:string):string[] {
  return [...template.matchAll(/\$\(([^():\r\n]+):([^()\r\n]+)\)/g)].map(m=>`${m[1]}:${m[2]}`)
}
export function readCompanionVariable(port:number,ref:string,signal:AbortSignal):Promise<string|undefined> {
  return new Promise(resolve=>{
    const colon=ref.indexOf(':'),label=ref.slice(0,colon),name=ref.slice(colon+1)
    if(colon<1||!name||signal.aborted||label==='this'||label==='local'||[label,name].some(x=>x==='.'||x==='..'||x.includes('/')||x.includes('\\'))){resolve(undefined);return}
    const path=label==='custom'?`/api/custom-variable/${encodeURIComponent(name)}/value`:`/api/variable/${encodeURIComponent(label)}/${encodeURIComponent(name)}/value`
    const req=http.get({hostname:'127.0.0.1',port,path,signal:AbortSignal.any([signal,AbortSignal.timeout(1500)]),agent:false,headers:{Accept:'text/plain, application/json'}},res=>{
      if(res.statusCode!==200){res.resume();resolve(undefined);return}
      let body='';res.setEncoding('utf8');res.on('data',chunk=>{body+=chunk;if(body.length>4096){res.destroy();resolve(undefined)}})
      res.on('error',()=>resolve(undefined));res.on('aborted',()=>resolve(undefined));res.on('end',()=>{
        if(String(res.headers['content-type']??'').includes('application/json')){
          try{const v=JSON.parse(body);body=typeof v==='string'||typeof v==='number'?String(v):''}catch{body=''}
        }
        const clean=body.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ').replace(/\s+/g,' ').trim();resolve(clean&&!/^(?:undefined|null|\$\(.*\)|\[object Object\])$/i.test(clean)?clean:undefined)
      })
    });req.on('error',()=>resolve(undefined));req.setTimeout(1200,()=>req.destroy())
  })
}
export async function resolveDynamicLabels(config:ModuleConfig,signal:AbortSignal,read=readCompanionVariable):Promise<Partial<Record<ServiceSlotId,string>>> {
  const templates=SERVICE_SLOTS.map(s=>({id:s.id,template:normalizeVariableTemplate(config[`service_dynamic_${s.id}`])}));
  const refs=[...new Set(templates.flatMap(t=>references(t.template).slice(0,4)))];
  const values=new Map<string,string|undefined>();
  await Promise.all(refs.map(async ref=>{try{values.set(ref,await read(normalizeCompanionPort(config.companionVariablePort),ref,signal))}catch{values.set(ref,undefined)}}));
  const result:Partial<Record<ServiceSlotId,string>>={};
  for(const {id,template} of templates){
    const used=references(template);let label=serviceSlotLabel(config,id);
    if(used.length>0&&used.length<=4&&used.every(ref=>values.get(ref))){
      const expanded=template.replace(/\$\(([^():\r\n]+):([^()\r\n]+)\)/g,(_m,c,n)=>values.get(`${c}:${n}`)??'');
      if(!expanded.includes('$('))label=serviceSlotLabel({[`service_label_${id}`]:expanded},id)
    }
    result[id]=label
  }
  return result
}
