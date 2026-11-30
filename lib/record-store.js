// Compact citywide date index; full polygons and original fields load by 5 km RD grid.
export async function readData(entry) {
  const path=typeof entry==='string'?entry:entry.path;
  const parts=typeof entry==='object'&&entry.parts?entry.parts:[{path}];
  const buffers=await Promise.all(parts.map(async part=>{
    const response=await fetch(new URL(part.path,document.baseURI));
    if(!response.ok)throw new Error(`Data request failed (${response.status}). Please retry.`);
    return response.arrayBuffer();
  }));
  const blob=new Blob(buffers);
  if(entry.encoding==='gzip-json'||path?.endsWith('.gz')) {
    if(!globalThis.DecompressionStream)throw new Error('This browser needs a current version with gzip decompression support.');
    return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).json();
  }
  return JSON.parse(await blob.text());
}

export class RecordStore {
  constructor(manifest){this.manifest=manifest;this.indexCache=new Map();this.chunkCache=new Map();}
  async index(source){
    if(!this.indexCache.has(source)){
      const pending=readData(this.manifest.layers['parking_'+source].index).then(data=>({
        type:'FeatureCollection',features:data.rows.map(row=>{
          const p={source,snapshot_date:data.snapshot_date};
          data.columns.forEach((key,i)=>{const value=row[i];p[key]=Array.isArray(value)&&value[0]==='s'?data.dictionary[value[1]]:value;});
          return {type:'Feature',id:p.record_id,geometry:{type:'Point',coordinates:[p.label_lng,p.label_lat]},properties:p};
        })
      })).catch(error=>{this.indexCache.delete(source);throw error;});
      this.indexCache.set(source,pending);
    }
    return this.indexCache.get(source);
  }
  async chunk(source,key){
    const cacheKey=source+'|'+key;
    if(!this.chunkCache.has(cacheKey)){
      const entry=this.manifest.layers['parking_'+source].chunks[key];
      const pending=readData(entry).then(data=>new Map(data.features.map(f=>[f.properties.record_id,f])))
        .catch(error=>{this.chunkCache.delete(cacheKey);throw error;});
      this.chunkCache.set(cacheKey,pending);
    }
    return this.chunkCache.get(cacheKey);
  }
  async hydrate(features){
    const groups=new Map();
    for(const f of features){const p=f.properties,key=p.source+'|'+p.chunk;if(!groups.has(key))groups.set(key,p);}
    const loaded=new Map(await Promise.all([...groups].map(async([key,p])=>[key,await this.chunk(p.source,p.chunk)])));
    return features.map(f=>{
      const p=f.properties,full=loaded.get(p.source+'|'+p.chunk)?.get(p.record_id);
      if(!full)throw new Error('A source record is missing from its spatial file.');
      return {...full,properties:{...full.properties,...p}};
    });
  }
}

export function viewportRecords(records,bounds,padding=.15){
  const [[x0,y0],[x1,y1]]=bounds,dx=(x1-x0)*padding,dy=(y1-y0)*padding;
  return records.filter(f=>{const p=f.properties;return p.label_lng>=x0-dx&&p.label_lng<=x1+dx&&p.label_lat>=y0-dy&&p.label_lat<=y1+dy;});
}

export function aggregatePoints(records,zoom){
  if(records.length<6000)return records;
  const cell=360/2**zoom/48, groups=new Map();
  for(const f of records){
    const p=f.properties,key=Math.floor(p.label_lng/cell)+':'+Math.floor(p.label_lat/(cell*.61));
    let g=groups.get(key);
    if(!g){g={type:'Feature',geometry:{type:'Point',coordinates:[0,0]},properties:{...p,object_id:'cluster-'+key,cluster:true,cluster_count:0}};groups.set(key,g);}
    g.properties.cluster_count++;g.geometry.coordinates[0]+=p.label_lng;g.geometry.coordinates[1]+=p.label_lat;
  }
  return [...groups.values()].map(g=>{g.geometry.coordinates=g.geometry.coordinates.map(v=>v/g.properties.cluster_count);return g;});
}
