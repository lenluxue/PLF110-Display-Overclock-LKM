#!/usr/bin/env python3
"""Linux-only ZIP integration test. All Android paths and utilities are simulated."""
import json
import re
from hashlib import sha256
from xml.etree import ElementTree as ET
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

BUILD = 'PLF110_17.0.1.200(CN01)'
KERNEL = '6.1.172-android14-11-o-gf87ad508a2ff'
GOOD = 'installed=1 captured=1 hooks=3/3 modes=5 mtk_modes=5 panel_enums=1 hopping=0 d_rate=0 stage=6 validation=0 last_error=0'
MOCK = '''#!/bin/sh
case "${0##*/}" in
getprop) case "$1" in
    ro.product.model) echo "${MODEL:-PLF110}" ;;
    ro.product.device) echo OP60F9L1 ;;
    ro.build.display.id) echo "$BUILD" ;;
    ro.build.version.oplusrom) echo "$ROM" ;;
    sys.boot_completed) echo "$UP" ;;
    init.svc.bootanim) echo stopped ;;
    init.svc.vendor.hwcomposer-3-2|init.svc.surfaceflinger) [ "$UP" = 1 ] && echo running || echo stopped ;;
    esac ;;
uname) echo "$KERNEL" ;;
pidof) echo 42 ;;
chcon) [ "$CASE" != label_fail ] ;;
mount)
    [ "$1" = --bind ] && [ "$2" = "$MODPATH/display-200.xml" ] && [ "$3" = "$PANEL" ] || exit 2
    echo bind >> "$FAKE/binds"
    [ "$CASE" != mount_fail ] || exit 1
    [ "$CASE" != invisible ] || exit 0
    cp "$2" "$3" ;;
umount) echo unexpected-umount >> "$FAKE/trace" ;;
getevent) echo 'EV_KEY KEY_VOLUMEUP DOWN' ;;
insmod) echo insmod >> "$FAKE/trace"; mkdir -p "$FAKE/sys/module/PLF110_Display_OC/parameters"; touch "$FAKE/sys/module/PLF110_Display_OC/parameters/status"
    if [ "$CASE" != missing_mode ]; then echo 'id=4 1080x2392@144 clock=464486 custom=1' > "$FAKE/sys/module/PLF110_Display_OC/parameters/modes"; fi ;;
cat) case "$1" in
    */parameters/status)
        if [ -s "${1%/*}/enable" ]; then echo "$GOOD"
        elif [ "$(/bin/cat "$FAKE/sys/class/drm/card0-DSI-1/status")" = detect ]; then
            echo "installed=0 captured=1 hooks=0/3 modes=$COUNT mtk_modes=4 panel_enums=0 hopping=0 d_rate=0 stage=0 validation=0 last_rebuild_error=0 last_error=0"
        else echo 'installed=0 captured=0 hooks=0/3 modes=0 mtk_modes=0'; fi ;;
    *) exec /bin/cat "$@" ;; esac ;;
dumpsys) echo ' DisplayDeviceInfo{"Built-in": uniqueId="local:1", type INTERNAL, state ON}'
    echo ' mActiveModeId=1'
    echo ' mUserPreferredMode={width=1080, height=2392, fps=144.0}'
    echo " DisplayModeRecord{mMode={id=1, width=1080, height=2392, fps=$RATE}}"
    def=121.0
    if [ "$CASE" != ignored ] && cmp -s "$PANEL" "$MODPATH/display-200.xml"; then def=144.0; fi
    echo " mDefaultRefreshRate: $def"
    echo " mDefaultPeakRefreshRate: $def"
    echo " PRIORITY_DEFAULT_REFRESH_RATE -> RenderVote{ RefreshRateVote{  mMinRefreshRate=0.0, mMaxRefreshRate=$def } }"
    echo ' DisplayDeviceInfo{"HDMI": uniqueId="local:2", type EXTERNAL, state ON}'
    echo ' DisplayModeRecord{mMode={id=2, width=1080, height=2392, fps=144.0}}' ;;
settings) if [ "$1" = get ]; then echo 120; else echo "$*" >> "$FAKE/trace"; fi ;;
sleep) exit 0 ;;
*) echo "${0##*/} $*" >> "$FAKE/trace" ;;
esac
'''

def check(base, archive, kernel=KERNEL, build=BUILD, rom='V17.0.0', case='normal', model='PLF110'):
    safe_build=re.sub(r'[^A-Za-z0-9_.-]+','_',build)
    home = base / (kernel + '-' + case + '-' + model + '-' + safe_build)
    mod, tools = home/'module', home/'tools'
    tools.mkdir(parents=True)
    for name in 'getprop uname pidof getevent insmod cat dumpsys settings sleep setprop resetprop mount umount chcon'.split():
        cmd = tools/name
        cmd.write_text(MOCK)
        cmd.chmod(0o755)
    for name in archive.namelist():
        if name.endswith('.sh') or name in ['legacy-system.prop','legacy-zygisk/arm64-v8a.so','module.prop','display-200.xml']:
            dst = mod/name
            dst.parent.mkdir(parents=True, exist_ok=True)
            data = archive.read(name)
            if name.endswith('.sh'):
                for path in ('/sys/', '/proc/sys/', '/data/', '/my_product/', '/vendor/'):
                    if path == '/sys/':
                        data = data.replace(b'/proc/sys/', b'@PROC@')
                    data = data.replace(path.encode(), str(home).encode() + path.encode())
                data = data.replace(b'@PROC@', str(home).encode() + b'/proc/sys/')
            dst.write_bytes(data)
    xml = mod/'display-200.xml'
    root=ET.fromstring(xml.read_bytes())
    assert root.tag=='displayConfiguration' and [e.tag for e in root]==['screenBrightnessMap','refreshRate']
    assert [(n.tag,n.text) for n in root.find('refreshRate')]==[('defaultRefreshRate','144'),('defaultPeakRefreshRate','144')]
    stock=re.sub(rb'    <refreshRate>.*?</refreshRate>\n',b'',xml.read_bytes(),flags=re.S)
    assert sha256(stock).hexdigest()=='5bd7d606bd83ebbc8c027099b66ead7d9ac5ce73183435ee7ac1f2534beebb93'
    panel=home/'vendor/etc/displayconfig/display_id_4627039422300187648.xml'
    panel.parent.mkdir(parents=True)
    if case=='drift': stock+=b'<!--different build-->'
    panel.write_bytes(stock)
    if case=='corrupt': xml.write_bytes(b'<invalid/>')
    binds=home/'binds'; binds.touch()
    trace = home/'trace'; trace.touch()
    env = dict(os.environ, PATH=str(tools)+':/usr/bin:/bin', MODPATH=str(mod), FAKE=str(home), CASE=case, PANEL=str(panel), BUILD=build, MODEL=model,
               KERNEL=kernel, ROM=rom, GOOD=GOOD, UP='1' if case=='late' else '0', COUNT='3' if case=='bad' else '4', RATE='120.0')
    def run(*argv, reject=False):
        p = subprocess.run(['sh', *argv], env=env, capture_output=True, text=True, timeout=5)
        assert (p.returncode != 0) == reject, (case, argv, p.returncode, p.stdout, p.stderr)
        return p.stdout
    api = mod/'webroot/api.sh'
    install = 'ui_print() { :; }; abort() { exit 1; }; set_perm() { :; }; set_perm_recursive() { :; }; . "$MODPATH/customize.sh"'
    run('-c', install, reject=case=='unsupported')
    assert not binds.read_text()
    if case=='unsupported':
        run(api, 'reload-hwc', reject=True)
        assert not trace.read_text()
        return
    major=kernel.split('-',1)[0]
    if major in ('6.1.157','6.1.134','6.1.118','6.1.115'):
        assert (mod/'system.prop').is_file() and (mod/'zygisk/arm64-v8a.so').is_file()
        env['UP']='1'
        assert 'profile=legacy' in run(api,'device')
        run(api,'reload-hwc',reject=rom.startswith('V17'))
        if not rom.startswith('V17'): assert trace.read_text()=='setprop ctl.restart vendor.hwcomposer-3-2\n'
        service=(mod/'service.sh').read_text()
        fn=service[service.index('restart_vendor_hwc_after_boot()'):service.index('start_brightness_compensation()')]
        script='MODDIR=$MODPATH; STATE_DIR=$FAKE; BOOT_ID=test; . "$MODDIR/display-compat.sh"; display_has_144() { return 1; }; '+fn+'\nrestart_vendor_hwc_after_boot; restart_vendor_hwc_after_boot'
        before=trace.read_text(); run('-c', script)
        assert trace.read_text()==before+'setprop ctl.restart vendor.hwcomposer-3-2\n'
        return
    assert major=='6.1.172', (major,case)
    assert not (mod/'system.prop').exists() and not (mod/'zygisk').exists()
    assert 'profile=early200' in run(api,'device')
    (home/'sys/bus/mipi-dsi/drivers/aa600_p_3_a0025_vdo_panel/1420a000.dsi0.1').mkdir(parents=True)
    status=home/'sys/class/drm/card0-DSI-1/status'; status.parent.mkdir(parents=True); status.write_text('unknown\n')
    boot=home/'proc/sys/kernel/random/boot_id'; boot.parent.mkdir(parents=True); boot.write_text('first\n')
    if case=='upgrade': (mod/'.200-pending').write_text('previous\n')
    if case=='disabled': (mod/'disable').touch()
    run(mod/'post-fs-data.sh')
    enable=home/'sys/module/PLF110_Display_OC/parameters/enable'
    env['UP']='1'
    run(mod/'service.sh')
    for args in [('set','com.example','144'), ('restore',), ('boot-apply',), ('brightness-set','1','2','3'), ('reload-hwc',)]:
        run(api,*args,reject=True)
    assert 'paused=1' in run(api,'brightness-get')
    bind_ok=case in ('normal','upgrade','ignored')
    expect_bind=bind_ok or case in ('mount_fail','invisible')
    assert binds.read_text()==('bind\n' if expect_bind else ''), (case, (home/'data/adb/plf110_display_oc.log').read_text())
    assert panel.read_bytes()==(xml.read_bytes() if bind_ok else stock)
    if case in ['late','disabled']:
        assert not trace.read_text() and not enable.exists() and status.read_text().strip()=='unknown'
        return
    assert trace.read_text()=='insmod\n' and status.read_text().strip()=='detect'
    if case=='bad':
        assert not enable.exists(); return
    assert enable.read_text().strip()=='1', (home/'data/adb/plf110_display_oc.log').read_text()
    enable.with_name('status').write_text(GOOD+'\n')
    enable.with_name('modes').write_text('id=5 1080x2392@144 clock=464486\n')
    info=json.loads(run(api,'live')); assert 'trial' not in info and info['layers']['framework']=='fail'
    run(api,'confirm-screen',reject=True)
    env['RATE']='144.00002'
    verified=json.loads(run(api,'live'))
    assert verified['layers']['framework']=='ok'
    effective='144.0' if bind_ok and case!='ignored' else '121.0'
    assert verified['render']==dict(default=effective,peak=effective,vote=effective,active_hz='144.00002'), verified
    assert ('已放宽' in verified['verdict']) == (effective=='144.0')
    run(api,'confirm-screen',reject=True)
    assert not (mod/'.200-confirmed').exists()
    if case!='upgrade': assert not (mod/'.200-pending').exists()
    assert trace.read_text()=='insmod\n'
    # Reboot only the mock kernel, leaving the installation unchanged.
    fake_modules = home/'sys/module'
    previous = home/'first-boot-modules'
    assert fake_modules.resolve() == home.resolve()/'sys/module'
    assert previous.resolve() == home.resolve()/'first-boot-modules' and not previous.exists()
    fake_modules.rename(previous)
    panel.write_bytes(stock)
    boot.write_text('second\n'); status.write_text('connected\n'); env['UP']='0'
    run(mod/'post-fs-data.sh')
    assert enable.read_text().strip()=='1'
    assert trace.read_text()=='insmod\ninsmod\n'
    assert binds.read_text()==('bind\nbind\n' if expect_bind else '')
    assert panel.read_bytes()==(xml.read_bytes() if bind_ok else stock)
    assert not (mod/'.200-confirmed').exists()

if __name__=='__main__':
    with TemporaryDirectory(prefix='plf-compat-') as temp, ZipFile(sys.argv[1]) as z:
        base=Path(temp)
        for name in z.namelist():
            if name.endswith(('.sh','.html','.js','.prop')):
                data=z.read(name)
                for token in (b'confirm-screen', b'plf_trial_state', b'.200-pending', b'.200-confirmed', b'trial-card', b'trial-note', b'test4'):
                    assert token not in data, (name, token)
        for name in ('normal','late','bad','upgrade','disabled','drift','corrupt','missing_mode','label_fail','mount_fail','invisible','ignored'):
            check(base,z,case=name)
        for ver in ('157','134','118','115'):
            check(base,z,'6.1.'+ver+'-android14-old','PLF110_16.1.0.1(CN01)','V16.1')
        check(base,z,'6.1.134-android14-11-o-g8f3b9b4f58d8','RMX5062_16.0.9.400(CN01)','V16.0.9',model='RMX5062')
        check(base,z,'6.1.134-android14-11-o-g8f3b9b4f58d8','RMX5062_16.0.0.200(CN01)','V16.0.0',model='RMX5062')
        check(base,z,'6.1.172-android14-11-o-coloros16','RMX5062_16.0.0.200(CN01)','V16.0.0',model='RMX5062')
        check(base,z,'6.1.157-android14-old','PLF110_17.0.1.100(CN01)',case='old17')
        check(base,z,'6.1.171-android14-old',case='unsupported')
        print('PASS: simulated ZIP installation, .200 pre-HWC probe/guards/two boots without UI, XML drift/corruption, failed label/mount, ignored overlay, four legacy kernels, old ColorOS 17, unsupported combinations')
