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

kernel=$(uname -r)
case "${kernel%%-*}" in
    6.1.172)
        [ "$(plf_profile)" = early200 ] || fail kernel_6_1_172_profile
        ! plf_can_reload_hwc || fail supported_kernel_must_not_restart
        pass kernel_6_1_172_early_route_no_HWC_restart
        ;;
    6.1.157|6.1.134|6.1.118|6.1.115)
        [ "$(plf_profile)" = legacy ] || fail legacy_policy_profile
        ! plf_can_reload_hwc || fail supported_kernel_must_not_restart
        pass legacy_policy_profile_pre_HWC_injection_no_restart
        ;;
    *)
        [ "$(plf_profile)" = unsupported ] || fail unsupported_kernel_guard
        ! plf_can_reload_hwc || fail unsupported_kernel_must_not_restart
        pass unsupported_kernel_guard
        ;;
esac
