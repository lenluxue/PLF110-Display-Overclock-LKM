#!/system/bin/sh

MODDIR=${0%/*}
LOG=/data/adb/plf110_display_oc.log
STATE_DIR=/data/adb/plf110_display_oc
SMART_CONFIG_TARGET=/data/system/refresh_rate_config.xml
SMART_CONFIG_STATE="$STATE_DIR/refresh_config.state"
SMART_CONFIG_BACKUP="$STATE_DIR/refresh_rate_config.original.xml"
OEM_CONFIG_SOURCE=/my_product/etc/refresh_rate_config.xml
USER_OVERRIDE_TARGET=/data/system/refresh_rate_config_user_override.xml
USER_OVERRIDE_STATE="$STATE_DIR/refresh_rate_config_user_override.state"
USER_OVERRIDE_BACKUP="$STATE_DIR/refresh_rate_config_user_override.original.xml"
SETTINGS_STATE="$STATE_DIR/refresh_settings.original"

# Reuse the settings CLI/provider fallback used by service and WebUI.
[ -r "$MODDIR/display-compat.sh" ] && . "$MODDIR/display-compat.sh" || true

log_uninstall() {
    echo "[$(date '+%F %T')] uninstall: $*" >> "$LOG" 2>/dev/null
}

# A broken restore must keep the backups, so failures accumulate here instead
# of exiting early.
restore_failed=0

file_sha256() {
    [ -r "$1" ] || return 1
    sha256sum "$1" 2>/dev/null | awk '{print $1}'
}

restore_config() {
    restore_src=$1
    restore_dst=$2
    restore_label=$3

    [ -r "$restore_src" ] || return 1
    restore_tmp="$restore_dst.uninstall.$$"
    if ! cp -pf "$restore_src" "$restore_tmp" 2>/dev/null; then
        log_uninstall "$restore_label stage failed src=$restore_src"
        rm -f "$restore_tmp"
        return 1
    fi
    chown 1000:1000 "$restore_tmp" 2>/dev/null
    chmod 0600 "$restore_tmp" 2>/dev/null
    chcon u:object_r:system_data_file:s0 "$restore_tmp" 2>/dev/null || restorecon "$restore_tmp" 2>/dev/null
    if ! mv -f "$restore_tmp" "$restore_dst" 2>/dev/null; then
        log_uninstall "$restore_label publish failed dst=$restore_dst"
        rm -f "$restore_tmp"
        return 1
    fi
    if ! cmp -s "$restore_src" "$restore_dst" 2>/dev/null; then
        log_uninstall "$restore_label verification failed dst=$restore_dst"
        return 1
    fi
    log_uninstall "$restore_label restored dst=$restore_dst"
    return 0
}

# Backup integrity check: the sha256 recorded in the state file must match the
# actual backup.
verify_backup() {
    verify_state=$1
    verify_backup_file=$2
    verify_label=$3

    verify_want=$(sed -n 's/^backup_sha256=//p' "$verify_state" 2>/dev/null | head -n 1)
    if [ -z "$verify_want" ]; then
        log_uninstall "$verify_label backup has no recorded sha256; accepting legacy state"
        return 0
    fi
    verify_got=$(file_sha256 "$verify_backup_file")
    if [ "$verify_want" != "$verify_got" ]; then
        log_uninstall "$verify_label backup sha256 mismatch want=$verify_want got=${verify_got:-missing}"
        return 1
    fi
    return 0
}

# When a ROM update replaced the stock file after install, the old backup no
# longer applies.
check_oem_drift() {
    drift_state=$1
    drift_label=$2

    [ -r "$OEM_CONFIG_SOURCE" ] || {
        log_uninstall "$drift_label oem source missing; restoring recorded backup"
        return 0
    }
    drift_recorded=$(sed -n 's/^source_sha256=//p' "$drift_state" 2>/dev/null | head -n 1)
    [ -n "$drift_recorded" ] || return 0
    drift_current=$(file_sha256 "$OEM_CONFIG_SOURCE")
    if [ "$drift_recorded" != "$drift_current" ]; then
        log_uninstall "$drift_label oem config changed since install recorded=${drift_recorded} current=${drift_current:-missing}"
        log_uninstall "$drift_label keeping backup instead of restoring stale config"
        return 1
    fi
    return 0
}

if grep -q '^original=1$' "$SMART_CONFIG_STATE" 2>/dev/null && [ -r "$SMART_CONFIG_BACKUP" ]; then
    if ! verify_backup "$SMART_CONFIG_STATE" "$SMART_CONFIG_BACKUP" refresh_config; then
        restore_failed=1
    elif ! check_oem_drift "$SMART_CONFIG_STATE" refresh_config; then
        restore_failed=1
    elif ! restore_config "$SMART_CONFIG_BACKUP" "$SMART_CONFIG_TARGET" refresh_config; then
        restore_failed=1
    fi
elif grep -q '^original=0$' "$SMART_CONFIG_STATE" 2>/dev/null; then
    rm -f "$SMART_CONFIG_TARGET"
    log_uninstall "refresh_config removed (module created it)"
fi

if grep -q '^original=1$' "$USER_OVERRIDE_STATE" 2>/dev/null && [ -r "$USER_OVERRIDE_BACKUP" ]; then
    if ! verify_backup "$USER_OVERRIDE_STATE" "$USER_OVERRIDE_BACKUP" user_override; then
        restore_failed=1
    elif ! restore_config "$USER_OVERRIDE_BACKUP" "$USER_OVERRIDE_TARGET" user_override; then
        restore_failed=1
    fi
elif grep -q '^original=0$' "$USER_OVERRIDE_STATE" 2>/dev/null; then
    rm -f "$USER_OVERRIDE_TARGET"
    log_uninstall "user_override removed (module created it)"
fi

# Restore the global refresh ceiling the module wrote, otherwise the system
# stays pinned to 144 after uninstall.
restore_refresh_settings() {
    [ -r "$SETTINGS_STATE" ] || {
        log_uninstall "refresh settings backup absent; leaving settings untouched"
        return 0
    }
    saved_peak=$(sed -n 's/^peak=//p' "$SETTINGS_STATE" 2>/dev/null | head -n 1)
    saved_user=$(sed -n 's/^user=//p' "$SETTINGS_STATE" 2>/dev/null | head -n 1)
    case "$saved_peak" in
        ''|-)
            plf_setting_delete system peak_refresh_rate >/dev/null 2>&1
            log_uninstall "peak_refresh_rate cleared (absent before install)"
            ;;
        *)
            plf_setting_put system peak_refresh_rate "$saved_peak" >/dev/null 2>&1
            log_uninstall "peak_refresh_rate restored to $saved_peak"
            ;;
    esac
    case "$saved_user" in
        ''|-)
            plf_setting_delete secure user_refresh_rate >/dev/null 2>&1
            log_uninstall "user_refresh_rate cleared (absent before install)"
            ;;
        *)
            plf_setting_put secure user_refresh_rate "$saved_user" >/dev/null 2>&1
            log_uninstall "user_refresh_rate restored to $saved_user"
            ;;
    esac
    return 0
}

restore_refresh_settings

if [ "$restore_failed" -eq 0 ]; then
    rm -rf "$STATE_DIR"
else
    keep_dir="$STATE_DIR/uninstall-failed-$(date '+%Y%m%d-%H%M%S')"
    mkdir -p "$keep_dir" 2>/dev/null
    for keep_item in "$SMART_CONFIG_BACKUP" "$SMART_CONFIG_STATE" "$USER_OVERRIDE_BACKUP" "$USER_OVERRIDE_STATE" "$SETTINGS_STATE"; do
        [ -f "$keep_item" ] && cp -pf "$keep_item" "$keep_dir/" 2>/dev/null
    done
    log_uninstall "restore incomplete; backups preserved in $keep_dir"
fi

echo "PLF110_Display_OC: uninstall takes effect after reboot; installed hooks are pinned for this boot." \
    >> "$LOG" 2>/dev/null
