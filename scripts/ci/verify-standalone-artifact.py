#!/usr/bin/env python3
# CI: exercise the exact production-candidate extractor against this build.
import hashlib, importlib.util, json, os, pathlib, sys
artifact,manifest,dest=map(pathlib.Path,sys.argv[1:]);m=json.loads(manifest.read_text());data=artifact.read_bytes()
if len(data)>=60_000_000: raise SystemExit('Artifact exceeds deployer size limit')
spec=importlib.util.spec_from_file_location('deployer',pathlib.Path(__file__).parents[2]/'ops/deploy/fetch-and-deploy.py');d=importlib.util.module_from_spec(spec);spec.loader.exec_module(d)
d.cmd=lambda *args,**kwargs:m['nodeVersion']
h=hashlib.sha256(data).hexdigest();d.validate_manifest(os.environ['GITHUB_SHA'],dest,m,data,h);d.extract(data,dest,2)
root=dest/'.next/standalone'
if hashlib.sha256((root/'package-lock.json').read_bytes()).hexdigest()!=m['packageLockSha256']:raise SystemExit('Bundled lock mismatch')
if not (root/'server.js').is_file() or not (root/'node_modules/@img/sharp-linux-x64/lib/sharp-linux-x64.node').is_file():raise SystemExit('Standalone server or native runtime missing')
print('PASS standalone provenance, lock, bounded extraction and dependency paths')
if (root/'.next/media-worker.cjs').read_bytes() != pathlib.Path('dist/media-worker.cjs').read_bytes():
    raise SystemExit('Packaged media worker differs from the built worker')
