import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
const modelURL=new URL(existsSync(new URL('../dist/lib/data-model.js',import.meta.url))?'../dist/lib/data-model.js':'../lib/data-model.js',import.meta.url);
const {dateAtAmsterdamMidnight,selectParkingRecords,prettyDate,parseTime}=await import(modelURL);

function record(id,begin,end,extra={}){
  return {type:'Feature',id,geometry:{type:'Polygon',coordinates:[[[4.9,52.3],[4.91,52.3],[4.91,52.31],[4.9,52.3]]]},properties:{
    record_id:id,object_id:'O1',source:'bgt',is_parking_version:true,parking_type:'General',
    creation_date:'2015-12-31T23:00:00Z',termination_date:null,
    tijdstip_registratie:begin,eind_registratie:end,lv_publicatiedatum:begin,...extra}};
}
const choose=(data,date='2024-08-15',extra={})=>selectParkingRecords(data,{date,source:'bgt',basis:'version',includeEnded:true,type:'all',...extra});

test('Amsterdam date selection handles winter and summer offsets',()=>{
  assert.equal(new Date(dateAtAmsterdamMidnight('2025-01-18')).toISOString(),'2025-01-17T23:00:00.000Z');
  assert.equal(new Date(dateAtAmsterdamMidnight('2025-08-15')).toISOString(),'2025-08-14T22:00:00.000Z');
  assert.equal(prettyDate('2025-08-14T22:00:00Z'),'15 Aug 2025');
});
test('missing timezone information is not invented',()=>{
  assert.equal(parseTime('2020-01-01T10:00:00').valid,false);
});
test('invalid calendar dates and reversed registration intervals remain uncertain',()=>{
  assert.ok(Number.isNaN(dateAtAmsterdamMidnight('2025-02-30')));
  const a=record('v1','2020-01-01T08:00:00Z','2019-01-01T08:00:00Z');
  assert.equal(choose([a])[0].properties.display_status,'uncertain');
});
test('registration intervals are start-inclusive and end-exclusive',()=>{
  const a=record('v1','2016-01-01T08:00:00Z','2024-08-14T22:00:00Z');
  assert.equal(choose([a],'2024-08-14')[0].properties.display_status,'open');
  assert.equal(choose([a],'2024-08-15')[0].properties.display_status,'ended');
  assert.equal(choose([a],'2024-08-15',{includeEnded:false}).length,0);
});
test('future versions are excluded even with a shared object creation date',()=>{
  const v1=record('v1','2016-01-01T08:00:00Z','2022-04-01T10:00:00Z');
  const v2=record('v2','2022-04-01T10:00:00Z',null);
  assert.equal(choose([v1,v2],'2020-01-01')[0].properties.record_id,'v1');
  assert.equal(choose([v1,v2],'2020-01-01',{basis:'object'})[0].properties.record_id,'v1');
  assert.equal(choose([v1,v2],'2024-01-01')[0].properties.record_id,'v2');
});
test('overlapping source versions are flagged rather than counted as two spaces',()=>{
  const a=record('v1','2016-01-01T08:00:00Z',null);
  const b=record('v1-copy','2016-01-01T08:00:00Z',null,{lv_publicatiedatum:'2018-01-01T12:00:00Z'});
  const result=choose([a,b]);
  assert.equal(result.length,1);assert.equal(result[0].properties.candidate_count,2);
  assert.equal(result[0].properties.display_status,'uncertain');
});
test('an invalid nonempty registration endpoint is not interpreted as indefinitely valid',()=>{
  const a=record('v1','2016-01-01T08:00:00Z','bad date');
  assert.equal(choose([a])[0].properties.display_status,'uncertain');
});
test('a subsequent nonparking version ends the parking representation',()=>{
  const a=record('v1','2016-01-01T08:00:00Z','2022-04-01T10:00:00Z');
  const b=record('v2','2022-04-01T10:00:00Z',null,{is_parking_version:false});
  assert.equal(choose([a,b])[0].properties.display_status,'ended');
  assert.equal(choose([a,b],'2024-01-01',{includeEnded:false}).length,0);
});
test('municipal snapshot date is not converted into a BGT history',()=>{
  const a=record('m1',null,null,{source:'municipal',snapshot_date:'2026-11-27'});
  assert.equal(choose([a],'2016-01-01',{source:'bgt'}).length,0);
  const x=choose([a],'2016-01-01',{source:'municipal'})[0].properties;
  assert.equal(x.date_basis,'snapshot');assert.equal(x.display_status,'snapshot');
  assert.equal(x.tijdstip_registratie,null);
});
test('equivalent feature variants retain provenance without a false conflict',()=>{
 const a=record('v1','2016-01-01T08:00:00Z',null,{equivalence_key:'same-footprint'});
 const b=record('v2','2016-01-01T08:00:00Z',null,{equivalence_key:'same-footprint'});
 const p=choose([a,b])[0].properties;
 assert.equal(p.candidate_count,1);assert.equal(p.available_version_count,2);assert.equal(p.display_status,'open');
});
test('object-life view uses latest known geometry without false historical overlap',()=>{
 const a=record('v1','2016-01-01T08:00:00Z','2022-01-01T08:00:00Z');
 const b=record('v2','2022-01-01T08:00:00Z',null);
 const p=choose([a,b],'2024-01-01',{basis:'object'})[0].properties;
 assert.equal(p.record_id,'v2');assert.equal(p.display_status,'open');
});
