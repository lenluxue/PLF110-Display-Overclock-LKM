#!/usr/bin/env python3
"""Host-only test for WebUI KO upload and hot reload safety gates."""
import base64
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]

MOCK_GETPROP = r'''#!/bin/sh
case "$1" in
  ro.build.version.oplusrom) echo V16.1 ;;
  sys.boot_completed) echo 1 ;;
  *) echo "" ;;
esac
'''

MOCK_UNAME = r'''#!/bin/sh
echo "${KERNEL:-6.1.134-android14-11-o-test}"
'''

MOCK_SLEEP = r'''#!/bin/sh
exit 0
'''

MOCK_SETTINGS = r'''#!/bin/sh
if [ -n "$FAIL_SETTINGS" ]; then
  echo 'cmd: Failure calling service settings: Failed transaction (2147483646)' >&2
  exit 2
fi
case "$1" in
  get)
    file="$FAKE/settings.$2.$3"
    if [ -f "$file" ]; then /bin/cat "$file"; else echo null; fi ;;
  put)
    printf '%s\n' "$4" > "$FAKE/settings.$2.$3"
    case "$3" in
      peak_refresh_rate|user_refresh_rate)
        case "$4" in
          120|120.0) [ -n "$NO_RATE_SWITCH" ] || : > "$FAKE/rate120" ;;
          144|144.0) rm -f "$FAKE/rate120" ;;
        esac ;;
    esac ;;
  delete) rm -f "$FAKE/settings.$2.$3" ;;
  *) exit 1 ;;
esac
'''

MOCK_CONTENT = r'''#!/bin/sh
command=$1
shift
uri=
where=
bind=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --uri) uri=$2; shift 2 ;;
    --where) where=$2; shift 2 ;;
    --bind) bind=$2; shift 2 ;;
    --projection|--user|--sort) shift 2 ;;
    *) shift ;;
  esac
done
namespace=${uri##*/}
key=$(printf '%s\n' "$where" | sed -n "s/^name='\\([^']*\\)'$/\\1/p")
file="$FAKE/settings.$namespace.$key"
case "$command" in
  query)
    [ -f "$file" ] || exit 1
    printf 'Row: 0 value=%s\n' "$(/bin/cat "$file")" ;;
  update)
    value=${bind#value:s:}
    [ -f "$file" ] || exit 1
    printf '%s\n' "$value" > "$file"
    case "$key" in
      peak_refresh_rate|user_refresh_rate)
        case "$value" in
          120|120.0) [ -n "$NO_RATE_SWITCH" ] || : > "$FAKE/rate120" ;;
          144|144.0) rm -f "$FAKE/rate120" ;;
        esac ;;
    esac
    echo 'Updated 1 rows' ;;
  delete)
    rm -f "$file"
    echo 'Deleted 1 rows' ;;
  *) exit 1 ;;
esac
'''

MOCK_CAT = r'''#!/bin/sh
case "$1" in
  */parameters/status)
    params="${1%/*}"
    [ -d "$params" ] || exit 1
    if grep -qx 1 "$params/enable" 2>/dev/null; then
      if [ -f "$FAKE/rate120" ]; then rate=1162; hop=0; else rate=1399; hop=1; fi
      echo "installed=1 captured=1 hooks=3/3 modes=5 mtk_modes=5 data_rate=$rate hopping=$hop d_rate=0 stage=6 validation=0 last_error=0"
    else
      dsi="$FAKE/sys/class/drm/card0-DSI-1/status"
      if [ -f "$dsi" ] && grep -q detect "$dsi"; then captured=1; modes=4; else captured=0; modes=0; fi
      echo "installed=0 captured=$captured hooks=0/3 modes=$modes mtk_modes=$modes data_rate=1162 hopping=0 d_rate=0 stage=0 validation=0 last_error=0"
    fi ;;
  *) exec /bin/cat "$@" ;;
esac
'''

MOCK_INSMOD = r'''#!/bin/sh
file=$1
[ -f "$file" ] || exit 1
if [ -n "$FAIL_INSMOD_MARKER" ] && grep -a -q "$FAIL_INSMOD_MARKER" "$file"; then exit 1; fi
params="$FAKE/sys/module/PLF110_Display_OC/parameters"
mkdir -p "$params"
rm -f "$params/enable"
: > "$params/status"
dsi="$FAKE/sys/class/drm/card0-DSI-1/status"
mkdir -p "${dsi%/*}"
printf 'connected\n' > "$dsi"
echo "insmod $file" >> "$FAKE/trace"
'''

MOCK_RMMOD = r'''#!/bin/sh
[ "$1" = PLF110_Display_OC ] || exit 2
params="$FAKE/sys/module/PLF110_Display_OC/parameters"
if [ -d "$params" ]; then
  grep -qx 0 "$params/enable" 2>/dev/null || exit 1
  [ -f "$FAKE/rate120" ] || exit 1
fi
rm -rf "$FAKE/sys/module/PLF110_Display_OC"
echo rmmod >> "$FAKE/trace"
'''


def fake_ko(marker):
    data = bytearray(4096)
    data[:7] = b'\x7fELF\x02\x01\x01'
    data[18:20] = (183).to_bytes(2, 'little')
    payload = b'name=PLF110_Display_OC\x00' + marker.encode()
    data[64:64 + len(payload)] = payload
    return bytes(data)


def rewrite(text, home):
    replacements = (
        ('/proc/sys/', str(home / 'proc/sys') + '/'),
        ('/sys/', str(home / 'sys') + '/'),
        ('/data/', str(home / 'data') + '/'),
        ('/my_product/', str(home / 'my_product') + '/'),
        ('/vendor/', str(home / 'vendor') + '/'),
    )
    # Substitute from the original text only. Sequential replacement would
    # rewrite a host temp path again when PLF_TEST_TMP itself is under /data.
    for index, (source, _) in enumerate(replacements):
        text = text.replace(source, f'@@PLF_PATH_{index}@@')
    for index, (_, target) in enumerate(replacements):
        text = text.replace(f'@@PLF_PATH_{index}@@', target)
    return text


def setup(base):
    home = base
    module = home / 'module'
    webroot = module / 'webroot'
    tools = home / 'tools'
    webroot.mkdir(parents=True)
    tools.mkdir()
    for name, content in (
        ('getprop', MOCK_GETPROP),
        ('uname', MOCK_UNAME),
        ('sleep', MOCK_SLEEP),
        ('settings', MOCK_SETTINGS),
        ('content', MOCK_CONTENT),
        ('cat', MOCK_CAT),
        ('insmod', MOCK_INSMOD),
        ('rmmod', MOCK_RMMOD),
    ):
        path = tools / name
        path.write_text(content)
        path.chmod(0o755)
    (webroot / 'api.sh').write_text(rewrite((ROOT / 'webui/api.sh').read_text(), home))
    (module / 'display-compat.sh').write_text(rewrite((ROOT / 'companion/display-compat.sh').read_text(), home))
    (module / 'PLF110_Display_OC.ko').write_bytes(fake_ko('OLDKO'))
    params = home / 'sys/module/PLF110_Display_OC/parameters'
    params.mkdir(parents=True)
    (params / 'enable').write_text('1\n')
    (params / 'status').touch()
    dsi = home / 'sys/class/drm/card0-DSI-1/status'
    dsi.parent.mkdir(parents=True)
    dsi.write_text('connected\n')
    (home / 'settings.system.peak_refresh_rate').write_text('144.0\n')
    (home / 'settings.secure.user_refresh_rate').write_text('144\n')
    (home / 'proc/sys/kernel/random').mkdir(parents=True)
    (home / 'proc/sys/kernel/random/boot_id').write_text('boot-one\n')
    (home / 'trace').touch()
    env = dict(os.environ, PATH=str(tools) + ':/usr/bin:/bin', FAKE=str(home))
    env.pop('KERNEL', None)
    env.pop('FAIL_INSMOD_MARKER', None)
    env.pop('FAIL_SETTINGS', None)
    return module, webroot / 'api.sh', tools, env


def run(api, env, *args, reject=False):
    result = subprocess.run(
        ['sh', str(api), *args],
        env=env, capture_output=True, text=True, timeout=15,
    )
    assert (result.returncode != 0) == reject, (args, result.returncode, result.stdout, result.stderr)
    return result


def fields(api, env):
    result = run(api, env, 'device')
    return dict(line.split('=', 1) for line in result.stdout.splitlines() if '=' in line)


def test_upload_and_reload(base):
    module, api, tools, env = setup(base)
    assert fields(api, env)['hot_reload_ko'] == '1'
    candidate = fake_ko('NEWKO')
    encoded = base64.b64encode(candidate).decode()
    run(api, env, 'ko-upload-begin', '4096', '1')
    run(api, env, 'ko-upload-chunk', '0', encoded)
    run(api, env, 'ko-upload-finish')
    assert (module / 'PLF110_Display_OC.ko.next').read_bytes() == candidate
    assert fields(api, env)['ko_candidate'] == '1'
    run(api, env, 'reload-ko')
    assert (module / 'PLF110_Display_OC.ko').read_bytes() == candidate
    assert not (module / 'PLF110_Display_OC.ko.next').exists()
    assert not (base / 'data/adb/plf110_display_oc/ko-reload-failed').exists()
    assert (base / 'settings.system.peak_refresh_rate').read_text().strip() == '144.0'
    assert (base / 'settings.secure.user_refresh_rate').read_text().strip() == '144'


def test_reload_current(base):
    module, api, tools, env = setup(base)
    before = (module / 'PLF110_Display_OC.ko').read_bytes()
    run(api, env, 'reload-ko')
    assert (module / 'PLF110_Display_OC.ko').read_bytes() == before
    assert 'rmmod' in (base / 'trace').read_text()
    assert 'insmod' in (base / 'trace').read_text()


def test_disabled_and_wrong_profile(base):
    module, api, tools, env = setup(base)
    (module / 'disable').touch()
    assert fields(api, env)['hot_reload_ko'] == '0'
    run(api, env, 'reload-ko', reject=True)
    assert not (base / 'trace').read_text()
    (module / 'disable').unlink()
    env['KERNEL'] = '6.1.172-android14-11-o-test'
    assert fields(api, env)['profile'] == 'early'
    assert fields(api, env)['legacy_policy'] == '0'
    run(api, env, 'reload-ko', reject=True)


def test_rollback_and_retry(base):
    module, api, tools, env = setup(base)
    old = (module / 'PLF110_Display_OC.ko').read_bytes()
    candidate = fake_ko('BADMOD')
    run(api, env, 'ko-upload-begin', '4096', '1')
    run(api, env, 'ko-upload-chunk', '0', base64.b64encode(candidate).decode())
    run(api, env, 'ko-upload-finish')
    env['FAIL_INSMOD_MARKER'] = 'BADMOD'
    run(api, env, 'reload-ko', reject=True)
    assert (module / 'PLF110_Display_OC.ko').read_bytes() == old
    assert (module / 'PLF110_Display_OC.ko.next').read_bytes() == candidate
    assert (base / 'data/adb/plf110_display_oc/ko-reload-failed').exists()
    assert (base / 'settings.system.peak_refresh_rate').read_text().strip() == '144.0'
    env.pop('FAIL_INSMOD_MARKER')
    run(api, env, 'reload-ko')
    assert (module / 'PLF110_Display_OC.ko').read_bytes() == candidate
    assert not (module / 'PLF110_Display_OC.ko.next').exists()
    assert not (base / 'data/adb/plf110_display_oc/ko-reload-failed').exists()


def test_invalid_upload(base):
    module, api, tools, env = setup(base)
    bad = b'\0' * 4096
    run(api, env, 'ko-upload-begin', '4096', '1')
    run(api, env, 'ko-upload-chunk', '0', base64.b64encode(bad).decode())
    run(api, env, 'ko-upload-finish', reject=True)
    assert not (module / 'PLF110_Display_OC.ko.next').exists()


def test_settings_cli_fallback(base):
    module, api, tools, env = setup(base)
    env['FAIL_SETTINGS'] = '1'
    assert fields(api, env)['hot_reload_ko'] == '1'
    run(api, env, 'reload-ko')
    assert 'rmmod' in (base / 'trace').read_text()
    assert (base / 'settings.system.peak_refresh_rate').read_text().strip() == '144.0'
    assert (base / 'settings.secure.user_refresh_rate').read_text().strip() == '144'
    assert not (base / 'data/adb/plf110_display_oc/ko-reload-failed').exists()


def test_refuse_unload_when_still_144(base):
    module, api, tools, env = setup(base)
    before = (module / 'PLF110_Display_OC.ko').read_bytes()
    env['NO_RATE_SWITCH'] = '1'
    run(api, env, 'reload-ko', reject=True)
    assert 'rmmod' not in (base / 'trace').read_text()
    assert 'insmod' not in (base / 'trace').read_text()
    assert (module / 'PLF110_Display_OC.ko').read_bytes() == before
    assert (base / 'settings.system.peak_refresh_rate').read_text().strip() == '144.0'
    assert (base / 'settings.secure.user_refresh_rate').read_text().strip() == '144'


if __name__ == '__main__':
    test_tmp = Path(os.environ.get('PLF_TEST_TMP', '/data/local/tmp/临时目录/plf110-tests'))
    test_tmp.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='plf-ko-reload-', dir=test_tmp) as temp:
        base = Path(temp)
        for index, test in enumerate((
            test_upload_and_reload,
            test_reload_current,
            test_disabled_and_wrong_profile,
            test_rollback_and_retry,
            test_invalid_upload,
            test_settings_cli_fallback,
            test_refuse_unload_when_still_144,
        )):
            test(base / str(index))
        print('PASS: KO upload validation, safe preconditions, hot reload, rollback, retry and profile gating')
