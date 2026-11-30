"""Create a reproducible browser derivative of the review transfer, never alter inputs.

Usage: python scripts/build_research_data.py /path/to/extracted_transfer
Dependencies: pyarrow, numpy, shapely>=2, pyproj.
"""
from __future__ import annotations
import collections, gzip, hashlib, json, math, sys
from pathlib import Path
import numpy as np
import pyarrow.parquet as pq
import shapely
from shapely.geometry import shape, mapping, Polygon, MultiPolygon
from shapely.ops import transform
from pyproj import Transformer

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT if (ROOT/'index.html').exists() else ROOT/'dist'
INPUT = Path(sys.argv[1])
OUT = DIST / 'data' / 'parking'
OUT.mkdir(parents=True, exist_ok=True)
RD_WGS = Transformer.from_crs(28992, 4326, always_xy=True).transform
WGS_RD = Transformer.from_crs(4326, 28992, always_xy=True).transform
TIME_FIELDS = ['creation_date', 'termination_date', 'tijdstip_registratie', 'eind_registratie', 'lv_publicatiedatum']
INDEX_FIELDS = ['object_id', 'record_id', 'label_lng', 'label_lat', *TIME_FIELDS,
                'is_parking_version', 'parking_type', 'capacity', 'street', 'chunk',
                'geographies', 'geometry_repaired', 'equivalence_key', 'source_area_m2']
report = {'schema_version':'2.0.0', 'capture_date':'2026-11-30',
          'input_crs':'EPSG:28992', 'web_crs':'EPSG:4326',
          'original_files_modified':False, 'source_rows_deleted':0,
          'display_geometry_tolerance_m':0.1,
          'note':'Registration endpoints are not verified construction, removal or policy intervention dates.',
          'tables':{}, 'checks':{}}

def dumps(x):
    return json.dumps(x, ensure_ascii=False, separators=(',', ':'), allow_nan=False,
                      default=lambda v:v.item() if isinstance(v,np.generic) else str(v))

def save_gz(path, data):
    payload=dumps(data).encode()
    with path.open('wb') as f:
        with gzip.GzipFile(filename='',mode='wb',fileobj=f,mtime=0,compresslevel=9) as z:z.write(payload)
    return {'path':'./'+str(path.relative_to(DIST)), 'bytes':path.stat().st_size,
            'sha256':hashlib.sha256(path.read_bytes()).hexdigest(), 'uncompressed_bytes':len(payload)}

def polygonal(g):
    if g.geom_type in ('Polygon','MultiPolygon'): return g
    parts=[]
    def walk(x):
        if x.geom_type=='Polygon':parts.append(x)
        elif hasattr(x,'geoms'):
            for child in x.geoms:walk(child)
    walk(g)
    assert parts, 'No polygonal component after repair'
    return shapely.union_all(parts)

# Current administrative / postal boundaries are only used as spatial labels.
boundaries={}; trees={}; boundary_ids={}
for level in ['city','districts','wards','neighbourhoods','postcode4','postcode6']:
    d=json.loads((DIST/'data/boundaries'/f'{level}.geojson').read_text())
    boundaries[level]=d['features']
    geometries=[transform(WGS_RD,shape(f['geometry'])) for f in d['features']]
    trees[level]=shapely.STRtree(geometries)
    boundary_ids[level]=[f['properties']['id'] for f in d['features']]
buurt_lookup={f['properties']['id']:f['properties'] for f in boundaries['neighbourhoods']}
ward_lookup={f['properties']['source_attributes']['identificatie']:f['properties'] for f in boundaries['wards']}
district_lookup={f['properties']['source_attributes']['identificatie']:f['properties'] for f in boundaries['districts']}

regimes=collections.defaultdict(list)
for file in sorted((INPUT/'tables').glob('municipal_regimes*.parquet')):
    for row in pq.read_table(file).to_pylist():regimes[row['parent_record_hash']].append(row)
report['regime_rows']=sum(map(len,regimes.values()))
report['regime_date_fields_filled']={k:sum(r[k] is not None for rs in regimes.values() for r in rs)
                                     for k in ['r__beginDatum','r__eindDatum']}

manifest=json.loads((DIST/'data/manifest.json').read_text())
manifest.update(schema_version='2.0.0',mode='research-demonstration',parking_is_synthetic=False,
                title='Amsterdam Parking Space Evolution Map',
                default_view={'geography':'neighbourhoods','parking':False,'basemap':'aerial','date':'2026-11-30','source':'bgt'},
                time_range=['2015-12-23','2026-11-30'])
manifest['early_dates_note']='National publication in this transfer starts on 23 December 2015. Earlier object/registration dates remain in details; coverage is not a complete historical census.'
manifest['display_geometry_note']='Parking display geometry repaired where necessary, simplified in RD metres (normally 0.1 m, reduced to 0.02 m or zero for area-sensitive objects), and rounded to 7 decimal places in WGS84. Original geometry remains in the local research archive.'
manifest['layers'].pop('parking_bgt',None);manifest['layers'].pop('parking_municipal',None)

for source, table in [('bgt','bgt_parking_history'),('municipal','municipal_current')]:
    print('PROCESSING',source,flush=True)
    allrows=[]; geom_all=[]
    for file in sorted((INPUT/'tables').glob(table+'*.parquet')):
        t=pq.read_table(file); rows=t.drop(['geometry']).to_pylist()
        geoms=shapely.from_wkb(t['geometry'].to_numpy())
        allrows.extend(rows);geom_all.extend(geoms)
    stats={'input_rows':len(allrows),'unique_object_ids':len({r['source_object_id'] for r in allrows}),
           'invalid_original_geometry':0,'repaired_geometry':0,'repair_max_area_delta_m2':0,
           'original_vertices':0,'display_vertices':0,'max_simplification_area_delta_m2':0,
           'projection_repairs':0,
           'geography_unassigned':{},'source_date_ranges':{}}
    # Distinguish equivalent publication/feature variants from competing footprints.
    equivalence={}; groups=collections.defaultdict(list)
    if source=='bgt':
        for i,r in enumerate(allrows):groups[(r['source_object_id'],r['tijdstip_registratie'],r['eind_registratie'])].append(i)
        equivalent_groups=conflicting_groups=multi_groups=0
        for ids in groups.values():
            classes=[]
            for i in ids:
                r=allrows[i];signature=(r['creation_date'],r['termination_date'],r['p__functie'],r['is_parking_version'])
                cls=next((j for j,(sig,g) in enumerate(classes) if sig==signature and geom_all[i].equals(g)),None)
                if cls is None:cls=len(classes);classes.append((signature,geom_all[i]))
                equivalence[i]=str(ids[0])+'-'+str(cls)
            if len(ids)>1:
                multi_groups+=1
                if len(classes)==1:equivalent_groups+=1
                else:conflicting_groups+=1
        stats.update(multiple_feature_interval_groups=multi_groups,equivalent_interval_groups=equivalent_groups,
                     competing_interval_groups=conflicting_groups,parking_versions=sum(r['is_parking_version'] is True for r in allrows),
                     nonparking_context_versions=sum(r['is_parking_version'] is False for r in allrows))
        for field in TIME_FIELDS:
            values=sorted(r[field+'__local_date'] for r in allrows if r.get(field+'__local_date'))
            stats['source_date_ranges'][field]={'filled':len(values),'first_local_date':values[0] if values else None,'last_local_date':values[-1] if values else None}
    repaired=[]; simplified=[]; points=[]
    for g in geom_all:
        area=g.area;stats['original_vertices']+=shapely.get_num_coordinates(g)
        invalid=not g.is_valid
        if invalid:
            stats['invalid_original_geometry']+=1;g=polygonal(shapely.make_valid(g));stats['repaired_geometry']+=1
            stats['repair_max_area_delta_m2']=max(stats['repair_max_area_delta_m2'],abs(g.area-area))
        assert g.is_valid and not g.is_empty
        repaired.append(invalid)
        small=g.simplify(.1,preserve_topology=True)
        if abs(small.area-g.area)>max(.05,g.area*.005):small=g.simplify(.02,preserve_topology=True)
        if abs(small.area-g.area)>max(.05,g.area*.005):small=g
        assert small.is_valid and not small.is_empty
        stats['max_simplification_area_delta_m2']=max(stats['max_simplification_area_delta_m2'],abs(small.area-g.area))
        stats['display_vertices']+=shapely.get_num_coordinates(small)
        simplified.append(small);points.append(g.representative_point())
    geo_assignments=[{} for _ in points]
    for level,tree in trees.items():
        hits=tree.query(points,predicate='intersects')
        for i,j in zip(*hits):geo_assignments[int(i)].setdefault(level,boundary_ids[level][int(j)])
        stats['geography_unassigned'][level]=sum(level not in x for x in geo_assignments)
    # Prefer explicit official buurt code, with its current hierarchy, over a display-boundary spatial join.
    for i,r in enumerate(allrows):
        b=buurt_lookup.get(r.get('p__buurtcode'))
        if b:
            geo_assignments[i]['neighbourhoods']=b['id']
            w=ward_lookup.get(b['source_attributes'].get('ligtInWijkId'))
            if w:
                geo_assignments[i]['wards']=w['id']
                d=district_lookup.get(w['source_attributes'].get('ligtInStadsdeelId'))
                if d:geo_assignments[i]['districts']=d['id']
    chunks=collections.defaultdict(list); chunk_bounds={}; index_rows=[];dictionary=[];dictionary_lookup={}
    def encode(v):
        if isinstance(v,str):
            if v not in dictionary_lookup:dictionary_lookup[v]=len(dictionary);dictionary.append(v)
            return ['s',dictionary_lookup[v]]
        return v
    capacity_total=0
    for i,(row,g,point) in enumerate(zip(allrows,simplified,points)):
        chunk=f'{math.floor(point.x/5000)}_{math.floor(point.y/5000)}'
        gx,gy=RD_WGS(point.x,point.y);gx,gy=round(gx,7),round(gy,7)
        web=transform(lambda x,y,z=None:(np.round(x,7),np.round(y,7)),transform(RD_WGS,g))
        if not web.is_valid:web=transform(RD_WGS,g)
        projected_repair=not web.is_valid
        if projected_repair:
            web=polygonal(shapely.make_valid(web));stats['projection_repairs']+=1
        assert web.is_valid and not web.is_empty
        kind='Parking area · parkeervlak' if source=='bgt' else {
            'Langs':'Parallel · Langs','Haaks':'Perpendicular · Haaks',
            'Vissengraat':'Angled · Vissengraat','Onbekend':'Unspecified · Onbekend'}.get(row.get('p__type'),'Unspecified')
        capacity=None if source=='bgt' or row.get('p__aantal') is None else float(row['p__aantal'])
        if capacity is not None:capacity_total+=capacity
        p={'source':source,'record_id':row['record_hash'],'object_id':row['source_object_id'],
           'label_lng':gx,'label_lat':gy,'parking_type':kind,'capacity':capacity,
           'street':row.get('p__straatnaam'),'chunk':chunk,'geographies':geo_assignments[i],
           'is_parking_version':row['is_parking_version'] if source=='bgt' else True,
           'geometry_repaired':repaired[i] or projected_repair,
           'projection_repaired':projected_repair,'source_area_m2':round(float(row['derived_area_m2']),6),
           'equivalence_key':equivalence.get(i,row['record_hash']),
           'snapshot_date':'2026-11-27' if source=='municipal' else None}
        for key in TIME_FIELDS:p[key]=row.get(key)
        index_rows.append([encode(p.get(k)) for k in INDEX_FIELDS])
        p['source_attributes']=row
        if source=='municipal':p['regimes']=sorted(regimes.get(row['record_hash'],[]),key=lambda x:x['regime_index'])
        feature={'type':'Feature','id':row['record_hash'],'geometry':mapping(web),'properties':p}
        chunks[chunk].append(feature)
        b=web.bounds
        if chunk not in chunk_bounds:chunk_bounds[chunk]=list(b)
        else:
            old=chunk_bounds[chunk];old[:]=[min(old[0],b[0]),min(old[1],b[1]),max(old[2],b[2]),max(old[3],b[3])]
    chunk_info={}
    for key,features in sorted(chunks.items()):
        chunk_info[key]={**save_gz(OUT/f'{source}-{key}.json.gz',{'type':'FeatureCollection','features':features}),
                         'features':len(features),'bounds':chunk_bounds[key]}
    index=save_gz(OUT/f'{source}-index.json.gz',{'schema':'dictionary-rows-v1','source':source,
                  'snapshot_date':'2026-11-27' if source=='municipal' else None,
                  'columns':INDEX_FIELDS,'dictionary':dictionary,'rows':index_rows})
    manifest['layers']['parking_'+source]={'index':index,'chunks':chunk_info,'features':len(allrows),
                                          'objects':stats['unique_object_ids']}
    stats.update(output_rows=sum(len(v) for v in chunks.values()),spatial_chunks=len(chunks),
                 web_gzip_bytes=index['bytes']+sum(c['bytes'] for c in chunk_info.values()))
    if source=='municipal':stats['reported_capacity_sum']=capacity_total
    assert stats['output_rows']==stats['input_rows']
    stats=json.loads(dumps(stats))
    report['tables'][source]=stats
    (OUT/f'{source}-processing.json').write_text(json.dumps({'report':stats,'layer':manifest['layers']['parking_'+source]},indent=2))
    print(source,dumps(stats),flush=True)

manifest['parking_object_count']=report['tables']['bgt']['unique_object_ids']
manifest['processing_report']='./data/processing-report.json'
manifest['source_transfer_manifest_sha256']=hashlib.sha256((INPUT/'transfer_manifest.json').read_bytes()).hexdigest()
report['checks']={'all_input_rows_preserved':True,'all_web_polygons_valid':True,
                  'no_historical_dates_inferred_for_municipal_snapshot':True,
                  'regimes_joined_by_parent_record_hash':True,
                  'all_transferred_non_geometry_source_columns_retained':True}
(DIST/'data/processing-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
(DIST/'data/manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2))
for path in (DIST/'data').glob('parking-demo-*'):path.unlink()
print('COMPLETE',sum(t['input_rows'] for t in report['tables'].values()),'spatial records',flush=True)
from split_delivery_files import split_manifest
split_manifest(DIST)
