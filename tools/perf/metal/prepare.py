"""Instrument a private copy of the exact Metal backend selected by Desk."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[3]
manifest = root / 'examples/flick-desk/window/Cargo.toml'
version = '30.0.2'
build = root / '.flick/desk-profile'
build.mkdir(exist_ok=True, parents=True)

# Cargo resolves the actual checkout. Never write into the shared registry.
metadata = json.loads(subprocess.check_output([
    'cargo', 'metadata', '--offline', '--locked', '--format-version', '1',
    '--filter-platform', subprocess.check_output(['rustc', '-vV'], text=True).split('host: ')[1].splitlines()[0],
    '--manifest-path', str(manifest),
]))
package, = [p for p in metadata['packages'] if p['name'] == 'wgpu-hal']
if package['version'] != version or not package['source'].startswith('registry+'):
    sys.exit('Review the Metal hooks for the new wgpu-hal version')
original = Path(package['manifest_path']).parent
module = Path('src/metal/mod.rs')
source = (original / module).read_text()
probe = Path(__file__).with_name('desk_probe.rs').read_text()
for marker, addition in [
    ('mod adapter;', 'mod adapter;\nmod desk_probe;'),
    ('                cmd_buffer.raw.commit();',
     '                desk_probe::draw(&cmd_buffer.raw);\n                cmd_buffer.raw.commit();'),
    ('            if !texture.present_with_transaction {',
     '            desk_probe::handoff(&texture.drawable);\n            if !texture.present_with_transaction {'),
]:
    if source.count(marker) != 1:
        sys.exit('Unrecognized wgpu-hal Metal source: ' + marker)
    source = source.replace(marker, addition)
hook = module.with_name('desk_probe.rs')
revision = hashlib.sha256((source + probe).encode()).hexdigest()[:16]
dest = build / f'wgpu-hal-{version}-{revision}'
if not dest.exists():
    with tempfile.TemporaryDirectory(dir=build) as temp:
        stage = Path(temp) / 'hal'
        shutil.copytree(original, stage)
        (stage / module).write_text(source)
        (stage / hook).write_text(probe)
        stage.rename(dest)
elif (dest / module).read_text() != source or (dest / hook).read_text() != probe:
    sys.exit('Unexpected local Metal profile source in ' + str(dest))
print('paths = [' + json.dumps(str(dest)) + ']')
