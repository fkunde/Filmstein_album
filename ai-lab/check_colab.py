"""Run the notebook's image pipeline on a synthetic test chart. No photos uploaded."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

lab = Path(__file__).resolve().parent
cells = json.loads((lab / 'Snapflare AI Lab.ipynb').read_text())['cells']
core = ''.join(cells[2]['source'])
assert 'def prepare(' in core and 'def correct(' in core
install = """
import subprocess, sys
print('Installing MediaPipe', flush=True)
subprocess.run([sys.executable,'-m','pip','install','-q','mediapipe==0.10.32'],check=True)
"""
test = """
chart = np.tile(np.arange(256,dtype=np.uint8), (256,1))
buf = io.BytesIO()
Image.fromarray(chart).convert('RGB').save(buf,'PNG')
start = time.monotonic()
sample = prepare(buf.getvalue())
a,p,f = sample
assert p.shape == f.shape == (256,256)
assert np.isfinite(p).all() and np.isfinite(f).all()
assert np.array_equal(np.asarray(correct(sample,0,0,0,0,0)[0]),a)
out, stats = correct(sample)
assert out.size == (256,256)
dark = np.full_like(a,60)
zero = np.zeros_like(p)
center = zero.copy()
center[64:192,64:192] = 1
lit = np.asarray(correct((dark,center,center),0,0,1,0,0)[0])
assert lit[128,128,0] > lit[0,0,0]
print('SNAPFLARE_OK', mp.__version__, round(time.monotonic()-start,3), 's')
"""
if sys.argv[1:] == ['--local']:
    with tempfile.TemporaryDirectory() as work:
        subprocess.run([sys.executable,'-c',core+test],cwd=work,check=True)
elif sys.argv[1:] == ['--cpu']:
    with tempfile.TemporaryDirectory() as work:
        script = Path(work)/'snapflare_check.py'
        script.write_text(install+core+test)
        subprocess.run(['colab','run','--timeout','240',str(script)],cwd=work,check=True)
else:
    sys.exit('Choose --local or --cpu (Colab)')
