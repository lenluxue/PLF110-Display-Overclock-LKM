#!/usr/bin/env python3
"""Create a local KernelSU ZIP from the original Stable-285 assets."""
import argparse
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_STORED, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
BASE = Path(__file__).resolve().parents[2] / 'release-285/PLF110-144-v1.12.2-Stable-285.zip'
EXPECTED = {
    'PLF110_Display_OC.ko': '80c4b4b07b0e4babd1a4d12faee097f0a1e79186521fc845a775ee60f2b9abaf',
    'zygisk/arm64-v8a.so': '704a5b288b9a5a52e4af147b714a9261df7a2cafcda8555c7616813c486c6634',
    'bin/plf110-brightness-comp': '8e09efde3690c25b491f72215aa9976e0c42abc63a03a39e418d6a3ce9054f36',
    'bin/plf110-policy-reader.dex': 'a158b32d8c5afb434b2f1b99a4baeb5f17064afa06097edcab90ceec3e373d41',
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--base', type=Path, default=BASE)
    args = parser.parse_args()
    if not args.base.is_file():
        raise SystemExit('Missing Stable-285 ZIP: ' + str(args.base))
    if args.output.exists():
        raise SystemExit('Refusing to overwrite: ' + str(args.output))
    with ZipFile(args.base) as base:
        files = {name: base.read(name) for name in base.namelist() if not name.endswith('/')}
    for name, digest in EXPECTED.items():
        actual = sha256(files[name]).hexdigest() if name in files else 'missing'
        if actual != digest:
            raise SystemExit(f'Stable-285 binary verification failed: {name} expected={digest} actual={actual}')

    overrides = {
        'action.sh': 'companion/action.sh',
        'customize.sh': 'companion/customize.sh',
        'display-compat.sh': 'companion/display-compat.sh',
        'plf110-display-144.xml': 'companion/plf110-display-144.xml',
        'post-fs-data.sh': 'companion/post-fs-data.sh',
        'service.sh': 'companion/service.sh',
        'module.prop': 'companion/module.prop',
        'uninstall.sh': 'companion/uninstall.sh',
        'brightness.conf': 'companion/brightness.conf',
        'system.prop': 'companion/system.prop',
        'my_product/etc/permissions/oplus.product.display_features.xml':
            'companion/my_product/etc/permissions/oplus.product.display_features.xml',
        'webroot/api.sh': 'webui/api.sh',
        'webroot/app.js': 'webui/app.js',
        'webroot/tabs.js': 'webui/tabs.js',
        'webroot/index.html': 'webui/index.html',
        'webroot/css/themes.css': 'webui/css/themes.css',
        'webroot/css/base.css': 'webui/css/base.css',
        'webroot/css/appearance.css': 'webui/css/appearance.css',
        'webroot/css/pages.css': 'webui/css/pages.css',
        'webroot/css/dock.css': 'webui/css/dock.css',
        'webroot/css/overlay.css': 'webui/css/overlay.css',
        'webroot/js/brightness.js': 'webui/js/brightness.js',
        'webroot/js/scrub-dock.js': 'webui/js/scrub-dock.js',
    }
    for name, source in overrides.items():
        files[name] = (ROOT/source).read_bytes()
    # Keep the flashable archive free of source-only and obsolete release notes.
    files.pop('README_165.md', None)
    # KernelSU's system.prop is consumed before post-fs-data. Keep the old
    # bridge inactive in the ZIP; kernels retaining older policy compatibility
    # reactivate it during install while every supported kernel uses early injection.
    files['legacy-system.prop'] = files.pop('system.prop')
    files['legacy-zygisk/arm64-v8a.so'] = files.pop('zygisk/arm64-v8a.so')

    with ZipFile(args.output, 'x') as archive:
        for name in sorted(files):
            data = files[name]
            info = ZipInfo(name, (2026, 12, 25, 0, 0, 0))
            info.create_system = 3
            executable = name.endswith('.sh') or name == 'bin/plf110-brightness-comp'
            info.external_attr = (0o100755 if executable else 0o100644) << 16
            info.compress_type = ZIP_STORED if name.endswith(('.png','.jpg','.so','.dex','.ko')) else ZIP_DEFLATED
            archive.writestr(info, data)
    with ZipFile(args.output) as archive:
        if archive.testzip():
            raise SystemExit('ZIP CRC check failed')
        for name, data in files.items():
            if archive.read(name) != data:
                raise SystemExit('ZIP content mismatch: ' + name)
    print('ZIP SHA-256:', sha256(args.output.read_bytes()).hexdigest())
    print('KO SHA-256: ', sha256(files['PLF110_Display_OC.ko']).hexdigest())


if __name__ == '__main__':
    main()
