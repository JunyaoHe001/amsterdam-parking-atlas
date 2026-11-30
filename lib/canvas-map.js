/* Leaflet compatibility renderer for browsers without a WebGL context.
 * The atlas uses the same data and controls in both renderers.
 */
const blank=()=>({type:'FeatureCollection',features:[]});
const COLOR={open:'#8bca9b',snapshot:'#8bca9b',ended:'#f5b578',uncertain:'#c2c8d7'};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export class CanvasMap {
  constructor(options){
    this.isCanvasMap=true;this.options=options;this.sources=new Map();this.layers=new Map();
    this.handlers=new Map();this.layerHandlers=new Map();this.rendered=new Map();
    this.scheduled=new Set();this.lastHits=[];this.nativeControls=false;
    const element=document.getElementById(options.container);element.replaceChildren();element.classList.remove('maplibregl-map');
    this.map=L.map(element,{zoomControl:false,attributionControl:false,preferCanvas:true,
      minZoom:options.minZoom,maxZoom:options.maxZoom,zoomSnap:.1,zoomDelta:1,
      maxBounds:L.latLngBounds(options.maxBounds.map(p=>[p[1],p[0]])),maxBoundsViscosity:.7,
      renderer:L.canvas({padding:.4}),fadeAnimation:true,zoomAnimation:true,
    }).setView([options.center[1],options.center[0]],options.zoom);
    for(const [id,spec]of Object.entries(options.style.sources))this.addSource(id,spec);
    for(const layer of options.style.layers)this.layers.set(layer.id,structuredClone(layer));
    this.map.on('click',e=>{
      this.lastHits=e.originalEvent?._atlasFeatureHits||[];
      this.fire('click',{point:{x:e.containerPoint.x,y:e.containerPoint.y},lngLat:{lng:e.latlng.lng,lat:e.latlng.lat}});
    });
    this.map.on('mousemove',e=>this.fire('mousemove',{lngLat:{lng:e.latlng.lng,lat:e.latlng.lat}}));
    this.map.on('moveend',()=>{this.renderLabels();this.fire('moveend',{});});
    this.map.on('zoomend',()=>{this.schedule('parking');this.schedule('parking-points');this.schedule('selection-point');this.renderLabels();});
    this.renderBasemaps();
    setTimeout(()=>this.fire('style.load',{}),0);
  }
  addControl(){
    if(this.nativeControls)return this;
    this.nativeControls=true;
    L.control.zoom({position:'topright',zoomInTitle:'Zoom in',zoomOutTitle:'Zoom out'}).addTo(this.map);
    L.control.scale({position:'bottomleft',imperial:false,maxWidth:100}).addTo(this.map);
    const control=L.control({position:'bottomright'});
    control.onAdd=()=>{
      const div=L.DomUtil.create('div','atlas-attribution');
      div.innerHTML='<details><summary aria-label="Map attribution" title="Map attribution">i</summary><div></div></details>';
      L.DomEvent.disableClickPropagation(div);L.DomEvent.disableScrollPropagation(div);
      this.attributionElement=div.querySelector('details>div');return div;
    };
    control.addTo(this.map);this.updateAttribution();return this;
  }
  addSource(id,spec){
    this.sources.set(id,{...spec,data:spec.data||blank(),setData:data=>{this.sources.get(id).data=data;this.schedule(id);}});return this;
  }
  getSource(id){return this.sources.get(id);}
  addLayer(layer){this.layers.set(layer.id,structuredClone(layer));this.schedule(layer.source);return this;}
  once(event,callback){const wrapped=value=>{this.off(event,wrapped);callback(value);};return this.on(event,wrapped);}
  on(event,layerOrHandler,handler){
    if(typeof layerOrHandler==='string'){
      const key=event+'|'+layerOrHandler;
      if(!this.layerHandlers.has(key))this.layerHandlers.set(key,[]);this.layerHandlers.get(key).push(handler);
    }else{
      if(!this.handlers.has(event))this.handlers.set(event,[]);this.handlers.get(event).push(layerOrHandler);
    }
    return this;
  }
  off(event,handler){const list=this.handlers.get(event)||[];this.handlers.set(event,list.filter(h=>h!==handler));}
  fire(event,value){for(const fn of this.handlers.get(event)||[])fn(value);}
  setLayoutProperty(id,key,value){
    const layer=this.layers.get(id);if(!layer)return;layer.layout||={};layer.layout[key]=value;
    if(id.startsWith('base-')){this.renderBasemaps();return;}
    if(id==='geography-labels')this.renderLabels();else this.schedule(layer.source);
  }
  setPaintProperty(id,key,value){const layer=this.layers.get(id);if(!layer)return;layer.paint||={};layer.paint[key]=value;this.schedule(layer.source);}
  setLayerZoomRange(id,min,max){const layer=this.layers.get(id);if(layer){layer.minzoom=min;layer.maxzoom=max;this.schedule(layer.source);}}
  getCenter(){const c=this.map.getCenter();return {lng:c.lng,lat:c.lat};}
  getZoom(){return this.map.getZoom();}
  getBounds(){const b=this.map.getBounds();return {toArray:()=>[[b.getWest(),b.getSouth()],[b.getEast(),b.getNorth()]]};}
  getCanvas(){return this.map.getContainer();}
  fitBounds(bounds,options={}){
    const p=typeof options.padding==='number'?{top:options.padding,left:options.padding,bottom:options.padding,right:options.padding}:options.padding||{};
    this.map.flyToBounds(bounds.map(x=>[x[1],x[0]]),{paddingTopLeft:[p.left||0,p.top||0],paddingBottomRight:[p.right||0,p.bottom||0],
      maxZoom:options.maxZoom,animate:options.duration!==0,duration:Math.min(1,Number(options.duration||0)/1000)});return this;
  }
  jumpTo({center,zoom}){this.map.setView([center[1],center[0]],zoom,{animate:false});return this;}
  flyTo({center,zoom,duration=1000}){this.map.flyTo([center[1],center[0]],zoom,{animate:duration!==0,duration:duration/1000});return this;}
  queryRenderedFeatures(point,{layers}){return this.lastHits.filter(x=>layers.includes(x.layer.id));}
  schedule(source){
    if(!source)return;
    this.scheduled.add(source);
    if(this.renderFrame)return;
    this.renderFrame=requestAnimationFrame(()=>{this.renderFrame=null;const ids=[...this.scheduled];this.scheduled.clear();ids.forEach(id=>this.renderSource(id));});
  }
  removeRendered(id){const layer=this.rendered.get(id);if(layer)this.map.removeLayer(layer);this.rendered.delete(id);}
  visible(layer){const z=this.getZoom();return layer&&layer.layout?.visibility!=='none'&&(layer.minzoom==null||z>=layer.minzoom)&&(layer.maxzoom==null||z<layer.maxzoom);}
  renderBasemaps(){
    for(const [id,s]of this.sources){
      if(s.type!=='raster')continue;
      const config=this.layers.get(id);
      if(!config||config.layout?.visibility==='none'){this.removeRendered(id);continue;}
      if(this.rendered.has(id))continue;
      const tile=L.tileLayer(s.tiles[0],{maxZoom:20,maxNativeZoom:s.maxzoom,minNativeZoom:s.minzoom,tileSize:s.tileSize||256,
        keepBuffer:2,updateWhenIdle:true,updateWhenZooming:false,detectRetina:false});
      tile.on('tileerror',e=>this.fire('error',{sourceId:id,error:e.error}));
      tile.on('tileload',()=>this.fire('sourcedata',{sourceId:id,isSourceLoaded:true,sourceDataType:'content'}));
      tile.addTo(this.map);tile.bringToBack();this.rendered.set(id,tile);
    }
    this.updateAttribution();
  }
  updateAttribution(){
    if(!this.attributionElement)return;
    const active=[...this.layers.values()].find(l=>l.id.startsWith('base-')&&l.layout?.visibility!=='none');
    const text=active?this.sources.get(active.source)?.attribution:'';
    this.attributionElement.innerHTML=(text||'')+'<br>Boundaries: Gemeente Amsterdam / CBS · Leaflet';
  }
  registerHit(layer,feature,renderId){
    layer.on('click',e=>{
      if(e.originalEvent)e.originalEvent._atlasFeatureHits=[{...feature,layer:{id:renderId}}];
    });
    layer.on('mouseover',()=>{for(const cb of this.layerHandlers.get('mouseenter|'+renderId)||[])cb();});
    layer.on('mouseout',()=>{for(const cb of this.layerHandlers.get('mouseleave|'+renderId)||[])cb();});
  }
  renderSource(id){
    const source=this.sources.get(id);if(!source||source.type!=='geojson')return;
    if(id==='geography-label-points'){this.renderLabels();return;}
    this.removeRendered(id);
    const data=source.data||blank();
    if(!data.features.length)return;
    let layer;
    if(id==='geography'){
      const fill=this.layers.get('geography-fill'),line=this.layers.get('geography-lines');
      if(!fill||!line)return;
      layer=L.geoJSON(data,{style:{fillColor:fill.paint['fill-color'],fillOpacity:fill.paint['fill-opacity'],
        color:line.paint['line-color'],weight:line.paint['line-width'],opacity:line.paint['line-opacity'],interactive:true},
        onEachFeature:(f,l)=>this.registerHit(l,f,'geography-fill')});
    }else if(id==='parking'){
      const config=this.layers.get('parking-fill');if(!this.visible(config))return;
      layer=L.geoJSON(data,{style:f=>({fillColor:COLOR[f.properties.display_status],fillOpacity:.78,color:'#f7fff0',weight:1,opacity:.9}),
        onEachFeature:(f,l)=>this.registerHit(l,f,'parking-fill')});
    }else if(id==='parking-points'){
      const config=this.layers.get('parking-overview');if(!this.visible(config))return;
      const radius=Math.max(1.6,Math.min(4.5,1.6+(this.getZoom()-9)*.42));
      layer=L.geoJSON(data,{pointToLayer:(f,ll)=>L.circleMarker(ll,{radius,fillColor:COLOR[f.properties.display_status],fillOpacity:.95,color:'#173c32',weight:.8}),
        onEachFeature:(f,l)=>this.registerHit(l,f,'parking-overview')});
    }else if(id==='selection'){
      layer=L.geoJSON(data,{style:{fill:false,color:'#fbffd3',weight:3,opacity:1,interactive:false},interactive:false});
    }else if(id==='selection-point'){
      if(!this.visible(this.layers.get('selection-dot')))return;
      layer=L.geoJSON(data,{pointToLayer:(f,ll)=>L.circleMarker(ll,{radius:9,fillColor:'#fbffd3',fillOpacity:.2,color:'#fbffd3',weight:2,interactive:false}),interactive:false});
    }
    if(layer){layer.addTo(this.map);this.rendered.set(id,layer);this.reorder();}
  }
  reorder(){for(const id of ['geography','parking','parking-points','selection','selection-point'])this.rendered.get(id)?.bringToFront?.();}
  renderLabels(){
    this.removeRendered('geography-label-points');
    const config=this.layers.get('geography-labels');
    if(!this.visible(config))return;
    const data=this.sources.get('geography-label-points')?.data||blank(),bounds=this.map.getBounds();
    const occupied=[],markers=[];
    for(const f of data.features){
      const [lng,lat]=f.geometry.coordinates;if(!bounds.contains([lat,lng]))continue;
      const point=this.map.latLngToContainerPoint([lat,lng]);
      if(occupied.some(p=>Math.abs(p.x-point.x)<125&&Math.abs(p.y-point.y)<35))continue;
      occupied.push(point);
      const light=this.options._basemap==='light'||this.layers.get('base-light')?.layout?.visibility==='visible';
      const icon=L.divIcon({className:'atlas-area-label'+(light?' on-light':''),html:'<span>'+esc(f.properties.name)+'</span>',iconSize:[140,22],iconAnchor:[70,11]});
      markers.push(L.marker([lat,lng],{icon,interactive:false,keyboard:false}));
      if(markers.length>=65)break;
    }
    const group=L.layerGroup(markers).addTo(this.map);this.rendered.set('geography-label-points',group);
  }
}
