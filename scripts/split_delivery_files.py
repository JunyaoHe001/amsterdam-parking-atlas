"""Split large static data payloads, with checksums, for reproducible GitHub delivery."""
from pathlib import Path
import hashlib, json

def split_manifest(dist):
    dist=Path(dist);path=dist/'data/manifest.json';manifest=json.loads(path.read_text())
    entries=[]
    for layer in manifest['layers'].values():
        if 'index' in layer:entries.extend([layer['index'],*layer['chunks'].values()])
        else:entries.append(layer)
    for entry in entries:
        if 'parts' in entry:continue
        file=dist/entry['path'];entry['encoding']='gzip-json' if str(file).endswith('.gz') else 'json'
        if entry['bytes']<=5_000_000:continue
        payload=file.read_bytes();parts=[]
        for n,start in enumerate(range(0,len(payload),4_000_000)):
            target=file.with_name(file.name+f'.part{n:02d}')
            chunk=payload[start:start+4_000_000];target.write_bytes(chunk)
            parts.append({'path':'./'+str(target.relative_to(dist)),'bytes':len(chunk),'sha256':hashlib.sha256(chunk).hexdigest()})
        entry['logical_path']=entry.pop('path');entry['parts']=parts;file.unlink()
    path.write_text(json.dumps(manifest,ensure_ascii=False,indent=2))
    return manifest

if __name__=='__main__':
    import sys
    split_manifest(sys.argv[1])
