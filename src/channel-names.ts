import { fullSnapshotReadAllowed } from './full-snapshot.js'
export const NAME_TARGETS=[{kind:'input',name:'Input Channel Name Colour Manager',count:48},{kind:'dca',name:'DCA Channel Name Colour Manager',count:16}] as const;
export function channelNamePlan(){return NAME_TARGETS.map(t=>({name:t.name,fields:Array.from({length:t.count},(_,i)=>({parameter:0x1000+i,width:9}))}));}
export function decodeChannelName(raw:Buffer|undefined):string {
 if(!raw||raw.length!==9)throw new Error('Invalid name response width');
 const end=raw.indexOf(0);if(end<0)throw new Error('Missing name terminator');
 // Bytes after the first NUL are unused and may contain arbitrary old name data.
 const text=new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(0,end));
 if(/[\u0000-\u001f\u007f-\u009f]/.test(text))throw new Error('Invalid name characters');
 return text;
}
export function channelNameValues(values?:ReadonlyMap<string,ReadonlyMap<number,Buffer>>):Record<string,string>{
 const result:Record<string,string>={};
 for(const t of NAME_TARGETS)for(let i=1;i<=t.count;i++){
  const key=`${t.kind}_${i}`,p=0x1000+i-1;
  if(!fullSnapshotReadAllowed(t.name,p,9))throw new Error('Name mapping not allowlisted');
  let name='';if(values){try{name=decodeChannelName(values.get(t.name)?.get(p))}catch(e){throw new Error(`${t.kind} ${i}: ${String(e)}`)}}
  result[`${key}_name`]=name;
  result[`${key}_label`]=name.trim()&&name.trim()!==String(i)?name:`${t.kind==='input'?'CH':'DCA'} ${i}`;
 }
 return result;
}
