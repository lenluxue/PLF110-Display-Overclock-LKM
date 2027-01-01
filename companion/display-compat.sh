#!/system/bin/sh
# PLF110 / AA600 display compatibility helpers.
PLF_PARAMS=/sys/module/PLF110_Display_OC/parameters
PLF_DSI=/sys/class/drm/card0-DSI-1

plf_profile() {
    kernel=$(uname -r)
    # Every supported kernel uses the same early, pre-HWC injection route.
    # Routing is by kernel version only, never by spoofable build labels.
    case "${kernel%%-*}" in
        6.1.172|6.1.157|6.1.134) echo early ;;
        *) echo unsupported ;;
    esac
}

# Older ColorOS policy assets/workers are independent from the injection
# route. Keep them only on the two kernels that previously used that policy.
plf_has_legacy_policy() {
    kernel=$(uname -r)
    case "${kernel%%-*}" in
        6.1.157|6.1.134) return 0 ;;
        *) return 1 ;;
    esac
}

# ColorOS 17 can reject the `settings` CLI with "Failed transaction" while
# the settings ContentProvider remains usable. Keep the CLI as the primary
# path and fall back to `content` so refresh-rate read/write still works.
plf_setting_get() {
    setting_ns=$1
    setting_key=$2
    setting_out=$(content query --user 0 --uri "content://settings/$setting_ns" \
        --projection value --where "name='$setting_key'" 2>/dev/null) || setting_out=
    if [ -n "$setting_out" ]; then
        setting_out=$(printf '%s\n' "$setting_out" | sed -n 's/^Row: [0-9][0-9]* .*value=//p' | head -n 1)
        if [ -n "$setting_out" ]; then
            printf '%s\n' "$setting_out"
            return 0
        fi
    fi
    settings get "$setting_ns" "$setting_key" 2>/dev/null
}

plf_setting_put() {
    setting_ns=$1
    setting_key=$2
    setting_value=$3
    if content update --user 0 --uri "content://settings/$setting_ns" \
        --bind "name:s:$setting_key" --bind "value:s:$setting_value" \
        --where "name='$setting_key'" >/dev/null 2>&1; then
        setting_out=$(content query --user 0 --uri "content://settings/$setting_ns" \
            --projection value --where "name='$setting_key'" 2>/dev/null) || setting_out=
        [ -n "$setting_out" ] && return 0
    fi
    settings put "$setting_ns" "$setting_key" "$setting_value" >/dev/null 2>&1
}

plf_setting_delete() {
    setting_ns=$1
    setting_key=$2
    if content delete --user 0 --uri "content://settings/$setting_ns" \
        --where "name='$setting_key'" >/dev/null 2>&1; then
        return 0
    fi
    settings delete "$setting_ns" "$setting_key" >/dev/null 2>&1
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

plf_quarantine_active_asset() {
    asset=$1
    active="$MODDIR/$asset"
    inactive="$MODDIR/legacy-$asset"
    [ -e "$active" ] || [ -L "$active" ] || return 0
    if [ ! -e "$inactive" ] && [ ! -L "$inactive" ]; then
        mv "$active" "$inactive" || return 1
        return 0
    fi
    if [ -f "$active" ] && [ -f "$inactive" ] && cmp -s "$active" "$inactive"; then
        rm -f "$active"
        return $?
    fi
    migration_dir=/data/adb/plf110_display_oc/legacy-migration
    mkdir -p "$migration_dir" 2>/dev/null || return 1
    chmod 0700 "$migration_dir" 2>/dev/null
    migration_file="$migration_dir/${asset}.${BOOT_ID:-unknown}.$$"
    mv "$active" "$migration_file" || return 1
    chmod 0600 "$migration_file" 2>/dev/null
    return 0
}

plf_kernel_injection_ready() {
    [ -r "$PLF_PARAMS/status" ] || return 1
    status=$(cat "$PLF_PARAMS/status" 2>/dev/null) || return 1
    for field in 'installed=1' 'captured=1' 'modes=5' 'mtk_modes=5' 'last_error=0'; do
        case " $status " in *" $field "*) ;; *) return 1 ;; esac
    done
    return 0
}

# Only called from blocking post-fs-data, never by the late service or UI.
# Every supported kernel uses this one pre-HWC module injection attempt. The
# Policy compatibility is tracked separately by plf_has_legacy_policy(); the
# profile itself always describes the single early-injection route.
plf_try_early_injection() {
    profile=$(plf_profile)
    plf_before_composer || { echo "$profile: HWC/SF already started"; return 1; }
    [ -d /sys/bus/mipi-dsi/drivers/aa600_p_3_a0025_vdo_panel/1420a000.dsi0.1 ] &&
        [ -w "$PLF_DSI/status" ] || {
        echo "$profile: AA600 connector not ready"; return 1;
    }
    # Before the first probe, DRM can report unknown on a bound DSI panel.
    case "$(cat "$PLF_DSI/status")" in connected|unknown) ;; *) return 1 ;; esac
    [ ! -d "${PLF_PARAMS%/*}" ] || { echo 'early: already loaded, not touching'; return 1; }
    plf_before_composer && insmod "$MODDIR/PLF110_Display_OC.ko" || return 1
    [ -r "$PLF_PARAMS/status" ] || return 1
    status=$(cat "$PLF_PARAMS/status") || return 1
    case "$status" in
        'installed=0 captured=0 '*)
            # DRM detect asks fill_modes to enumerate, not force on/off.
            plf_before_composer && printf 'detect\n' > "$PLF_DSI/status" || return 1
            status=$(cat "$PLF_PARAMS/status") || return 1 ;;
    esac
    echo "$profile: after probe $status"
    case " $status " in
        *' installed=0 captured=1 '*' modes=4 mtk_modes=4 '*' hopping=0 d_rate=0 '*' validation=0 '*' last_error=0 '*) ;;
        *) return 1 ;;
    esac
    plf_before_composer && printf '1\n' > "$PLF_PARAMS/enable" || return 1
    status=$(cat "$PLF_PARAMS/status") || return 1
    echo "$profile: after enable $status"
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
    # HWC/SF restart is intentionally disabled for every profile. The module
    # is injected before the composer starts; a late restart can also restart
    # SurfaceFlinger and Zygote and is not a safe fallback.
    return 1
}
