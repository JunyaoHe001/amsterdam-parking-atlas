import {readFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import path from 'node:path';
import {existsSync} from 'node:fs';
const root=path.resolve(import.meta.dirname,'..');
const dist=existsSync(path.join(root,'index.html'))?root:path.join(root,'dist');
const manifest=JSON.parse(await readFile(path.join(dist,'data/manifest.json'),'utf8'));
assert.equal(manifest.mode,'research-demonstration');
assert.equal(manifest.default_view.geography,'neighbourhoods');
assert.equal(manifest.default_view.basemap,'aerial');
assert.equal(manifest.default_view.parking,false);
assert.equal(manifest.parking_is_synthetic,false);
const report=JSON.parse(await readFile(path.join(dist,manifest.processing_report),'utf8'));
let regimeRows=0;
async function checked(entry){
 const bytes=entry.parts?Buffer.concat(await Promise.all(entry.parts.map(async part=>{
  const buffer=await readFile(path.resolve(dist,part.path));
  assert.equal(buffer.length,part.bytes);assert.equal(createHash('sha256').update(buffer).digest('hex'),part.sha256);
  return buffer;
 }))):await readFile(path.resolve(dist,entry.path));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),entry.sha256,entry.path);
 assert.equal(bytes.length,entry.bytes,entry.path);
 return JSON.parse(entry.encoding==='gzip-json'||entry.path?.endsWith('.gz')?gunzipSync(bytes).toString():bytes.toString());
}
for(const [name,layer]of Object.entries(manifest.layers)){
 if(name.startsWith('parking_')){
  const index=await checked(layer.index),ids=new Set();assert.equal(index.rows.length,layer.features,name);let count=0;
  for(const chunk of Object.values(layer.chunks)){
   const data=await checked(chunk);assert.equal(data.features.length,chunk.features);
   for(const f of data.features){
    assert.ok(!ids.has(f.id),'Repeated source row');ids.add(f.id);count++;
    const p=f.properties;assert.equal(p.record_id,p.source_attributes.record_hash);
    assert.ok(['Polygon','MultiPolygon'].includes(f.geometry.type));assert.ok(!p.object_id.startsWith('DEMO-'));
    for(const key of ['creation_date','termination_date','tijdstip_registratie','eind_registratie','lv_publicatiedatum'])
     if(p.source==='bgt')assert.equal(p[key],p.source_attributes[key],`Exact source date: ${key}`);
    regimeRows+=(p.regimes||[]).length;assert.ok(!JSON.stringify(p).includes('r__kenteken'),'Licence plates must stay excluded');
   }
  }
  assert.equal(count,layer.features);console.log(name,count.toLocaleString(),'source rows; checksums and exact dates verified');
 }else{
  const data=await checked(layer);assert.equal(data.features.length,layer.features);
  assert.equal(new Set(data.features.map(f=>f.id)).size,layer.features);console.log(name,layer.features.toLocaleString(),'boundaries');
 }
}
assert.equal(regimeRows,report.regime_rows,'All transferred use rules are joined');
for(const f of ['index.html','app.js','styles.css','lib/record-store.js','lib/canvas-map.js','vendor/leaflet.js','vendor/leaflet.css','vendor/maplibre-gl.js','vendor/maplibre-gl.css','vendor/inter-latin.woff2'])assert.ok((await stat(path.join(dist,f))).size>0,f);
const html=await readFile(path.join(dist,'index.html'),'utf8');
const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]);assert.equal(ids.length,new Set(ids).size,'Duplicate DOM ids');
const app=await readFile(path.join(dist,'app.js'),'utf8');
for(const match of app.matchAll(/\$\('([^']+)'\)/g))assert.ok(ids.includes(match[1])||match[1]==='explore-selected-area',`Missing DOM target ${match[1]}`);
assert.ok(html.indexOf('basemap-section')<html.indexOf('id="geography"'),'Basemap selector first');
assert.ok(html.includes('A closer look at<br>urban parking space.'));
assert.ok(!/synthetic parking|invented parking|Framework demo|Time basis/i.test(html+app));
console.log('Research-data, UI defaults and source-field checks passed.');
