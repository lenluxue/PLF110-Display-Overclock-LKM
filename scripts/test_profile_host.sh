#!/bin/sh
# Host-side profile and parser test; invokes no device tools or root.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
MODDIR="$ROOT/companion"
STATE_DIR=/tmp/nonexistent-plf110-test-state
MODEL=PLF110
BUILD=PLF110_17.0.1.200\(CN01\)
KERNEL=6.1.172-android14-11-o-gf87ad508a2ff
BOOT=0
HWC=stopped
SF=stopped
getprop() {
    case "$1" in
        ro.product.model) echo "$MODEL" ;;
        ro.build.display.id) echo "$BUILD" ;;
        ro.build.version.incremental) echo '' ;;
        sys.boot_completed) echo "$BOOT" ;;
        init.svc.bootanim) echo stopped ;;
        init.svc.vendor.hwcomposer-3-2) echo "$HWC" ;;
        init.svc.surfaceflinger) echo "$SF" ;;
        *) echo '' ;;
    esac
}
uname() { echo "$KERNEL"; }
pidof() { echo 123; }
cat() { command cat "$@"; }
. "$ROOT/companion/display-compat.sh"
[ "$(plf_profile)" = early200 ] || { echo 'FAIL exact .200 profile'; exit 1; }
! plf_can_reload_hwc || { echo 'FAIL .200 HWC reload guard'; exit 1; }

# A stale preference and a 144-ish request are not an internal panel mode.
dumpsys() {
    cat <<'EOF'
 mUserPreferredMode={width=1080, height=2392, fps=144.0}
 DisplayDeviceInfo{"內置屏幕": uniqueId="local:1", type INTERNAL, state ON}
 DisplayModeRecord{mMode={id=1, width=1080, height=2392, fps=120.00001}}
EOF
}
! plf_has_144 "$(plf_internal_rates)" || { echo 'FAIL saved-preference mode detection'; exit 1; }

# An explicit real 144 Hz internal mode record is detected.
dumpsys() {
    cat <<'EOF'
 DisplayDeviceInfo{"內置屏幕": uniqueId="local:1", type INTERNAL, state ON}
 DisplayModeRecord{mMode={id=1, width=1080, height=2392, fps=120.00001}}
 DisplayModeRecord{mMode={id=5, width=1080, height=2392, fps=144.00002}}
 DisplayDeviceInfo{"HDMI": uniqueId="local:2", type EXTERNAL, state ON}
 DisplayModeRecord{mMode={id=6, width=1080, height=2392, fps=144.00002}}
EOF
}
plf_has_144 "$(plf_internal_rates)" || { echo 'FAIL internal 144Hz mode detection'; exit 1; }

BUILD=PLF110_16.1.0.1
KERNEL=6.1.157-android14-11-o-ga05da223fb30
[ "$(plf_profile)" = legacy ] || { echo 'FAIL legacy profile'; exit 1; }
BOOT=1 HWC=running SF=running
plf_can_reload_hwc || { echo 'FAIL legacy HWC reload retained'; exit 1; }

KERNEL=6.1.172-android14-11-o-other
[ "$(plf_profile)" = unsupported ] || { echo 'FAIL unsupported kernel guard'; exit 1; }
! plf_can_reload_hwc || { echo 'FAIL unsupported HWC reload'; exit 1; }
echo 'PASS: .200 no-HWC branch, legacy HWC branch, unsupported guard, internal-mode filter'
