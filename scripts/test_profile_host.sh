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
HWC_STARTED=
SF_STARTED=
getprop() {
    case "$1" in
        ro.product.model) echo "$MODEL" ;;
        ro.build.display.id) echo "$BUILD" ;;
        ro.build.version.incremental) echo '' ;;
        sys.boot_completed) echo "$BOOT" ;;
        init.svc.bootanim) echo stopped ;;
        init.svc.vendor.hwcomposer-3-2) echo "$HWC" ;;
        init.svc.surfaceflinger) echo "$SF" ;;
        ro.boottime.vendor.hwcomposer-3-2) echo "$HWC_STARTED" ;;
        ro.boottime.surfaceflinger) echo "$SF_STARTED" ;;
        *) echo '' ;;
    esac
}
uname() { echo "$KERNEL"; }
pidof() { echo 123; }
cat() { command cat "$@"; }
. "$ROOT/companion/display-compat.sh"
[ "$(plf_profile)" = early200 ] || { echo 'FAIL kernel 6.1.172 profile'; exit 1; }
! plf_can_reload_hwc || { echo 'FAIL early-route HWC reload guard'; exit 1; }
plf_before_composer || { echo 'FAIL pre-composer state'; exit 1; }

HWC_STARTED=123
! plf_before_composer || { echo 'FAIL previous HWC start guard'; exit 1; }
HWC_STARTED= SF_STARTED=456
! plf_before_composer || { echo 'FAIL previous SF start guard'; exit 1; }
SF_STARTED= HWC=running
! plf_before_composer || { echo 'FAIL running HWC guard'; exit 1; }
HWC=stopped SF=restarting
! plf_before_composer || { echo 'FAIL restarting SF guard'; exit 1; }
SF=stopped BOOT=1
! plf_before_composer || { echo 'FAIL completed boot guard'; exit 1; }
BOOT=0 HWC= SF=
plf_before_composer || { echo 'FAIL not-yet-created composer services'; exit 1; }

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

for version in 172 157 134 118 115; do
    for suffix in '' -android14-11-o-test; do
        KERNEL="6.1.$version$suffix"
        for BUILD in 'PLF110_15.0.2.306(CN01)' 'RMX5062_16.0.0.200(CN01)' 'PLF110_17.0.1.200(CN01)' unrelated; do
            MODEL=another_spoofed_name
            expected=legacy
            [ "$version" = 172 ] && expected=early200
            [ "$(plf_profile)" = "$expected" ] || { echo "FAIL supported profile $KERNEL $BUILD expected=$expected"; exit 1; }
            BOOT=0 HWC=stopped SF=stopped
            ! plf_can_reload_hwc || { echo "FAIL pre-boot HWC reload $KERNEL"; exit 1; }
            BOOT=1 HWC=running SF=running
            ! plf_can_reload_hwc || { echo "FAIL post-boot HWC reload $KERNEL"; exit 1; }
        done
    done
done

for KERNEL in 6.1.171-android14-test 6.1.1720-android14-test 6.6.115-android15-test unknown ''; do
    [ "$(plf_profile)" = unsupported ] || { echo "FAIL unsupported kernel guard $KERNEL"; exit 1; }
    ! plf_can_reload_hwc || { echo "FAIL unsupported HWC reload $KERNEL"; exit 1; }
done
test_root=$(mktemp -d /tmp/plf110-profile.XXXXXX)
PLF_PARAMS=$test_root/PLF110_Display_OC/parameters
mkdir -p "$PLF_PARAMS"
if plf_kernel_injection_ready; then echo 'FAIL missing kernel status accepted'; exit 1; fi
printf '%s\n' 'installed=1 captured=1 modes=5 mtk_modes=5 last_error=0' > "$PLF_PARAMS/status"
plf_kernel_injection_ready || { echo 'FAIL verified early injection status rejected'; exit 1; }
for bad_status in \
    'installed=0 captured=1 modes=4 mtk_modes=4 last_error=0' \
    'installed=1 captured=1 modes=4 mtk_modes=4 last_error=0' \
    'installed=1 captured=1 modes=5 mtk_modes=4 last_error=0' \
    'installed=1 captured=1 modes=5 mtk_modes=5 last_error=-22'; do
    printf '%s\n' "$bad_status" > "$PLF_PARAMS/status"
    ! plf_kernel_injection_ready || { echo "FAIL invalid module status accepted: $bad_status"; exit 1; }
done
rm -rf -- "$test_root"
echo 'PASS: all five supported kernels use pre-HWC injection profiles, spoofed labels ignored, no HWC reload, timing guards, internal-mode filter'
