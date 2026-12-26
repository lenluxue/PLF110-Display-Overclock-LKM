#!/system/bin/sh
# Rootless profile/refresh parser test. On Android tests the live read-only path.
ROOT=${0%/*}/..
. "$ROOT/companion/display-compat.sh" || exit 1
fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "ok: $*"; }

if plf_has_144 'fps=144.0 from mUserPreferredMode'; then fail preference; fi
if plf_has_144 '120.00001
90.0
60.0
30.000002'; then fail stock_has_144; fi
if ! plf_has_144 '120.00001
144.00002'; then fail custom_mode; fi
pass refresh_parser

case "$(uname -r)" in
    6.1.172-*)
        [ "$(plf_profile)" = early200 ] || fail kernel_6_1_172
        ! plf_can_reload_hwc || fail kernel_6_1_172_must_not_restart
        pass kernel_6_1_172_no_HWC_restart
        ;;
    *) echo '6.1.172 early-injection assertion skipped on this kernel' ;;
esac
