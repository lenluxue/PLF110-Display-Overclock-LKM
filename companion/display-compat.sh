#!/system/bin/sh
# PLF110 / AA600 display compatibility helpers.
PLF_PARAMS=/sys/module/PLF110_Display_OC/parameters
PLF_DSI=/sys/class/drm/card0-DSI-1

plf_profile() {
    [ "$(getprop ro.product.model)" = PLF110 ] || { echo unsupported; return; }
    build=$(getprop ro.build.display.id)
    kernel=$(uname -r)
    case "$build:$kernel" in
        'PLF110_17.0.1.200(CN01):6.1.172-android14-11-o-gf87ad508a2ff') echo early200 ;;
        PLF110_17.0.1.200*|:*) echo unsupported ;;
        PLF110_*:*)
            case "${kernel%%-*}" in
                6.1.157|6.1.134|6.1.118|6.1.115) echo legacy ;;
                *) echo unsupported ;;
            esac ;;
        *) echo unsupported ;;
    esac
}

plf_before_composer() {
    [ ! -e "$MODDIR/disable" ] && [ ! -e "$MODDIR/remove" ] || return 1
    [ -z "$(getprop ro.boottime.vendor.hwcomposer-3-2)" ] &&
        [ -z "$(getprop ro.boottime.surfaceflinger)" ] || return 1
    for svc in vendor.hwcomposer-3-2 surfaceflinger; do
        case "$(getprop init.svc.$svc)" in ''|stopped) ;; *) return 1 ;; esac
    done
    [ "$(getprop sys.boot_completed)" != 1 ]
}

# Only called from blocking post-fs-data, never by the late service or UI.
plf_try_early200() {
    plf_before_composer || { echo 'early200: HWC/SF already started'; return 1; }
    [ "$(getprop ro.product.device)" = OP60F9L1 ] &&
        [ -d /sys/bus/mipi-dsi/drivers/aa600_p_3_a0025_vdo_panel/1420a000.dsi0.1 ] &&
        [ -w "$PLF_DSI/status" ] || {
        echo 'early200: AA600 connector not ready'; return 1;
    }
    # Before the first probe, DRM can report unknown on a bound DSI panel.
    case "$(cat "$PLF_DSI/status")" in connected|unknown) ;; *) return 1 ;; esac
    [ ! -d "${PLF_PARAMS%/*}" ] || { echo 'early200: already loaded, not touching'; return 1; }
    plf_before_composer && insmod "$MODDIR/PLF110_Display_OC.ko" || return 1
    [ -r "$PLF_PARAMS/status" ] || return 1
    status=$(cat "$PLF_PARAMS/status") || return 1
    case "$status" in
        'installed=0 captured=0 '*)
            # DRM detect asks fill_modes to enumerate, not force on/off.
            plf_before_composer && printf 'detect\n' > "$PLF_DSI/status" || return 1
            status=$(cat "$PLF_PARAMS/status") || return 1 ;;
    esac
    echo "early200: after probe $status"
    case " $status " in
        *' installed=0 captured=1 '*' modes=4 mtk_modes=4 '*' hopping=0 d_rate=0 '*' validation=0 '*' last_error=0 '*) ;;
        *) return 1 ;;
    esac
    plf_before_composer && printf '1\n' > "$PLF_PARAMS/enable" || return 1
    status=$(cat "$PLF_PARAMS/status") || return 1
    echo "early200: after enable $status"
    case " $status " in
        *' installed=1 captured=1 '*' modes=5 mtk_modes=5 '*' last_error=0 '*) return 0 ;;
        *) return 1 ;;
    esac
}

# Parse only actual mode records belonging to the internal 1080x2392 panel.
# Ignore saved mUserPreferredMode, requested rates and external displays.
plf_display_snapshot() {
    dumpsys -t 4 display 2>/dev/null | awk '
        /^[[:space:]]*DisplayDeviceInfo[{]/ {
            panel = ($0 ~ /type INTERNAL([, }]|$)/ && $0 ~ /uniqueId="local:/)
            next
        }
        panel && /^[[:space:]]*mActiveModeId=[0-9]+/ { split($1, p, "="); active=p[2] }
        panel && /^[[:space:]]*DisplayModeRecord[{]mMode=[{]/ {
            if ($0 !~ /width=1080, *height=2392,/) next
            if (!match($0, /fps=[0-9]+([.][0-9]+)?[, }]/)) next
            rate=substr($0, RSTART + 4, RLENGTH - 5)
            print rate
            if (match($0, /[{]id=[0-9]+,/)) byid[substr($0, RSTART+4, RLENGTH-5)]=rate
        }
        /^[[:space:]]*mDefaultRefreshRate: [0-9.]+$/ { def=$2 }
        /^[[:space:]]*mDefaultPeakRefreshRate: [0-9.]+$/ { peak=$2 }
        /PRIORITY_DEFAULT_REFRESH_RATE -> RenderVote/ && match($0, /mMaxRefreshRate=[0-9.]+/) {
            cap=substr($0, RSTART+length("mMaxRefreshRate="), RLENGTH-length("mMaxRefreshRate="))
        }
        END { printf "summary %s %s %s %s\n", def ? def : "-", peak ? peak : "-", cap ? cap : "-", (active in byid) ? byid[active] : "-" }'
}

plf_internal_rates() {
    plf_display_snapshot | sed '/^summary /d'
}

plf_read_display() {
    snapshot=$(plf_display_snapshot)
    internal_rates=$(printf '%s\n' "$snapshot" | sed '/^summary /d')
    # Only the numeric values extracted by awk enter the summary line.
    set -- $(printf '%s\n' "$snapshot" | sed -n 's/^summary //p')
    render_default=${1:--}
    render_peak=${2:--}
    render_vote=${3:--}
    active_hz=${4:--}
}

plf_has_144() {
    printf '%s\n' "$1" | awk '$1 >= 143.9 && $1 < 144.1 { found=1 } END { exit !found }'
}

plf_can_reload_hwc() {
    [ "$(plf_profile)" = legacy ] &&
        [ ! -e "$MODDIR/disable" ] && [ ! -e "$MODDIR/remove" ] &&
        [ "$(getprop sys.boot_completed)" = 1 ] &&
        [ "$(getprop init.svc.bootanim)" = stopped ] &&
        [ "$(getprop init.svc.vendor.hwcomposer-3-2)" = running ] &&
        pidof surfaceflinger >/dev/null 2>&1
}
