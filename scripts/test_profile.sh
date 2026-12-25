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

if [ "$(getprop ro.product.model)" = PLF110 ] &&
   [ "$(getprop ro.build.display.id)" = 'PLF110_17.0.1.200(CN01)' ] &&
   [ "$(uname -r)" = '6.1.172-android14-11-o-gf87ad508a2ff' ]; then
    [ "$(plf_profile)" = early200 ] || fail exact_200
    ! plf_can_reload_hwc || fail 200_must_not_restart
    pass 200_no_HWC_restart
else
    echo 'exact .200 device assertion skipped; run on PLF110_17.0.1.200(CN01) to verify'
fi
