#!/system/bin/sh

STATE_DIR=/data/adb/plf110_display_oc
MODDIR=${0%/*}/..
if [ ! -r "$MODDIR/display-compat.sh" ] && [ -r "$MODDIR/companion/display-compat.sh" ]; then
    MODDIR="$MODDIR/companion"
fi
. "$MODDIR/display-compat.sh" || exit 1
PROFILE=$(plf_profile)
LEGACY_POLICY=0
plf_has_legacy_policy && LEGACY_POLICY=1
BASE_TARGET=/data/system/refresh_rate_config.xml
POLICY_READER="$MODDIR/bin/plf110-policy-reader.dex"
OVERRIDE_TARGET=/data/system/refresh_rate_config_user_override.xml
MANAGED_FILE="$STATE_DIR/webui_app_rates.conf"
WEBUI_STATE="$STATE_DIR/webui_app_rates.state"
WEBUI_BACKUP="$STATE_DIR/refresh_rate_config_user_override.webui-backup.xml"
BRIGHTNESS_CONF="$MODDIR/brightness.conf"
BRIGHTNESS_STATUS="/sys/module/PLF110_Display_OC/parameters/brightness_sync_status"
KO_FILE="$MODDIR/PLF110_Display_OC.ko"
KO_CANDIDATE="$MODDIR/PLF110_Display_OC.ko.next"
KO_RELOAD_LOCK="$STATE_DIR/ko-reload.lock"
KO_RELOAD_FAILED="$STATE_DIR/ko-reload-failed"
KO_UPLOAD_DIR="$STATE_DIR/ko-upload"

fail() {
    echo "ERROR: $*" >&2
    exit 1
}

valid_package() {
    case "$1" in
        ''|*[!A-Za-z0-9_.]*) return 1 ;;
        [A-Za-z0-9_]* ) return 0 ;;
        *) return 1 ;;
    esac
}

validate_xml() {
    [ -r "$1" ] || return 1
    awk '
        /^[[:space:]]*<map>[[:space:]]*$/ { opened++ }
        /^[[:space:]]*<\/map>[[:space:]]*$/ { closed++ }
        /<string name=/ && $0 !~ /^[[:space:]]*<string name="[^"]+">[^<]*<\/string>[[:space:]]*$/ { malformed = 1 }
        END { exit !(opened == 1 && closed == 1 && !malformed) }
    ' "$1"
}

validate_managed_file() {
    [ -r "$MANAGED_FILE" ] || return 0
    awk -F= '
        NR == 1 && $0 == "# PLF110 WebUI app rates v1" { header = 1; next }
        NR == 1 { bad = 1 }
        /^#/ { next }
        NF != 2 { bad = 1; next }
        $1 !~ /^[A-Za-z0-9_][A-Za-z0-9_.]*$/ { bad = 1; next }
        $2 !~ /^(auto|60|90|120|144)$/ { bad = 1; next }
        seen[$1]++ { bad = 1 }
        END { exit !(header && !bad) }
    ' "$MANAGED_FILE"
}

capture_backup() {
    [ -f "$WEBUI_STATE" ] && return 0
    mkdir -p "$STATE_DIR" || return 1
    if [ -f "$OVERRIDE_TARGET" ]; then
        cp -p "$OVERRIDE_TARGET" "$WEBUI_BACKUP" || return 1
        printf 'original=1\n' > "$WEBUI_STATE" || return 1
    else
        printf 'original=0\n' > "$WEBUI_STATE" || return 1
    fi
    chmod 0600 "$WEBUI_STATE" 2>/dev/null
    [ -f "$WEBUI_BACKUP" ] && chmod 0600 "$WEBUI_BACKUP" 2>/dev/null
    return 0
}

install_override() {
    install_file=$1
    chown 1000:1000 "$install_file" 2>/dev/null
    chmod 0600 "$install_file" 2>/dev/null
    chcon u:object_r:system_data_file:s0 "$install_file" 2>/dev/null || restorecon "$install_file" 2>/dev/null
    mv -f "$install_file" "$OVERRIDE_TARGET"
}

apply_managed_overrides() {
    [ -f "$MANAGED_FILE" ] || return 0
    validate_managed_file || return 1

    if [ -f "$OVERRIDE_TARGET" ]; then
        validate_xml "$OVERRIDE_TARGET" || return 1
        cp -f "$OVERRIDE_TARGET" "$OVERRIDE_TARGET.webui.$$" || return 1
    else
        mkdir -p "${OVERRIDE_TARGET%/*}" || return 1
        printf '%s\n' "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>" '<map>' '</map>' > "$OVERRIDE_TARGET.webui.$$" || return 1
    fi

    staged="$OVERRIDE_TARGET.webui.$$.next"
    if ! awk -F= -v config_file="$MANAGED_FILE" '
        FILENAME == config_file {
            if ($0 ~ /^#/) next
            package = $1
            rate = $2
            if (!(package in rates)) order[++count] = package
            rates[package] = rate
            next
        }
        {
            line = $0
            if (line ~ /<string name="[^"]+">[^<]*<\/string>/) {
                package = line
                sub(/^.*<string name="/, "", package)
                sub(/".*$/, "", package)
                if (package in rates) {
                    if (!seen[package]++) {
                        if (rates[package] != "auto") {
                            indent = line
                            sub(/[^ \t].*$/, "", indent)
                            if (rates[package] == "60") id = 2
                            else if (rates[package] == "90") id = 1
                            else if (rates[package] == "120") id = 3
                            else if (rates[package] == "144") id = 4
                            print indent "<string name=\"" package "\">0-0-0-" id "</string>"
                        }
                    }
                    next
                }
            }
            if (line ~ /<\/map>/) {
                for (i = 1; i <= count; i++) {
                    package = order[i]
                    if (package in seen || rates[package] == "auto") continue
                    if (rates[package] == "60") id = 2
                    else if (rates[package] == "90") id = 1
                    else if (rates[package] == "120") id = 3
                    else if (rates[package] == "144") id = 4
                    print "    <string name=\"" package "\">0-0-0-" id "</string>"
                }
            }
            print line
        }
    ' "$MANAGED_FILE" "$OVERRIDE_TARGET.webui.$$" > "$staged"; then
        rm -f "$staged" "$OVERRIDE_TARGET.webui.$$"
        return 1
    fi
    rm -f "$OVERRIDE_TARGET.webui.$$"
    validate_xml "$staged" || {
        rm -f "$staged"
        return 1
    }
    if cmp -s "$staged" "$OVERRIDE_TARGET"; then
        rm -f "$staged"
        return 0
    fi
    install_override "$staged"
}

list_default_policy() {
    # File rules are a labelled fallback/reference, not a live FPS reading.
    if [ -r "$BASE_TARGET" ]; then
        awk -v requested_list="$*" '
            function attr(text, name, value) {
                if (!match(text, "(^|[[:space:]])" name "[[:space:]]*=[[:space:]]*\"[^\"]*\"")) return ""
                value = substr(text, RSTART, RLENGTH)
                sub(/^[^=]*=[[:space:]]*"/, "", value)
                sub(/"$/, "", value)
                return value
            }
            BEGIN {
                RS = "<"
                count = split(requested_list, names, /[[:space:]]+/)
                for (i = 1; i <= count; i++) if (names[i] != "") requested[names[i]] = 1
                filtered = (requested_list != "")
            }
            /^config[[:space:]]/ {
                rate = attr($0, "defaultRateId")
                if (rate ~ /^[0-9]+(-[0-9]+)+$/) print "BASE_GLOBAL\t-\t" rate
            }
            /^item[[:space:]]/ {
                package = attr($0, "package"); rate = attr($0, "rateId")
                activity = attr($0, "activity")
                if (package !~ /^[A-Za-z0-9_][A-Za-z0-9_.]*$/ || rate !~ /^[0-9]+(-[0-9]+)+$/) next
                if (filtered && !(package in requested)) next
                if (activity == "") print "BASE\t" package "\t" rate
                else print "ACTIVITY\t" package "\t" rate
            }
        ' "$BASE_TARGET"
    fi
    choice=$(plf_setting_get secure choice_mode_rate 2>/dev/null)
    case "$choice" in
        ''|*[!0-9]*) policy_mode=3 ;;
        *) if [ "$choice" -gt 120 ]; then policy_mode=8; else policy_mode=3; fi ;;
    esac
    printf 'INFO\tpolicy_mode=%s\n' "$policy_mode"
    classpath="$POLICY_READER"
    for jar in /system/framework/oplus-framework.jar /system_ext/framework/oplus-framework.jar; do
        [ -r "$jar" ] && classpath="$classpath:$jar"
    done
    if [ -r "$POLICY_READER" ] && command -v timeout >/dev/null 2>&1; then
        if result=$(CLASSPATH="$classpath" timeout 12 /system/bin/app_process /system/bin Plf110PolicyReader "$policy_mode" "$@" 2>/dev/null); then
            printf '%s\n' "$result"
            return 0
        fi
    fi
    printf 'INFO\tpolicy_backend=file\n'
}

device_info() {
    coloros=$(getprop ro.build.version.oplusrom 2>/dev/null)
    [ -n "$coloros" ] || coloros=$(getprop ro.oplus.rom.version 2>/dev/null)
    [ -n "$coloros" ] || coloros=unknown
    major=$(printf '%s' "$coloros" | sed -n 's/^[Vv]*\([0-9][0-9]*\).*/\1/p')
    [ -n "$major" ] || major=0
    # App-rate overrides live in the user override XML and take effect after a
    # full reboot. Keep editing enabled on every supported ColorOS release.
    readonly=1
    [ "$PROFILE" = early ] && readonly=0
    ko_loaded=0
    if [ -r "$PLF_PARAMS/status" ]; then
        ko_current_status=$(cat "$PLF_PARAMS/status" 2>/dev/null)
        ko_status_has "$ko_current_status" 'installed=1' &&
            ko_status_has "$ko_current_status" 'captured=1' &&
            ko_status_has "$ko_current_status" 'modes=5' && ko_loaded=1
    fi
    hot_reload_ko=0
    if [ "$LEGACY_POLICY" = 1 ] && [ "$ko_loaded" = 1 ] &&
        ko_file_usable "$KO_FILE" &&
        [ ! -e "$MODDIR/disable" ] && [ ! -e "$MODDIR/remove" ] &&
        { command -v settings >/dev/null 2>&1 || command -v content >/dev/null 2>&1; } &&
        command -v rmmod >/dev/null 2>&1 &&
        command -v insmod >/dev/null 2>&1; then
        hot_reload_ko=1
    fi
    ko_candidate=0
    ko_file_usable "$KO_CANDIDATE" && ko_candidate=1
    ko_reload_ready=0
    [ "$hot_reload_ko" = 1 ] && ko_reload_ready=1
    ko_reload_failed=0
    [ -f "$KO_RELOAD_FAILED" ] && ko_reload_failed=1
    printf 'coloros=%s\nmajor=%s\nreadonly=%s\nprofile=%s\nlegacy_policy=%s\nhot_reload_ko=%s\nko_candidate=%s\nko_reload_ready=%s\nko_reload_failed=%s\n' \
        "$coloros" "$major" "$readonly" "$PROFILE" "$LEGACY_POLICY" "$hot_reload_ko" "$ko_candidate" "$ko_reload_ready" "$ko_reload_failed"
}

ko_status_has() {
    case " $1 " in *" $2 "*) return 0 ;; *) return 1 ;; esac
}

ko_file_usable() {
    [ -f "$1" ] && [ -s "$1" ] && [ ! -L "$1" ]
}

ko_elf_is_aarch64() {
    [ -f "$1" ] && [ -s "$1" ] && [ ! -L "$1" ] || return 1
    ko_elf_header=$(od -An -tx1 -N20 "$1" 2>/dev/null | tr -d ' \n')
    case "$ko_elf_header" in 7f454c460201*) ;; *) return 1 ;; esac
    ko_elf_machine=$(od -An -tu2 -j18 -N2 "$1" 2>/dev/null | tr -d ' \n')
    [ "$ko_elf_machine" = 183 ] || return 1
    grep -a -q 'name=PLF110_Display_OC' "$1" 2>/dev/null
}

ko_wait_for_status() {
    wanted=$1
    tries=$2
    attempt=0
    while [ "$attempt" -lt "$tries" ]; do
        current=$(cat "$PLF_PARAMS/status" 2>/dev/null) || current=
        case "$wanted" in
            idle)
                if ko_status_has "$current" 'installed=1' &&
                    ko_status_has "$current" 'data_rate=1162' &&
                    ko_status_has "$current" 'hopping=0' &&
                    ko_status_has "$current" 'd_rate=0'; then return 0; fi ;;
            captured)
                if ko_status_has "$current" 'installed=0' &&
                    ko_status_has "$current" 'captured=1' &&
                    ko_status_has "$current" 'modes=4' &&
                    ko_status_has "$current" 'mtk_modes=4'; then return 0; fi ;;
            ready)
                if ko_status_has "$current" 'installed=1' &&
                    ko_status_has "$current" 'captured=1' &&
                    ko_status_has "$current" 'modes=5' &&
                    ko_status_has "$current" 'mtk_modes=5' &&
                    ko_status_has "$current" 'last_error=0'; then return 0; fi ;;
            *) return 2 ;;
        esac
        attempt=$((attempt + 1))
        sleep 1
    done
    return 1
}

ko_set_enable() {
    printf '%s\n' "$1" > "$PLF_PARAMS/enable"
}

ko_detect_panel() {
    [ -w "$PLF_DSI/status" ] || return 1
    printf 'detect\n' > "$PLF_DSI/status"
}

ko_restore_setting() {
    setting_ns=$1
    setting_key=$2
    setting_value=$3
    case "$setting_value" in
        ''|null) plf_setting_delete "$setting_ns" "$setting_key" ;;
        *[!0-9.]*) return 1 ;;
        *) plf_setting_put "$setting_ns" "$setting_key" "$setting_value" ;;
    esac
}

ko_save_failure() {
    printf 'reason=%s\nat=%s\n' "$1" "$(date '+%F %T')" > "$KO_RELOAD_FAILED" 2>/dev/null
    chmod 0600 "$KO_RELOAD_FAILED" 2>/dev/null
}

ko_acquire_lock() {
    mkdir -p "$STATE_DIR" || fail '无法创建 KO 热重载状态目录'
    chmod 0700 "$STATE_DIR" 2>/dev/null
    if [ -e "$KO_RELOAD_LOCK" ] || [ -L "$KO_RELOAD_LOCK" ]; then
        [ -d "$KO_RELOAD_LOCK" ] && [ ! -L "$KO_RELOAD_LOCK" ] || fail 'KO 热重载锁状态无效'
        lock_pid=$(sed -n 's/^pid=//p' "$KO_RELOAD_LOCK/owner" 2>/dev/null | head -n 1)
        lock_boot=$(sed -n 's/^boot_id=//p' "$KO_RELOAD_LOCK/owner" 2>/dev/null | head -n 1)
        current_boot=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)
        case "$lock_pid" in ''|*[!0-9]*) lock_pid= ;; esac
        if [ -n "$lock_pid" ] && [ "$lock_boot" = "$current_boot" ] && kill -0 "$lock_pid" 2>/dev/null; then
            fail '已有 KO 热重载正在执行'
        fi
        rm -rf "$KO_RELOAD_LOCK" || fail '无法清理过期的 KO 热重载锁'
    fi
    mkdir "$KO_RELOAD_LOCK" 2>/dev/null || fail '已有 KO 热重载正在执行'
    printf 'pid=%s\nboot_id=%s\n' "$$" "$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)" > "$KO_RELOAD_LOCK/owner"
    chmod 0700 "$KO_RELOAD_LOCK" 2>/dev/null
}

ko_reload_cleanup() {
    code=$1
    trap - 0 HUP INT TERM
    recovery_ok=1
    if [ "$ko_reload_complete" != 1 ]; then
        if [ "$ko_swapped" = 1 ] && [ -n "$ko_backup" ] && [ -f "$ko_backup" ]; then
            if [ -d "${PLF_PARAMS%/*}" ]; then
                ko_set_enable 0 >/dev/null 2>&1 || recovery_ok=0
                if [ "$recovery_ok" = 1 ]; then
                    rmmod PLF110_Display_OC >/dev/null 2>&1 || recovery_ok=0
                fi
            fi
            if [ "$recovery_ok" = 1 ]; then
                cp -p "$ko_backup" "$KO_FILE" || recovery_ok=0
                chmod 0644 "$KO_FILE" 2>/dev/null
            fi
            if [ "$recovery_ok" = 1 ]; then
                insmod "$KO_FILE" >/dev/null 2>&1 || recovery_ok=0
            fi
            if [ "$recovery_ok" = 1 ]; then
                ko_detect_panel >/dev/null 2>&1 || recovery_ok=0
            fi
            if [ "$recovery_ok" = 1 ]; then
                ko_wait_for_status captured 10 >/dev/null 2>&1 || recovery_ok=0
            fi
            if [ "$recovery_ok" = 1 ]; then
                ko_set_enable 1 >/dev/null 2>&1 || recovery_ok=0
            fi
            if [ "$recovery_ok" = 1 ]; then
                ko_wait_for_status ready 10 >/dev/null 2>&1 || recovery_ok=0
            fi
        elif [ "$ko_removed" = 1 ]; then
            insmod "$KO_FILE" >/dev/null 2>&1 || recovery_ok=0
            if [ "$recovery_ok" = 1 ]; then
                ko_detect_panel >/dev/null 2>&1 || recovery_ok=0
            fi
            if [ "$recovery_ok" = 1 ]; then
                ko_wait_for_status captured 10 >/dev/null 2>&1 || recovery_ok=0
            fi
            if [ "$recovery_ok" = 1 ]; then
                ko_set_enable 1 >/dev/null 2>&1 || recovery_ok=0
            fi
            if [ "$recovery_ok" = 1 ]; then
                ko_wait_for_status ready 10 >/dev/null 2>&1 || recovery_ok=0
            fi
        elif [ "$ko_disable_attempted" = 1 ]; then
            ko_set_enable 1 >/dev/null 2>&1 || recovery_ok=0
            if [ "$recovery_ok" = 1 ]; then
                ko_wait_for_status ready 10 >/dev/null 2>&1 || recovery_ok=0
            fi
        fi
    fi
    if [ "$recovery_ok" != 1 ]; then
        ko_save_failure 'module-recovery-failed'
        plf_setting_put system peak_refresh_rate 120.0 >/dev/null 2>&1
        plf_setting_put secure user_refresh_rate 120 >/dev/null 2>&1
        code=1
    else
        if [ "$ko_settings_changed" = 1 ]; then
            if ! ko_restore_setting system peak_refresh_rate "$ko_saved_peak" ||
                ! ko_restore_setting secure user_refresh_rate "$ko_saved_user"; then
                ko_save_failure 'settings-restore-failed'
                plf_setting_put system peak_refresh_rate 120.0 >/dev/null 2>&1
                plf_setting_put secure user_refresh_rate 120 >/dev/null 2>&1
                code=1
            fi
        fi
        if [ "$ko_reload_complete" = 1 ]; then
            rm -f "$KO_RELOAD_FAILED"
            rm -f "$KO_CANDIDATE"
        elif [ "$ko_lock_acquired" = 1 ]; then
            ko_save_failure 'reload-failed'
        fi
    fi
    if [ "$recovery_ok" = 1 ]; then
        [ -z "$ko_backup" ] || rm -f "$ko_backup"
    fi
    [ -z "$ko_candidate_temp" ] || rm -f "$ko_candidate_temp"
    [ "$ko_lock_acquired" = 1 ] && rm -rf "$KO_RELOAD_LOCK"
    exit "$code"
}

reload_ko() {
    device_info >/dev/null
    [ "$hot_reload_ko" = 1 ] || fail '当前不满足 KO 热重载条件'
    [ -r "$PLF_PARAMS/status" ] || fail '运行中的 KO 状态不可读'

    ko_reload_candidate=0
    if [ -e "$KO_CANDIDATE" ] || [ -L "$KO_CANDIDATE" ]; then
        ko_reload_candidate=1
        ko_elf_is_aarch64 "$KO_CANDIDATE" || fail '测试 KO 不是有效的 AArch64 PLF110 模块'
    else
        ko_elf_is_aarch64 "$KO_FILE" || fail '当前 KO 文件无效'
    fi

    ko_saved_peak=$(plf_setting_get system peak_refresh_rate 2>/dev/null) || ko_saved_peak=null
    ko_saved_user=$(plf_setting_get secure user_refresh_rate 2>/dev/null) || ko_saved_user=null
    case "$ko_saved_peak" in ''|null) ko_saved_peak=null ;; *[!0-9.]*) fail '当前 peak_refresh_rate 值无法安全恢复' ;; esac
    case "$ko_saved_user" in ''|null) ko_saved_user=null ;; *[!0-9]*) fail '当前 user_refresh_rate 值无法安全恢复' ;; esac

    ko_reload_complete=0
    ko_disable_attempted=0
    ko_removed=0
    ko_swapped=0
    ko_settings_changed=0
    ko_lock_acquired=0
    ko_backup=
    ko_candidate_temp=
    trap 'ko_reload_cleanup $?' 0
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 143' TERM

    ko_acquire_lock
    ko_lock_acquired=1
    if [ "$ko_reload_candidate" = 1 ]; then
        ko_backup="$STATE_DIR/PLF110_Display_OC.ko.reload-backup.$$"
        cp -p "$KO_FILE" "$ko_backup" || fail '无法备份当前 KO'
        chmod 0600 "$ko_backup" 2>/dev/null
        ko_candidate_temp="$KO_FILE.reload.$$"
        cp "$KO_CANDIDATE" "$ko_candidate_temp" || fail '无法准备测试 KO'
        chmod 0644 "$ko_candidate_temp" 2>/dev/null
    fi

    echo "[$(date '+%F %T')] WebUI KO reload started candidate=$ko_reload_candidate"
    ko_settings_changed=1
    plf_setting_put system peak_refresh_rate 120.0 >/dev/null 2>&1 || fail '无法临时设置 120Hz 全局上限'
    plf_setting_put secure user_refresh_rate 120 >/dev/null 2>&1 || fail '无法临时设置 120Hz 用户档位'
    ko_wait_for_status idle 20 || fail '尚未确认 DSI 已回到 stock 120Hz，未卸载 KO'

    ko_disable_attempted=1
    ko_set_enable 0 || fail 'KO 拒绝停用 hooks；未卸载'
    status=$(cat "$PLF_PARAMS/status" 2>/dev/null) || fail '停用 hooks 后无法读取 KO 状态'
    ko_status_has "$status" 'installed=0' &&
        ko_status_has "$status" 'data_rate=1162' &&
        ko_status_has "$status" 'hopping=0' &&
        ko_status_has "$status" 'd_rate=0' || fail 'KO 未确认回到 stock link；拒绝 rmmod'

    if rmmod PLF110_Display_OC >/dev/null 2>&1; then
        ko_removed=1
    else
        if [ -d "${PLF_PARAMS%/*}" ]; then ko_removed=0; else ko_removed=1; fi
        fail 'rmmod 失败；正在恢复 KO'
    fi
    if [ -d "${PLF_PARAMS%/*}" ]; then
        ko_removed=0
        fail 'rmmod 返回成功但模块仍存在；正在恢复 KO'
    fi
    if [ "$ko_reload_candidate" = 1 ]; then
        mv -f "$ko_candidate_temp" "$KO_FILE" || fail '无法安装测试 KO；正在恢复旧 KO'
        ko_candidate_temp=
        ko_swapped=1
    fi
    insmod "$KO_FILE" || fail 'insmod 失败；正在恢复旧 KO'
    ko_removed=0
    ko_detect_panel || fail '新 KO 已加载但 DSI detect 失败；正在恢复'
    ko_wait_for_status captured 10 || fail '新 KO 未重新捕获 AA600 panel；正在恢复'
    ko_set_enable 1 || fail '新 KO 未能启用 hooks；正在恢复'
    ko_wait_for_status ready 10 || fail '新 KO 未通过五档验证；正在恢复'
    ko_reload_complete=1
    echo "[$(date '+%F %T')] WebUI KO reload verified status=$(cat "$PLF_PARAMS/status" 2>/dev/null)"
    printf 'OK\tKO 已热重载并通过五档验证\n'
}

ko_upload_begin() {
    device_info >/dev/null
    [ "$hot_reload_ko" = 1 ] || fail '当前不满足 KO 热重载条件'
    [ "$#" -eq 2 ] || fail '参数无效'
    upload_size=$1
    upload_chunks=$2
    case "$upload_size" in ''|*[!0-9]*) fail '文件大小无效' ;; esac
    case "$upload_chunks" in ''|*[!0-9]*) fail '分块数量无效' ;; esac
    [ "$upload_size" -ge 4096 ] && [ "$upload_size" -le 2097152 ] || fail 'KO 文件须为 4 KiB–2 MiB'
    [ "$upload_chunks" -ge 1 ] && [ "$upload_chunks" -le 128 ] || fail 'KO 分块数量无效'
    expected_chunks=$(((upload_size + 16383) / 16384))
    [ "$upload_chunks" -eq "$expected_chunks" ] || fail 'KO 分块数量与文件大小不符'
    [ ! -e "$KO_RELOAD_LOCK" ] && [ ! -L "$KO_RELOAD_LOCK" ] || fail 'KO 热重载正在执行'
    mkdir -p "$STATE_DIR" || fail '无法创建 KO 暂存目录'
    chmod 0700 "$STATE_DIR" 2>/dev/null
    rm -rf "$KO_UPLOAD_DIR"
    mkdir "$KO_UPLOAD_DIR" || fail '无法初始化 KO 暂存目录'
    chmod 0700 "$KO_UPLOAD_DIR" 2>/dev/null
    printf 'size=%s\nchunks=%s\nnext=0\n' "$upload_size" "$upload_chunks" > "$KO_UPLOAD_DIR/meta"
    chmod 0600 "$KO_UPLOAD_DIR/meta"
    echo 'OK\tKO 上传已开始'
}

ko_upload_chunk() {
    [ "$LEGACY_POLICY" = 1 ] || fail '当前内核策略不支持暂存 KO'
    [ ! -e "$MODDIR/disable" ] && [ ! -e "$MODDIR/remove" ] || fail '模块已停用'
    [ ! -e "$KO_RELOAD_LOCK" ] && [ ! -L "$KO_RELOAD_LOCK" ] || fail 'KO 热重载正在执行'
    [ "$#" -eq 2 ] || fail '参数无效'
    upload_index=$1
    upload_data=$2
    case "$upload_index" in ''|*[!0-9]*) fail 'KO 分块序号无效' ;; esac
    case "$upload_data" in ''|*[!A-Za-z0-9+/=]*) fail 'KO 分块不是有效 base64' ;; esac
    [ -d "$KO_UPLOAD_DIR" ] && [ ! -L "$KO_UPLOAD_DIR" ] && [ -f "$KO_UPLOAD_DIR/meta" ] || fail 'KO 上传尚未开始'
    upload_size=$(sed -n 's/^size=//p' "$KO_UPLOAD_DIR/meta" | head -n 1)
    upload_chunks=$(sed -n 's/^chunks=//p' "$KO_UPLOAD_DIR/meta" | head -n 1)
    upload_next=$(sed -n 's/^next=//p' "$KO_UPLOAD_DIR/meta" | head -n 1)
    case "$upload_size:$upload_chunks:$upload_next" in *[!0-9:]*) fail 'KO 上传状态损坏' ;; esac
    [ "$upload_index" -eq "$upload_next" ] && [ "$upload_index" -lt "$upload_chunks" ] || fail 'KO 分块顺序错误'
    [ "${#upload_data}" -le 22000 ] || fail 'KO 分块过大'
    chunk_file="$KO_UPLOAD_DIR/chunk.$upload_index"
    printf '%s' "$upload_data" | base64 -d > "$chunk_file" || fail 'KO 分块解码失败'
    decoded_size=$(wc -c < "$chunk_file" | tr -d ' ')
    [ "$decoded_size" -le 16384 ] || fail '解码后的 KO 分块过大'
    [ "$decoded_size" -eq 16384 ] || [ "$upload_index" -eq $((upload_chunks - 1)) ] || fail 'KO 中间分块长度错误'
    actual_size=0
    for uploaded_chunk in "$KO_UPLOAD_DIR"/chunk.*; do
        [ -f "$uploaded_chunk" ] || continue
        uploaded_size=$(wc -c < "$uploaded_chunk" | tr -d ' ')
        actual_size=$((actual_size + uploaded_size))
    done
    [ "$actual_size" -le "$upload_size" ] || fail 'KO 分块总大小超过声明值'
    printf 'size=%s\nchunks=%s\nnext=%s\n' "$upload_size" "$upload_chunks" "$((upload_next + 1))" > "$KO_UPLOAD_DIR/meta.next"
    mv "$KO_UPLOAD_DIR/meta.next" "$KO_UPLOAD_DIR/meta"
    echo "OK\tKO 分块 $((upload_index + 1))/$upload_chunks"
}

ko_upload_finish() {
    [ "$LEGACY_POLICY" = 1 ] || fail '当前内核策略不支持暂存 KO'
    [ ! -e "$MODDIR/disable" ] && [ ! -e "$MODDIR/remove" ] || fail '模块已停用'
    [ ! -e "$KO_RELOAD_LOCK" ] && [ ! -L "$KO_RELOAD_LOCK" ] || fail 'KO 热重载正在执行'
    [ "$#" -eq 0 ] || fail '参数无效'
    [ -d "$KO_UPLOAD_DIR" ] && [ ! -L "$KO_UPLOAD_DIR" ] && [ -f "$KO_UPLOAD_DIR/meta" ] || fail 'KO 上传尚未开始'
    upload_size=$(sed -n 's/^size=//p' "$KO_UPLOAD_DIR/meta" | head -n 1)
    upload_chunks=$(sed -n 's/^chunks=//p' "$KO_UPLOAD_DIR/meta" | head -n 1)
    upload_next=$(sed -n 's/^next=//p' "$KO_UPLOAD_DIR/meta" | head -n 1)
    case "$upload_size:$upload_chunks:$upload_next" in *[!0-9:]*) fail 'KO 上传状态损坏' ;; esac
    [ "$upload_size" -ge 4096 ] && [ "$upload_size" -le 2097152 ] || fail 'KO 文件大小无效'
    [ "$upload_chunks" -ge 1 ] && [ "$upload_chunks" -le 128 ] || fail 'KO 分块数量无效'
    expected_chunks=$(((upload_size + 16383) / 16384))
    [ "$upload_chunks" -eq "$expected_chunks" ] || fail 'KO 分块数量与文件大小不符'
    [ "$upload_next" -eq "$upload_chunks" ] || fail 'KO 分块尚未全部上传'
    candidate_tmp="$MODDIR/PLF110_Display_OC.ko.upload.$$"
    rm -f "$candidate_tmp"
    i=0
    while [ "$i" -lt "$upload_chunks" ]; do
        chunk_file="$KO_UPLOAD_DIR/chunk.$i"
        [ -f "$chunk_file" ] && [ ! -L "$chunk_file" ] || { rm -f "$candidate_tmp"; fail 'KO 分块缺失'; }
        cat "$chunk_file" >> "$candidate_tmp" || { rm -f "$candidate_tmp"; fail 'KO 文件拼接失败'; }
        i=$((i + 1))
    done
    [ "$(wc -c < "$candidate_tmp" | tr -d ' ')" -eq "$upload_size" ] || { rm -f "$candidate_tmp"; fail 'KO 文件长度与声明值不符'; }
    ko_elf_is_aarch64 "$candidate_tmp" || { rm -f "$candidate_tmp"; fail 'KO 不是有效的 AArch64 PLF110 模块'; }
    actual_sha=$(sha256sum "$candidate_tmp" | awk '{print $1}')
    chmod 0644 "$candidate_tmp" 2>/dev/null
    [ ! -d "$KO_CANDIDATE" ] || { rm -f "$candidate_tmp"; fail '测试 KO 路径是目录'; }
    rm -f "$KO_CANDIDATE"
    mv -f "$candidate_tmp" "$KO_CANDIDATE" || { rm -f "$candidate_tmp"; fail '无法安装测试 KO'; }
    rm -rf "$KO_UPLOAD_DIR"
    echo "OK\t测试 KO 已暂存 SHA-256=$actual_sha"
}

list_config() {
    for requested in "$@"; do valid_package "$requested" || fail "应用包名无效"; done
    if [ -f "$OVERRIDE_TARGET" ]; then
        printf 'INFO\txml=1\n'
        awk '
            /<string name="[A-Za-z0-9_.][A-Za-z0-9_.]*">[0-9]+-[0-9]+-[0-9]+-[0-9]+<\/string>/ {
                line = $0
                sub(/^.*<string name="/, "", line)
                package = line
                sub(/">.*$/, "", package)
                sub(/^.*">/, "", line)
                sub(/<\/string>.*/, "", line)
                split(line, ids, "-")
                printf "XML\t%s\t%s\n", package, ids[4]
            }
        ' "$OVERRIDE_TARGET"
    else
        printf 'INFO\txml=0\n'
    fi
    if [ -f "$WEBUI_STATE" ]; then
        printf 'INFO\tbackup=1\n'
    else
        printf 'INFO\tbackup=0\n'
    fi
    if [ -f "$MANAGED_FILE" ]; then
        validate_managed_file || fail "保存的策略文件校验失败"
        awk -F= 'NR == 1 { next } /^#/ { next } NF == 2 { print "MANAGED\t" $1 "\t" $2 }' "$MANAGED_FILE"
    fi
    list_default_policy "$@"
}

set_config() {
    package=$1
    rate=$2
    valid_package "$package" || fail "应用包名无效"
    case "$rate" in
        auto|60|90|120|144) ;;
        *) fail "刷新率选项无效" ;;
    esac
    capture_backup || fail "无法创建修改前备份"
    validate_managed_file || fail "保存的策略文件校验失败"

    next="$MANAGED_FILE.tmp.$$"
    previous="$MANAGED_FILE.previous.$$"
    had_previous=0
    if [ -f "$MANAGED_FILE" ]; then
        cp -p "$MANAGED_FILE" "$previous" || fail "无法暂存旧策略"
        had_previous=1
    fi
    {
        printf '%s\n' '# PLF110 WebUI app rates v1'
        if [ -f "$MANAGED_FILE" ]; then
            awk -F= -v wanted="$package" -v value="$rate" '
                NR == 1 { next }
                /^#/ { next }
                $1 == wanted {
                    if (!replaced++) print wanted "=" value
                    next
                }
                NF == 2 { print $1 "=" $2 }
                END { if (!replaced) print wanted "=" value }
            ' "$MANAGED_FILE"
        else
            printf '%s=%s\n' "$package" "$rate"
        fi
    } > "$next" || fail "无法写入策略文件"
    chmod 0600 "$next" 2>/dev/null
    mv -f "$next" "$MANAGED_FILE" || fail "无法安装策略文件"
    if ! apply_managed_overrides; then
        if [ "$had_previous" = 1 ]; then
            mv -f "$previous" "$MANAGED_FILE"
        else
            rm -f "$previous" "$MANAGED_FILE"
        fi
        fail "应用覆盖 XML 校验失败，策略未保存"
    fi
    rm -f "$previous"
    printf 'OK\t已保存\n'
}

restore_config() {
    [ -f "$WEBUI_STATE" ] || fail "没有可恢复的 WebUI 备份"
    original=$(sed -n 's/^original=//p' "$WEBUI_STATE" | head -n 1)
    case "$original" in
        1)
            [ -r "$WEBUI_BACKUP" ] || fail "找不到修改前备份"
            restore_tmp="$OVERRIDE_TARGET.webui-restore.$$"
            cp -p "$WEBUI_BACKUP" "$restore_tmp" || fail "无法暂存备份"
            install_override "$restore_tmp"
            ;;
        0)
            rm -f "$OVERRIDE_TARGET"
            ;;
        *) fail "备份状态无效" ;;
    esac
    rm -f "$MANAGED_FILE"
    printf 'OK\t已恢复\n'
}

# ---- 亮度补偿（brightness.conf） ---------------------------------------------
# 校验规则与内核 src/brightness_gain.h / src/brightness_config.h 完全一致：
# plf_parse_gain：整数位 1..5、可选单个小数位、定点值 700..1000（即 70.0..100.0）；
# plf_parse_curve：pivot 整数 3..3514、low/mid/high 同 gain 且 low<=mid<=high、
# 可选 low_extra∈{0,1}:high_extra（整数位 1..2、可选 1 位小数、定点 <=50，即 0..5.0）。
# 用 awk 全程按 ×10 定点整数比较，不依赖浮点。

bright_valid_conf() {
    [ -r "$BRIGHTNESS_CONF" ] || return 1
    # 内核 plf_parse_brightness_config：长度 1..511 字节（>=512 拒绝）
    size=$(wc -c < "$BRIGHTNESS_CONF" 2>/dev/null)
    case "$size" in ''|*[!0-9]*) return 1 ;; esac
    [ "$size" -ge 1 ] && [ "$size" -lt 512 ] || return 1
    awk '
        /^[ \t\r]*#/ { next }
        /^[ \t\r]*$/ { next }
        {
            # 与内核一致：整行 trim 后按第一个 "=" 切 key/value，再各自 trim
            line = $0
            pos = index(line, "=")
            if (pos == 0) { bad = 1; next }
            key = substr(line, 1, pos - 1)
            val = substr(line, pos + 1)
            sub(/^[ \t\r]+/, "", key); sub(/[ \t\r]+$/, "", key)
            sub(/^[ \t\r]+/, "", val); sub(/[ \t\r]+$/, "", val)
        }
        key == "gain" {
            if (seen_gain++) bad = 1
            else if (!val_bad(val, 5) && value_of(val) >= 700 && value_of(val) <= 1000) have_gain = 1
            next
        }
        key == "sync" {
            if (seen_sync++) bad = 1
            else if (val == "0" || val == "1") have_sync = 1
            next
        }
        key == "curve" {
            if (seen_curve++) bad = 1
            else if (curve_ok(val)) have_curve = 1
            next
        }
        { bad = 1 }
        function val_bad(v, maxd,  i, d) {
            d = 0
            for (i = 1; i <= length(v); i++) {
                c = substr(v, i, 1)
                if (c == ".") { d++; if (d > 1) return 1; continue }
                if (c !~ /[0-9]/) return 1
            }
            if (d == 1 && v !~ /^[0-9]+[.][0-9]$/) return 1
            sub(/[.][0-9]$/, "", v)
            return length(v) < 1 || length(v) > maxd
        }
        function value_of(v,  whole, units) {
            whole = v
            units = 0
            if (v ~ /[.]/) {
                sub(/[.].*$/, "", whole)
                units = substr(v, index(v, ".") + 1, 1) + 0
            }
            return whole * 10 + units
        }
        function curve_ok(v,  p, rest, low, mid, high, ext, f, w, wd, e, ed) {
            if (v == "0") return 1
            if (v !~ /^1:/) return 0
            rest = substr(v, 3)
            if (index(rest, ":") == 0) return 0
            p = substr(rest, 1, index(rest, ":") - 1)
            rest = substr(rest, index(rest, ":") + 1)
            if (p !~ /^[0-9]+$/ || p + 0 < 3 || p + 0 > 3514) return 0
            # 切出 low/mid/high 三段 gain
            if (index(rest, ":") == 0) return 0
            low = substr(rest, 1, index(rest, ":") - 1)
            rest = substr(rest, index(rest, ":") + 1)
            if (index(rest, ":") == 0) return 0
            mid = substr(rest, 1, index(rest, ":") - 1)
            rest = substr(rest, index(rest, ":") + 1)
            if (val_bad(low, 5) || val_bad(mid, 5) || value_of(low) < 700 || value_of(low) > 1000 || value_of(mid) < 700 || value_of(mid) > 1000) return 0
            if (index(rest, ":") != 0) {
                high = substr(rest, 1, index(rest, ":") - 1)
                rest = substr(rest, index(rest, ":") + 1)
                # 可选尾段 low_extra:high_extra
                if (rest !~ /^[01]:/) return 0
                ext = substr(rest, 3)
                if (ext ~ /^[0-9]+[.][0-9]$/) {
                    wd = substr(ext, 1, length(ext) - 2)
                    ed = substr(ext, length(ext), 1)
                } else if (ext ~ /^[0-9]+$/) {
                    wd = ext; ed = 0
                } else return 0
                w = wd + 0
                if (length(wd) < 1 || length(wd) > 2) return 0
                if (w * 10 + (ed + 0) > 50) return 0
            } else {
                high = rest
            }
            if (val_bad(high, 5) || value_of(high) < 700 || value_of(high) > 1000) return 0
            return value_of(low) <= value_of(mid) && value_of(mid) <= value_of(high)
        }
        END { exit !(have_gain && have_sync && have_curve && !bad) }
    ' "$BRIGHTNESS_CONF"
}

brightness_get() {
    # 只读：失败不退出非零，字段给 -
    gain=-
    sync=-
    curve=-
    if [ -r "$BRIGHTNESS_CONF" ]; then
        gain=$(sed -n 's/^gain=//p' "$BRIGHTNESS_CONF" 2>/dev/null | head -n 1)
        sync=$(sed -n 's/^sync=//p' "$BRIGHTNESS_CONF" 2>/dev/null | head -n 1)
        curve=$(sed -n 's/^curve=//p' "$BRIGHTNESS_CONF" 2>/dev/null | head -n 1)
    fi
    [ -n "$gain" ] || gain=-
    [ -n "$sync" ] || sync=-
    [ -n "$curve" ] || curve=-
    worker=0
    [ -n "$(pidof plf110-brightness-comp 2>/dev/null)" ] && worker=1
    live=0
    gain_scale=-
    if [ -r "$BRIGHTNESS_STATUS" ]; then
        # 内核节点为 "k=v k=v" 单行，与 action.sh 同样的字段提取方式
        status_line=$(cat "$BRIGHTNESS_STATUS" 2>/dev/null)
        enabled=$(printf '%s' "$status_line" | tr ' ' '\n' | sed -n 's/^enabled=//p' | head -n 1)
        live_v=$(printf '%s' "$status_line" | tr ' ' '\n' | sed -n 's/^live=//p' | head -n 1)
        gain_scale=$(printf '%s' "$status_line" | tr ' ' '\n' | sed -n 's/^gain_scale=//p' | head -n 1)
        [ -n "$gain_scale" ] || gain_scale=-
        [ "$enabled" = "1" ] && [ "$live_v" = "1" ] && live=1
    fi
    valid=0
    bright_valid_conf && valid=1
    printf 'gain=%s\nsync=%s\ncurve=%s\nworker=%s\nlive=%s\ngain_scale=%s\nvalid=%s\n' \
        "$gain" "$sync" "$curve" "$worker" "$live" "$gain_scale" "$valid"
}

brightness_set() {
    gain_v=$1
    sync_v=$2
    curve_v=$3
    # 复刻内核校验；合法后原样写入 $BRIGHTNESS_CONF（worker 每秒热读，不杀进程）
    bright_valid_values "$gain_v" "$sync_v" "$curve_v" || fail "亮度参数无效"
    [ -d "$MODDIR" ] || fail "模块目录不存在"
    tmp="$BRIGHTNESS_CONF.tmp.$$"
    {
        printf '%s\n' '# PLF110 brightness configuration'
        printf '%s\n' '# Generated by WebUI; hot-reloaded by plf110-brightness-comp every 1s.'
        printf '%s\n' '# gain: 70..100 step 0.1; sync: 0/1; curve: 0 or pivot:low:mid:high[:lowExtra:highExtra]'
        printf 'gain=%s\nsync=%s\ncurve=%s\n' "$gain_v" "$sync_v" "$curve_v"
    } > "$tmp" || fail "无法写入亮度配置文件"
    chmod 0644 "$tmp" 2>/dev/null
    mv -f "$tmp" "$BRIGHTNESS_CONF" || fail "无法安装亮度配置文件"
    printf 'OK\t已保存\n'
}

bright_valid_values() {
    awk -v gain="$1" -v sync="$2" -v curve="$3" '
        function val_bad(v, maxd,  i, d, c) {
            d = 0
            for (i = 1; i <= length(v); i++) {
                c = substr(v, i, 1)
                if (c == ".") { d++; if (d > 1) return 1; continue }
                if (c !~ /[0-9]/) return 1
            }
            if (d == 1 && v !~ /^[0-9]+[.][0-9]$/) return 1
            sub(/[.][0-9]$/, "", v)
            return length(v) < 1 || length(v) > maxd
        }
        function value_of(v,  whole, units) {
            whole = v
            units = 0
            if (v ~ /[.]/) {
                sub(/[.].*$/, "", whole)
                units = substr(v, index(v, ".") + 1, 1) + 0
            }
            return whole * 10 + units
        }
        function curve_ok(v,  p, rest, low, mid, high, ext, w, wd, ed) {
            if (v == "0") return 1
            if (v !~ /^1:/) return 0
            rest = substr(v, 3)
            if (index(rest, ":") == 0) return 0
            p = substr(rest, 1, index(rest, ":") - 1)
            rest = substr(rest, index(rest, ":") + 1)
            if (p !~ /^[0-9]+$/ || p + 0 < 3 || p + 0 > 3514) return 0
            # 切出 low/mid/high 三段 gain
            if (index(rest, ":") == 0) return 0
            low = substr(rest, 1, index(rest, ":") - 1)
            rest = substr(rest, index(rest, ":") + 1)
            if (index(rest, ":") == 0) return 0
            mid = substr(rest, 1, index(rest, ":") - 1)
            rest = substr(rest, index(rest, ":") + 1)
            if (val_bad(low, 5) || val_bad(mid, 5) || value_of(low) < 700 || value_of(low) > 1000 || value_of(mid) < 700 || value_of(mid) > 1000) return 0
            if (index(rest, ":") != 0) {
                high = substr(rest, 1, index(rest, ":") - 1)
                rest = substr(rest, index(rest, ":") + 1)
                # 可选尾段 low_extra:high_extra
                if (rest !~ /^[01]:/) return 0
                ext = substr(rest, 3)
                if (ext ~ /^[0-9]+[.][0-9]$/) {
                    wd = substr(ext, 1, length(ext) - 2)
                    ed = substr(ext, length(ext), 1)
                } else if (ext ~ /^[0-9]+$/) {
                    wd = ext; ed = 0
                } else return 0
                w = wd + 0
                if (length(wd) < 1 || length(wd) > 2) return 0
                if (w * 10 + (ed + 0) > 50) return 0
            } else {
                high = rest
            }
            if (val_bad(high, 5) || value_of(high) < 700 || value_of(high) > 1000) return 0
            return value_of(low) <= value_of(mid) && value_of(mid) <= value_of(high)
        }
        BEGIN {
            if (!(sync == "0" || sync == "1")) exit 1
            if (val_bad(gain, 5)) exit 1
            if (value_of(gain) < 700 || value_of(gain) > 1000) exit 1
            if (!curve_ok(curve)) exit 1
            exit 0
        }
    '
}

case "$1" in
    set|restore|boot-apply|reload-hwc)
        device_info >/dev/null
        [ "$readonly" = 0 ] || fail "当前系统的刷新策略只读，禁止重载 HWC"
        [ ! -e "$MODDIR/disable" ] && [ ! -e "$MODDIR/remove" ] || fail "模块已停用" ;;
esac
case "$1" in
    list) shift; list_config "$@" ;;
    device) device_info ;;
    reload-ko)
        [ "$#" -eq 1 ] || fail '参数无效'
        reload_ko ;;
    ko-upload-begin) shift; ko_upload_begin "$@" ;;
    ko-upload-chunk) shift; ko_upload_chunk "$@" ;;
    ko-upload-finish) shift; ko_upload_finish "$@" ;;
    reload-hwc)
        fail "模块已改为开机前注入；禁止重启 HWC/SurfaceFlinger" ;;
    set) [ "$#" -eq 3 ] || fail "参数无效"; set_config "$2" "$3" ;;
    restore) restore_config ;;
    boot-apply) apply_managed_overrides || fail "开机重放 WebUI 策略失败" ;;
    brightness-get|brightness-set)
        if [ "$LEGACY_POLICY" != 1 ]; then
            [ "$1" = brightness-get ] || fail "当前系统不启用额外亮度补偿"
            echo 'paused=1'
        elif [ "$1" = brightness-get ]; then
            brightness_get
        else
            [ "$#" -eq 4 ] || fail "参数无效"
            brightness_set "$2" "$3" "$4"
        fi ;;
    live) exec sh "$MODDIR/action.sh" --json ;;
    *) fail "未知命令" ;;
esac
