#!/system/bin/sh

STATE_DIR=/data/adb/plf110_display_oc
MODDIR=${0%/*}/..
if [ ! -r "$MODDIR/display-compat.sh" ] && [ -r "$MODDIR/companion/display-compat.sh" ]; then
    MODDIR="$MODDIR/companion"
fi
. "$MODDIR/display-compat.sh" || exit 1
PROFILE=$(plf_profile)
BASE_TARGET=/data/system/refresh_rate_config.xml
POLICY_READER="$MODDIR/bin/plf110-policy-reader.dex"
OVERRIDE_TARGET=/data/system/refresh_rate_config_user_override.xml
MANAGED_FILE="$STATE_DIR/webui_app_rates.conf"
WEBUI_STATE="$STATE_DIR/webui_app_rates.state"
WEBUI_BACKUP="$STATE_DIR/refresh_rate_config_user_override.webui-backup.xml"
BRIGHTNESS_CONF="$MODDIR/brightness.conf"
BRIGHTNESS_STATUS="/sys/module/PLF110_Display_OC/parameters/brightness_sync_status"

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
    choice=$(settings --user 0 get secure choice_mode_rate 2>/dev/null)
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
    # ColorOS 17 reloads the user override list only at boot, so the WebUI is
    # read-only there: showing a switch that silently does nothing is worse.
    readonly=1
    if [ "$major" -gt 0 ] && [ "$major" -lt 17 ] && [ "$PROFILE" = legacy ]; then readonly=0; fi
    printf 'coloros=%s\nmajor=%s\nreadonly=%s\nprofile=%s\n' "$coloros" "$major" "$readonly" "$PROFILE"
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
    reload-hwc)
        plf_can_reload_hwc || fail "当前不能重启 HWC"
        setprop ctl.restart vendor.hwcomposer-3-2 || fail "HWC 重启请求失败" ;;
    set) [ "$#" -eq 3 ] || fail "参数无效"; set_config "$2" "$3" ;;
    restore) restore_config ;;
    boot-apply) apply_managed_overrides || fail "开机重放 WebUI 策略失败" ;;
    brightness-get|brightness-set)
        if [ "$PROFILE" != legacy ]; then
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
