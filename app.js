import { STATUS, selectParkingRecords, featureBounds, featureCenter, prettyDate, escapeHTML as esc } from './lib/data-model.js';
import { CanvasMap } from './lib/canvas-map.js';
import { RecordStore, readData, viewportRecords, aggregatePoints } from './lib/record-store.js';

const $ = id => document.getElementById(id);
const EMPTY = { type:'FeatureCollection', features:[] };
// Exact extent of postcode 1072 in the bundled CBS 2024 PC4 boundaries.
const INSPECTION_BOUNDS = [[4.886077,52.348011],[4.899468,52.359991]];
const GEO = {
  city: { label:'Municipality', singular:'Municipality', note:'Current municipality, including Weesp.' },
  districts: { label:'City districts', singular:'City district', note:'Current city districts, including Weesp.' },
  wards: { label:'Wards', singular:'Ward · wijk', note:'Municipal wijken. Current boundary vintage.' },
  neighbourhoods: { label:'Neighbourhoods', singular:'Neighbourhood · buurt', note:'Municipal buurten. Current boundary vintage.' },
  postcode4: { label:'Postal areas · PC4', singular:'PC4 statistical postal area', note:'CBS 2024 statistical postal areas; clipped to the current city.' },
  postcode6: { label:'Postal areas · PC6', singular:'PC6 statistical postal area', note:'CBS 2024 statistical postal areas. Zoom in for fine detail.' },
  none: { label:'No boundaries', singular:'Area', note:'Only the basemap is displayed unless parking units are enabled.' },
};
const BASEMAPS = {
  satellite: {
    tiles:['https://wmts.terrascope.be/?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=esa-worldcover-s2rgbnir-10m-2021-v2_tcc&STYLE=default&TILEMATRIXSET=EPSG:3857&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image%2Fpng&TIME=2021-01-01'],
    minzoom:8,maxzoom:14,note:'Sentinel-2 · 2021 composite · 10 m', vintage:'Imagery 2021 · geography 2026',
    attribution:'© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium · <a href="https://esa-worldcover.org/en/data-access" target="_blank" rel="noopener">CC BY 4.0</a>',
  },
  aerial: {
    tiles:['https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/{z}/{x}/{y}.jpeg'],
    minzoom:0,maxzoom:19,note:'PDOK · latest high-resolution aerial image', vintage:'Latest aerial imagery · geography 2026',
    attribution:'© Beeldmateriaal Nederland / PDOK · <a href="https://www.pdok.nl/introductie/-/article/pdok-luchtfoto-rgb-open-" target="_blank" rel="noopener">CC BY 4.0</a>',
  },
  light: {
    tiles:['https://service.pdok.nl/brt/achtergrondkaart/wmts/v2_0/standaard/EPSG:3857/{z}/{x}/{y}.png'],
    minzoom:0,maxzoom:19,note:'PDOK / Kadaster · BRT topographic map', vintage:'Topographic map · geography 2026',
    attribution:'© <a href="https://www.pdok.nl/introductie/-/article/brt-achtergrondkaart" target="_blank" rel="noopener">Kadaster / PDOK</a> · BRT',
  },
};

const state = { geography:'neighbourhoods',parking:true,source:'bgt',type:'all',date:'2026-11-30',
  basis:'version',includeEnded:true,basemap:'aerial',labels:true,opacity:8,focus:null };
let store, map, manifest, ready = false, boundarySequence = 0, parkingSequence = 0, selected = null;
let visibleRecords=[], drawSequence=0, introDismissed=false;
let viewRecords = [], playback = null, toastTimer, searchTimer, satelliteErrors = 0, satelliteLoaded = false, satelliteRecovery;
const geoCache = new Map(), dataCache = new Map();
let currentGeography = EMPTY;
const colors = ['match',['get','display_status'],'ended',STATUS.ended.color,'uncertain',STATUS.uncertain.color,STATUS.open.color];
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function notify(message, duration=4500) {
  clearTimeout(toastTimer); $('toast').textContent=message; $('toast').hidden=false;
  toastTimer=setTimeout(()=>$('toast').hidden=true,duration);
}
function guarded(action) {
  return (...args)=>Promise.resolve().then(()=>action(...args)).catch(error=>{
    console.error(error);notify(error.message || 'The requested layer could not be loaded. Please retry.',7000);
  });
}
async function loadJSON(path) {
  const r=await fetch(new URL(path,document.baseURI));
  if(!r.ok) throw new Error(`The data layer could not be loaded (${r.status}).`);
  return r.json();
}
async function geographyData(level) {
  if(level==='none')return EMPTY;
  if(!geoCache.has(level)){
    const pending=readData(manifest.layers[level]).catch(e=>{geoCache.delete(level);throw e;});
    geoCache.set(level,pending);
  }
  return geoCache.get(level);
}
async function parkingData(source=state.source) { return store.index(source); }
function setSourceData(id,features) { map.getSource(id)?.setData({type:'FeatureCollection',features}); }
function cameraPadding(extra={}) {
  return {top:94,right:window.innerWidth>860?85:60,bottom:state.parking?200:55,left:30,...extra};
}
function flyBounds(bounds,maxZoom=16,extra={}) {
  map.fitBounds(bounds,{padding:cameraPadding(extra),maxZoom,duration:reduceMotion?0:1050,essential:false});
}
function fitCity() { flyBounds(manifest.bounds,12); }
function synchronizeURL() {
  if(!map || !ready)return;
  const q=new URLSearchParams();
  if(state.geography!=='neighbourhoods')q.set('geo',state.geography);
  if(state.parking!==manifest.default_view.parking)q.set('parking',state.parking?'1':'0');
  if(state.source!=='bgt')q.set('source',state.source);
  if(state.type!=='all')q.set('type',state.type);
  if(state.date!==manifest.default_view.date)q.set('date',state.date);
  if(state.basis!=='version')q.set('basis',state.basis);
  if(!state.includeEnded)q.set('ended','0');
  if(state.basemap!=='aerial')q.set('base',state.basemap);
  if(!state.labels)q.set('labels','0');
  if(state.focus)q.set('area',state.focus.id);
  const center=map.getCenter();q.set('lng',center.lng.toFixed(5));q.set('lat',center.lat.toFixed(5));q.set('z',map.getZoom().toFixed(2));
  history.replaceState(null,'',location.pathname+'?'+q.toString());
}
function updateLegend() {
  if(state.parking){
    const labels={open:'Recorded',ended:'Ended',uncertain:'Uncertain',snapshot:'Snapshot'};
    $('legend-items').innerHTML=(state.source==='municipal'?['snapshot']:['open','ended','uncertain']).map(k=>
      `<span class="legend-row" title="${esc(STATUS[k].label)}" aria-label="${esc(STATUS[k].label)}"><i class="legend-dot ${k==='snapshot'?'open':k}" aria-hidden="true"></i>${labels[k]}</span>`).join('');
    $('legend-hint').textContent='City-scale points are grouped. Zoom in for individual footprints.';
  }else{
    $('legend-items').innerHTML=state.geography==='none'?'Open basemap':`<span class="boundary-swatch"></span>${esc(GEO[state.geography].singular)} boundary`;
    $('legend-hint').textContent=state.geography==='none'?'Select a boundary level to explore.':'Select an area for details';
  }
}
function updateLabels(){
  map.setLayoutProperty('geography-labels','visibility',state.labels&&state.geography!=='none'?'visible':'none');
}
function setBasemap(name){
  if(!BASEMAPS[name])return;
  state.basemap=name;
  for(const key of Object.keys(BASEMAPS))map.setLayoutProperty('base-'+key,'visibility',name===key?'visible':'none');
  document.querySelectorAll('[data-basemap]').forEach(b=>{const active=b.dataset.basemap===name;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});
  $('basemap-note').textContent=BASEMAPS[name].note;
  $('vintage-note').textContent=BASEMAPS[name].vintage;
  $('map-shell').classList.toggle('light-basemap',name==='light');
  const light=name==='light';
  map.setPaintProperty('geography-lines','line-color',light?'#49715b':'#e2efde');
  map.setPaintProperty('geography-labels','text-color',light?'#36553d':'#f8fff2');
  map.setPaintProperty('geography-labels','text-halo-color',light?'#ffffff':'#24392d');
  synchronizeURL();
}
async function setGeography(level,{keepFocus=false}={}){
  const ticket=++boundarySequence;
  state.geography=level;$('geography').value=level;
  $('geography-count').textContent=level==='none'?'None':'Loading…';
  if(!keepFocus){state.focus=null;updateAreaFocus();closeInspector();}
  const data=await geographyData(level);
  if(ticket!==boundarySequence)return;
  currentGeography=data;
  setSourceData('geography',data.features);
  setSourceData('geography-label-points',data.features.map(f=>({type:'Feature',id:f.id,
    geometry:{type:'Point',coordinates:[f.properties.label_lng,f.properties.label_lat]},
    properties:{id:f.properties.id,name:f.properties.name}})));
  const count=data.features.length;
  $('geography-count').textContent=count.toLocaleString()+' areas';
  $('geography-note').textContent=GEO[level].note;
  const minLabelZoom=({city:8,districts:10,wards:12,neighbourhoods:13.5,postcode4:12.5,postcode6:15,none:0})[level];
  map.setLayerZoomRange('geography-labels',minLabelZoom,24);
  map.setPaintProperty('geography-lines','line-width',level==='postcode6'?.65:level==='districts'?1.25:.9);
  updateLabels();updateLegend();synchronizeURL();
  if(state.parking&&ready)await renderParking();
}
function updateAreaFocus(){
  $('area-focus').hidden=!state.focus;
  if(state.focus)$('area-focus-label').textContent='Within '+state.focus.name;
}
function stopPlayback(){
  if(playback){clearInterval(playback);playback=null;}
  $('play-timeline').setAttribute('aria-label','Play registration timeline');
  $('play-timeline').innerHTML='<svg viewBox="0 0 20 20" fill="currentColor"><path d="m6 3 11 7-11 7z"/></svg>';
}
function updateTimeUI(){
  const snapshot=state.source==='municipal';
  const date=snapshot?manifest.municipal_snapshot_date:state.date;
  $('asof-date').value=date;$('asof-date').disabled=snapshot;
  $('time-slider').value=String(Math.floor((Date.parse(state.date)-Date.parse(manifest.time_range[0]))/86400000));
  $('time-slider').disabled=snapshot;$('play-timeline').disabled=snapshot;
  $('date-label').textContent=prettyDate(date);
  $('time-heading').textContent=snapshot?'SNAPSHOT DATE':state.basis==='version'?'MAP RECORDS AT DATE':'OBJECT RECORDS AT DATE';
  $('time-panel').classList.toggle('snapshot',snapshot);
  $('time-note').textContent=snapshot?'A captured current dataset; no historical life span is inferred.':
    (state.basis==='version'?'Versions registered on this date.':'Recorded object life span; geometry known by this date.')+' Dates are not verified physical changes.';
  $('bgt-options').hidden=snapshot;
}
function viewportBounds(){return map.getBounds().toArray();}
async function drawParking(){
  const ticket=++drawSequence;
  if(!state.parking){visibleRecords=[];setSourceData('parking',[]);setSourceData('parking-points',[]);return;}
  const candidates=viewportRecords(viewRecords,viewportBounds());
  visibleRecords=candidates;
  if(map.getZoom()>=15){
    const full=await store.hydrate(candidates);
    if(ticket!==drawSequence||!state.parking)return;
    setSourceData('parking',full);setSourceData('parking-points',full.map(f=>({...f,geometry:{type:'Point',coordinates:featureCenter(f)}})));
  }else{
    setSourceData('parking',[]);setSourceData('parking-points',aggregatePoints(candidates,map.getZoom()));
  }
}
function updateArrangementOptions(data){
  const types=[...new Set(data.features.map(f=>f.properties.parking_type))].sort();
  const options=['all',...types];
  if(!options.includes(state.type))state.type='all';
  $('parking-type').innerHTML='<option value="all">All arrangements</option>'+types.map(t=>`<option value="${esc(t)}">${esc(t)}</option>`).join('');
  $('parking-type').value=state.type;
}
async function renderParking(){
  const ticket=++parkingSequence;++drawSequence;
  if(!state.parking){
    viewRecords=[];visibleRecords=[];setSourceData('parking',[]);setSourceData('parking-points',[]);updateLegend();return;
  }
  $('parking-count').textContent='…';
  const data=await parkingData();
  if(ticket!==parkingSequence||!state.parking)return;
  updateArrangementOptions(data);
  viewRecords=selectParkingRecords(data.features,state);
  if(state.focus&&state.focus.level!=='city')viewRecords=viewRecords.filter(f=>f.properties.geographies?.[state.focus.level]===state.focus.id);
  const counts={open:0,ended:0,uncertain:0,snapshot:0};
  viewRecords.forEach(f=>counts[f.properties.display_status]++);
  $('parking-count').textContent=viewRecords.length.toLocaleString();
  $('parking-count-label').textContent=state.focus?'source objects · '+state.focus.name:'source objects across Amsterdam';
  $('open-count').textContent=(counts.open+counts.snapshot).toLocaleString();
  $('ended-count').textContent=counts.ended.toLocaleString();
  $('uncertain-count').textContent=counts.uncertain.toLocaleString();
  updateTimeUI();updateLegend();
  await drawParking();
  if(selected?.kind==='parking'){
    const next=viewRecords.find(f=>f.properties.object_id===selected.feature.properties.object_id);
    if(next)await showParkingDetails(next,{move:false});else closeInspector();
  }
  synchronizeURL();
}
function updateParkingOverlays(){
  const introVisible=!introDismissed;
  $('map-intro').hidden=!introVisible;
  $('parking-summary').hidden=!state.parking||introVisible;
  $('time-panel').hidden=!state.parking||introVisible;
  $('map-shell').classList.toggle('intro-visible',introVisible);
}
function dismissIntro(){introDismissed=true;updateParkingOverlays();}
async function setParking(enabled,{zoom=false,preserveIntro=false}={}){
  state.parking=enabled;$('parking-toggle').checked=enabled;
  if(!preserveIntro)introDismissed=enabled;
  $('parking-options').hidden=!enabled;updateParkingOverlays();
  $('map-shell').classList.toggle('parking-visible',enabled);
  if(!enabled){stopPlayback();closeInspector();}
  await renderParking();
  if(enabled&&zoom)zoomSamples();
  synchronizeURL();
}
function zoomSamples(){
  dismissIntro();
  if(state.focus){
    const f=currentGeography.features.find(f=>f.properties.id===state.focus.id);
    if(f)flyBounds(featureBounds(f),18,{top:115,bottom:210,left:35,right:90});
  }else flyBounds(INSPECTION_BOUNDS,17.3,{top:60,bottom:190,left:30,right:90});
  if(window.innerWidth<=860)closeMobileSidebar();
}
function closeMobileSidebar(){document.body.classList.remove('sidebar-open');$('mobile-layers').setAttribute('aria-expanded','false');}
function closeInspector(){
  selected=null;$('inspector').hidden=true;$('map-shell').classList.remove('has-selection');
  if(map?.getSource('selection')){setSourceData('selection',[]);setSourceData('selection-point',[]);}
}
function openInspector(kind,feature){
  dismissIntro();
  selected={kind,feature};$('inspector').hidden=false;$('map-shell').classList.add('has-selection');
  setSourceData('selection',[feature]);
  setSourceData('selection-point',kind==='parking'?[{...feature,geometry:{type:'Point',coordinates:featureCenter(feature)}}]:[]);
  closeMobileSidebar();
}
function detailRows(rows){return '<dl>'+rows.map(([label,value])=>`<div class="detail-row"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')+'</dl>';}
function showBoundaryDetails(feature,level=state.geography){
  const p=feature.properties;
  openInspector('boundary',feature);
  const applicable=state.parking?viewRecords.filter(f=>level==='city'||f.properties.geographies?.[level]===p.id).length:null;
  $('inspector-content').innerHTML=`<span class="eyebrow">${esc(GEO[level].singular)}</span><h2>${esc(p.name)}</h2><p class="feature-code">${esc(p.id)} · public geography</p><dl class="detail-grid"><div><dt>Boundary vintage</dt><dd>${esc(p.vintage)}</dd></div><div><dt>Area in city</dt><dd>${Number(p.area_km2).toLocaleString('en-GB',{maximumFractionDigits:2})} km²</dd></div></dl>${detailRows([['Source',p.source],['Geography',GEO[level].singular],...(applicable!==null?[['Source objects at selected date',applicable]]:[])])}<p class="detail-note">${level.startsWith('postcode')?'A statistical postal area, not a municipal administrative tier.':'Current municipal boundary; historical parking records are labelled using this fixed boundary vintage.'}</p><button id="explore-selected-area" class="secondary-button" type="button">Inspect parking records here</button><details><summary>Boundary source fields</summary><pre>${esc(JSON.stringify(p.source_attributes||p,null,2))}</pre></details>`;
  $('explore-selected-area').onclick=guarded(async()=>{
    state.focus={level,id:p.id,name:p.name};updateAreaFocus();
    await setParking(true);flyBounds(featureBounds(feature),16,{top:100,bottom:215});
    closeInspector();
  });
}
async function showParkingDetails(feature,{move=false}={}){
  const original=feature.properties;
  openInspector('parking',feature);
  $('inspector-content').innerHTML='<p>Loading source fields and exact dates…</p>';
  if(move){const center=featureCenter(feature);map.flyTo({center,zoom:18.3,duration:reduceMotion?0:1000});}
  const data=await parkingData(original.source);
  const indexes=data.features.filter(f=>f.properties.object_id===original.object_id);
  const versions=await store.hydrate(indexes);
  if(selected?.kind!=='parking'||selected.feature.properties.object_id!==original.object_id)return;
  const full=versions.find(f=>f.properties.record_id===original.record_id);
  const merged={...full,properties:{...full.properties,...original}};
  const p=merged.properties;openInspector('parking',merged);
  const postal=p.geographies?.postcode6||p.geographies?.postcode4||'Not assigned';
  const capacity=p.capacity!=null?`${Number(p.capacity)} ${Number(p.capacity)===1?'space':'spaces'}`:'Not recorded for BGT areas';
  const sourceName=p.source==='bgt'?'PDOK / Kadaster · BGT wegdeel history':'Gemeente Amsterdam · parkeervakken snapshot';
  const timeRows=p.source==='bgt'?[
    ['Object starts',prettyDate(p.creation_date,true)],['Object ends',prettyDate(p.termination_date,true)],
    ['Map version registered',prettyDate(p.tijdstip_registratie,true)],['Map version ends',prettyDate(p.eind_registratie,true)],
    ['National publication',prettyDate(p.lv_publicatiedatum,true)],
  ]:[['Snapshot date',prettyDate(p.snapshot_date)],['Object life span','Not available in this snapshot']];
  $('inspector-content').innerHTML=`<span class="eyebrow">${p.source==='bgt'?'BGT PARKING AREA':'MUNICIPAL PARKING RECORD'}</span><h2>${esc(p.street||'Registered parking area')}</h2><p class="feature-code">${esc(p.object_id)}</p><span class="status-chip ${esc(p.display_status)}"><i class="legend-dot ${p.display_status==='snapshot'?'open':esc(p.display_status)}"></i>${esc(STATUS[p.display_status].label)}</span><dl class="detail-grid"><div><dt>Recorded capacity</dt><dd>${esc(capacity)}</dd></div><div><dt>Postal area</dt><dd>${esc(postal)}</dd></div></dl>${detailRows([['Source',sourceName],['Arrangement',p.parking_type],['Source polygon area',p.source_area_m2+' m²'],['Display geometry',p.geometry_repaired?'Repaired and simplified':'Simplified'],...timeRows])}<p class="detail-note">${p.candidate_count>1?`${p.candidate_count} competing versions apply at this date. The latest registration/publication is drawn; all source variants remain below.<br><br>`:''}Dates describe official records. A record ending can reflect a correction, split, renumbering or physical change. It is not a verified removal date.</p><details><summary>All source ${p.source==='municipal'?'records':'versions'} (${versions.length}) and exact timestamps</summary><ul class="version-list">${versions.map(f=>`<li><strong>${esc(f.properties.source_attributes.source_feature_id)}</strong><br>${f.properties.is_parking_version===false?'Non-parking context version<br>':''}${p.source==='municipal'?'Snapshot: '+esc(prettyDate(f.properties.snapshot_date)):esc(f.properties.tijdstip_registratie)+' — '+esc(f.properties.eind_registratie||'No recorded end')}</li>`).join('')}</ul></details><details><summary>All retained source fields and use rules</summary><pre>${esc(JSON.stringify(versions.map(f=>({source_attributes:f.properties.source_attributes,regimes:f.properties.regimes||[],display_geometry_repaired:f.properties.geometry_repaired})),null,2))}</pre></details>`;
}
async function search(query){
  const q=query.trim().toLocaleLowerCase().replace(/\s+/g,'');
  if(!q){$('search-results').hidden=true;return;}
  const matches=[];
  let levels=['districts',state.geography].filter((v,i,a)=>v!=='none'&&a.indexOf(v)===i);
  if(/^\d{4}[a-z]{0,2}$/i.test(q))levels=[q.length>4?'postcode6':'postcode4'];
  for(const level of levels){
    const data=await geographyData(level);
    for(const f of data.features){
      const p=f.properties;
      if((p.name+' '+p.id).toLocaleLowerCase().replace(/\s+/g,'').includes(q))matches.push({kind:'boundary',level,feature:f,label:p.name,meta:GEO[level].singular});
    }
  }
  if(q.startsWith('g0363')||q.length>=8||state.parking){
    const data=await parkingData();const ids=new Set();
    for(const f of data.features){const p=f.properties;if(!ids.has(p.object_id)&&(p.object_id+' '+p.street).toLocaleLowerCase().replace(/\s+/g,'').includes(q)){
      ids.add(p.object_id);matches.push({kind:'parking',feature:f,label:p.object_id,meta:p.street});
    }}
  }
  if($('search').value.trim().toLocaleLowerCase().replace(/\s+/g,'')!==q)return;
  $('search-results').innerHTML=matches.length?matches.slice(0,8).map((m,i)=>`<button type="button" class="search-result" data-search-result="${i}">${esc(m.label)}<small>${esc(m.meta)}</small></button>`).join(''):'<div class="search-empty">No matching area or object. Try “Jordaan”, “1011” or enable a parking source to search its streets.</div>';
  $('search-results').hidden=false;
  $('search-results').querySelectorAll('[data-search-result]').forEach(button=>{
    button.onclick=guarded(async()=>{
      const m=matches[Number(button.dataset.searchResult)];$('search-results').hidden=true;$('search').value=m.label;
      if(m.kind==='boundary'){
        if(state.geography!==m.level)await setGeography(m.level);
        flyBounds(featureBounds(m.feature),16);showBoundaryDetails(m.feature,m.level);
      }else{
        await setParking(true);
        const active=viewRecords.find(f=>f.properties.object_id===m.feature.properties.object_id);
        if(!active){notify('This object does not match the current date or arrangement filter.');return;}
        await showParkingDetails(active,{move:true});
      }
    });
  });
}
function setDate(date){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<manifest.time_range[0]||date>manifest.time_range[1])return;
  state.date=date;updateTimeUI();return renderParking();
}
function bindControls(){
  $('geography').addEventListener('change',guarded(e=>setGeography(e.target.value)));
  $('boundary-labels').addEventListener('change',e=>{state.labels=e.target.checked;updateLabels();synchronizeURL();});
  $('boundary-opacity').addEventListener('input',e=>{state.opacity=Number(e.target.value);$('opacity-value').textContent=state.opacity+'%';map.setPaintProperty('geography-fill','fill-opacity',state.opacity/100);});
  $('parking-toggle').addEventListener('change',guarded(e=>setParking(e.target.checked)));
  $('explore-samples').addEventListener('click',guarded(async()=>{setBasemap('aerial');await setParking(true,{zoom:true});}));
  $('parking-source').addEventListener('change',guarded(e=>{state.source=e.target.value;stopPlayback();closeInspector();return renderParking();}));
  $('parking-type').addEventListener('change',guarded(e=>{state.type=e.target.value;return renderParking();}));
  $('date-basis').addEventListener('change',guarded(e=>{state.basis=e.target.value;return renderParking();}));
  $('include-ended').addEventListener('change',guarded(e=>{state.includeEnded=e.target.checked;return renderParking();}));
  $('clear-area-focus').addEventListener('click',guarded(()=>{state.focus=null;updateAreaFocus();synchronizeURL();if(state.parking)return renderParking();}));
  $('zoom-samples').onclick=zoomSamples;$('fit-city').onclick=fitCity;$('home-map').onclick=fitCity;
  $('close-inspector').onclick=closeInspector;
  document.querySelectorAll('[data-basemap]').forEach(b=>b.onclick=()=>setBasemap(b.dataset.basemap));
  $('asof-date').addEventListener('change',guarded(e=>{stopPlayback();return setDate(e.target.value);}));
  $('time-slider').addEventListener('input',guarded(e=>{stopPlayback();return setDate(new Date(Date.parse(manifest.time_range[0])+Number(e.target.value)*86400000).toISOString().slice(0,10));}));
  $('play-timeline').onclick=()=>{
    if(playback){stopPlayback();return;}
    if(state.date>=manifest.time_range[1])state.date=manifest.time_range[0];
    $('play-timeline').setAttribute('aria-label','Pause registration timeline');
    $('play-timeline').innerHTML='<svg viewBox="0 0 20 20" fill="currentColor"><path d="M5 3h4v14H5zm7 0h4v14h-4z"/></svg>';
    playback=setInterval(guarded(async()=>{
      const d=new Date(state.date+'T12:00:00Z');d.setUTCMonth(d.getUTCMonth()+3);
      const next=d.toISOString().slice(0,10);await setDate(next>manifest.time_range[1]?manifest.time_range[1]:next);
      if(state.date>=manifest.time_range[1])stopPlayback();
    }),850);
  };
  $('search').addEventListener('input',e=>{clearTimeout(searchTimer);searchTimer=setTimeout(guarded(()=>search(e.target.value)),180);});
  document.addEventListener('click',e=>{if(!e.target.closest('.search-wrap'))$('search-results').hidden=true;});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){$('search-results').hidden=true;closeInspector();closeMobileSidebar();}});
  $('mobile-layers').onclick=()=>{const open=document.body.classList.toggle('sidebar-open');$('mobile-layers').setAttribute('aria-expanded',String(open));};
  $('share-view').onclick=guarded(async()=>{
    synchronizeURL();
    try{await navigator.clipboard.writeText(location.href);notify('Link copied — this geography, date and view are included.');}
    catch{const text=document.createElement('textarea');text.value=location.href;document.body.append(text);text.select();document.execCommand('copy');text.remove();notify('View link copied.');}
  });
  document.querySelectorAll('.data-notes-button').forEach(b=>b.onclick=()=>$('data-dialog').showModal());
  $('close-data-dialog').onclick=()=>$('data-dialog').close();
  $('data-dialog').addEventListener('click',e=>{if(e.target===$('data-dialog')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();}});
  $('download-demo').onclick=guarded(async()=>{
    if(!state.parking||!visibleRecords.length){notify('Enable parking records and choose a map area first.');return;}
    notify('Preparing the visible source records…');
    const full=await store.hydrate(visibleRecords);
    const effectiveDate=state.source==='municipal'?manifest.municipal_snapshot_date:state.date;
    const blob=new Blob([JSON.stringify({type:'FeatureCollection',metadata:{source:state.source,date:effectiveDate,date_basis:state.source==='municipal'?'snapshot':state.basis,geometry:'Simplified display polygons; one representative per object. Exact source dates and retained fields are included.',registration_note:manifest.registration_note},features:full})],{type:'application/geo+json'});
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='amsterdam-parking-records-'+state.source+'-'+effectiveDate+'.geojson';a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
  });
  $('reset-view').onclick=guarded(async()=>{
    stopPlayback();introDismissed=false;state.date=manifest.default_view.date;state.source='bgt';state.type='all';state.basis='version';state.includeEnded=true;state.focus=null;state.labels=true;state.opacity=8;
    $('search').value='';$('parking-source').value='bgt';$('parking-type').value='all';$('date-basis').value='version';$('include-ended').checked=true;$('boundary-labels').checked=true;$('boundary-opacity').value='8';$('opacity-value').textContent='8%';
    map.setPaintProperty('geography-fill','fill-opacity',.08);setBasemap('aerial');updateAreaFocus();closeInspector();await setParking(manifest.default_view.parking,{preserveIntro:true});await setGeography('neighbourhoods');fitCity();closeMobileSidebar();
  });
}

function createMap(){
  const sources={},layers=[{id:'background',type:'background',paint:{'background-color':'#4b6258'}}];
  for(const [key,config]of Object.entries(BASEMAPS)){
    sources['base-'+key]={type:'raster',tiles:config.tiles,tileSize:256,minzoom:config.minzoom,maxzoom:config.maxzoom,attribution:config.attribution};
    layers.push({id:'base-'+key,type:'raster',source:'base-'+key,layout:{visibility:key===state.basemap?'visible':'none'},paint:{'raster-saturation':key==='light'?-.2:-.12,'raster-contrast':.04,'raster-fade-duration':220}});
  }
  const mapOptions={container:'map',style:{version:8,glyphs:new URL('./vendor/glyphs/',document.baseURI).href+'{fontstack}/{range}.pbf',sources,layers},
    center:[4.903,52.365],zoom:10.7,minZoom:8,maxZoom:20,maxBounds:[[4.5,52.1],[5.35,52.7]],
    attributionControl:false,renderWorldCopies:false,dragRotate:false,pitchWithRotate:false,
    cooperativeGestures:false,canvasContextAttributes:{preserveDrawingBuffer:true},
  };
  let webgl=false;
  try{const probe=document.createElement('canvas');const context=probe.getContext('webgl2',{failIfMajorPerformanceCaveat:false});webgl=!!context;context?.getExtension('WEBGL_lose_context')?.loseContext();}catch{}
  if(webgl){try{map=new maplibregl.Map(mapOptions);}catch{map=new CanvasMap(mapOptions);}}
  else map=new CanvasMap(mapOptions);
  map.addControl(new maplibregl.NavigationControl({showCompass:true,visualizePitch:false}),'top-right');
  map.addControl(new maplibregl.ScaleControl({maxWidth:100,unit:'metric'}),'bottom-left');
  map.addControl(new maplibregl.AttributionControl({compact:true,customAttribution:'Boundaries: Gemeente Amsterdam / CBS'}),'bottom-right');
  map.on('mousemove',e=>{$('coordinate-readout').textContent=e.lngLat.lat.toFixed(4)+'° N  '+e.lngLat.lng.toFixed(4)+'° E';});
  map.on('moveend',guarded(async()=>{synchronizeURL();if(ready&&state.parking)await drawParking();}));
  map.on('sourcedata',e=>{
    if(e.sourceId==='base-satellite'&&(e.isSourceLoaded||e.sourceDataType==='content'))satelliteLoaded=true;
  });
  map.on('error',e=>{
    if(e.sourceId==='base-satellite'&&state.basemap==='satellite'){
      satelliteErrors++;
      if(satelliteErrors>=6&&!satelliteRecovery){
        satelliteRecovery=setTimeout(()=>{
          satelliteRecovery=null;
          if(!satelliteLoaded&&state.basemap==='satellite'&&ready){setBasemap('aerial');notify('Satellite service is unavailable. Showing the open PDOK aerial basemap.');}
        },6500);
      }
    }
  });
  return new Promise((resolve,reject)=>{
    map.once('style.load',()=>{
      try{
        for(const id of ['geography','geography-label-points','parking','parking-points','selection','selection-point'])map.addSource(id,{type:'geojson',data:EMPTY,promoteId:id==='geography'?'id':undefined});
        map.addLayer({id:'geography-fill',type:'fill',source:'geography',paint:{'fill-color':'#8db3a2','fill-opacity':state.opacity/100}});
        map.addLayer({id:'geography-lines',type:'line',source:'geography',paint:{'line-color':'#e2efde','line-opacity':.85,'line-width':1.25}});
        map.addLayer({id:'geography-labels',type:'symbol',source:'geography-label-points',minzoom:10,layout:{'text-field':['get','name'],'text-font':['Noto Sans Regular'],'text-size':14,'text-padding':10,'text-max-width':11,'text-allow-overlap':false},paint:{'text-color':'#f8fff2','text-halo-color':'#24392d','text-halo-width':1.6,'text-halo-blur':.6}});
        map.addLayer({id:'parking-fill',type:'fill',source:'parking',minzoom:15,paint:{'fill-color':colors,'fill-opacity':.78}});
        map.addLayer({id:'parking-lines',type:'line',source:'parking',minzoom:15,paint:{'line-color':'#f7fff0','line-width':1,'line-opacity':.9}});
        map.addLayer({id:'parking-overview',type:'circle',source:'parking-points',maxzoom:16.4,paint:{'circle-color':colors,'circle-radius':['interpolate',['linear'],['zoom'],9,1.6,13,3,16,4.5],'circle-opacity':.95,'circle-stroke-color':'#173c32','circle-stroke-width':.8}});
        map.addLayer({id:'selection-outline',type:'line',source:'selection',paint:{'line-color':'#fbffd3','line-width':3,'line-opacity':1}});
        map.addLayer({id:'selection-dot',type:'circle',source:'selection-point',maxzoom:16.4,paint:{'circle-color':'#fbffd3','circle-opacity':.2,'circle-radius':9,'circle-stroke-color':'#fbffd3','circle-stroke-width':2}});
        map.on('click',guarded(async e=>{
          const parkingHits=map.queryRenderedFeatures(e.point,{layers:['parking-overview','parking-fill']});
          if(parkingHits.length&&state.parking){
            const hit=parkingHits[0];
            if(hit.properties.cluster){map.flyTo({center:hit.geometry.coordinates,zoom:Math.max(15.5,map.getZoom()+2),duration:reduceMotion?0:900});return;}
            const id=hit.properties.object_id;
            const found=viewRecords.find(f=>f.properties.object_id===id);
            if(found){await showParkingDetails(found);return;}
          }
          const hit=map.queryRenderedFeatures(e.point,{layers:['geography-fill']})[0];
          if(hit){const found=currentGeography.features.find(f=>f.properties.id===hit.properties.id);if(found)showBoundaryDetails(found);}
          else closeInspector();
        }));
        for(const id of ['geography-fill','parking-overview','parking-fill']){
          map.on('mouseenter',id,()=>map.getCanvas().style.cursor='pointer');
          map.on('mouseleave',id,()=>map.getCanvas().style.cursor='');
        }
        resolve();
      }catch(error){reject(error);}
    });
  });
}

async function start(){
  manifest=await loadJSON('./data/manifest.json');store=new RecordStore(manifest);
  const query=new URLSearchParams(location.search);
  if(GEO[query.get('geo')])state.geography=query.get('geo');
  state.parking=query.has('parking')?query.get('parking')!=='0':manifest.default_view.parking;
  if(query.get('source')==='municipal')state.source='municipal';
  if(query.get('type'))state.type=query.get('type');
  if(BASEMAPS[query.get('base')])state.basemap=query.get('base');
  const date=query.get('date');if(date&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&date>=manifest.time_range[0]&&date<=manifest.time_range[1])state.date=date;
  if(query.get('basis')==='object')state.basis='object';
  state.includeEnded=query.get('ended')!=='0';state.labels=query.get('labels')!=='0';
  $('parking-source').value=state.source;$('parking-type').value=state.type;$('date-basis').value=state.basis;$('include-ended').checked=state.includeEnded;$('boundary-labels').checked=state.labels;
  $('time-slider').max=String(Math.floor((Date.parse(manifest.time_range[1])-Date.parse(manifest.time_range[0]))/86400000));
  $('asof-date').min=manifest.time_range[0];$('asof-date').max=manifest.time_range[1];
  await createMap();
  await setGeography(state.geography,{keepFocus:true});
  const focus=query.get('area');
  if(focus){const found=currentGeography.features.find(f=>f.properties.id===focus);if(found)state.focus={level:state.geography,id:focus,name:found.properties.name};}
  updateAreaFocus();bindControls();setBasemap(state.basemap);await setParking(state.parking,{preserveIntro:true});
  const lng=Number(query.get('lng')),lat=Number(query.get('lat')),zoom=Number(query.get('z'));
  if(query.has('lng')&&query.has('lat')&&query.has('z')&&lng>=4.5&&lng<=5.35&&lat>=52.1&&lat<=52.7&&zoom>=8&&zoom<=20)map.jumpTo({center:[lng,lat],zoom});
  else fitCity();
  ready=true;if(state.parking)await drawParking();
  $('map-loading').hidden=true;synchronizeURL();
}
start().catch(error=>{
  console.error(error);$('map-loading').classList.add('error');
  $('map-loading').innerHTML='<div>The research map could not start.<br>'+esc(error.message)+'<br>Please reload, or try a browser with WebGL enabled.</div>';
});
