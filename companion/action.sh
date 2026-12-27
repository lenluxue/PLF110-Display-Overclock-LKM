#!/system/bin/sh

MODEL=$(getprop ro.product.model)
DEVICE=$(getprop ro.product.device)
MANUFACTURER=$(getprop ro.product.manufacturer)
ANDROID_VERSION=$(getprop ro.build.version.release)
COLOROS_VERSION=$(getprop ro.build.version.oplusrom)
BUILD_DISPLAY=$(getprop ro.build.display.id)
APP_MAX_SETTINGS=$(getprop ro.oplus.refreshrate.maxsettings)
MODDIR=${0%/*}
MODULE_PROP=$MODDIR/module.prop
STATE_DIR=/data/adb/plf110_display_oc
MODE_SOURCE_CACHE="$STATE_DIR/mode_source.cache"
SETTINGS_STATE="$STATE_DIR/refresh_settings.original"
SMART_CONFIG_TARGET=/data/system/refresh_rate_config.xml
SETTINGS_144_FEATURE=/my_product/etc/permissions/oplus.product.display_features.xml
. "$MODDIR/display-compat.sh" || exit 1
PROFILE=$(plf_profile)
KERNEL_STATUS=$PLF_PARAMS/status
KERNEL_MODES=$PLF_PARAMS/modes
BRIGHTNESS_STATUS=$PLF_PARAMS/brightness_sync_status

AS_JSON=0
for arg in "$@"; do
    case "$arg" in
        --json|--diagnostics-json) AS_JSON=1 ;;
    esac
done

[ -n "$MODEL" ] || MODEL=unknown
[ -n "$DEVICE" ] || DEVICE=unknown
[ -n "$MANUFACTURER" ] || MANUFACTURER=unknown
[ -n "$ANDROID_VERSION" ] || ANDROID_VERSION=unknown
[ -n "$COLOROS_VERSION" ] || COLOROS_VERSION=unknown
[ -n "$BUILD_DISPLAY" ] || BUILD_DISPLAY=unknown
[ -n "$APP_MAX_SETTINGS" ] || APP_MAX_SETTINGS=unknown
MODULE_ID=$(sed -n 's/^id=//p' "$MODULE_PROP" 2>/dev/null | head -n 1)
MODULE_VERSION=$(sed -n 's/^version=//p' "$MODULE_PROP" 2>/dev/null | head -n 1)
MODULE_AUTHOR=$(sed -n 's/^author=//p' "$MODULE_PROP" 2>/dev/null | head -n 1)
[ -n "$MODULE_ID" ] || MODULE_ID=unknown
[ -n "$MODULE_VERSION" ] || MODULE_VERSION=unknown
[ -n "$MODULE_AUTHOR" ] || MODULE_AUTHOR=unknown

# Read one field out of the "k=v k=v" kernel status line.
kernel_field() {
    printf '%s' "$2" | tr ' ' '\n' | sed -n "s/^$1=//p" | head -n 1
}

have_value() {
    case "$1" in ''|0|unknown) return 1 ;; *) return 0 ;; esac
}

KERNEL_RAW=$(cat "$KERNEL_STATUS" 2>/dev/null)
BRIGHT_RAW=$(cat "$BRIGHTNESS_STATUS" 2>/dev/null)

# ---- Four-layer check --------------------------------------------------------

# Layer 1: did the module write 144 into the config the system reads
xml_ceiling=$(sed -n 's/.*<config [^>]*maxrefreshsettings="\([0-9][0-9]*\)".*/\1/p' "$SMART_CONFIG_TARGET" 2>/dev/null | head -n 1)
[ -n "$xml_ceiling" ] && [ "$xml_ceiling" = "4" ] && layer_xml=ok || layer_xml=fail

# Layer 2: was the global ceiling in the settings database reverted
peak_now=$(settings get system peak_refresh_rate 2>/dev/null)
user_now=$(settings get secure user_refresh_rate 2>/dev/null)
case "$peak_now" in ''|null) peak_now=- ;; esac
case "$user_now" in ''|null) user_now=- ;; esac
case "$peak_now:$user_now" in
    144*) layer_settings=ok ;;
    *) layer_settings=fail ;;
esac

# Layer 3: does the kernel mode table carry 144
if [ -r "$KERNEL_MODES" ] && grep -Eq '@144([[:space:]]|$)' "$KERNEL_MODES" 2>/dev/null; then
    layer_kernel=ok
else
    layer_kernel=fail
fi

# Layer 4: did the Android framework enumerate 144
plf_read_display
if plf_has_144 "$internal_rates"; then
    layer_framework=ok
else
    layer_framework=fail
fi

# Never suggest an HWC restart: it can also restart SurfaceFlinger/Zygote and
# every supported profile now attempts the module before the composer starts.
if [ "$PROFILE" = unsupported ]; then
    verdict="机型或内核不在支持范围；未注入"
elif [ "$PROFILE" = early200 ]; then
    layer_settings=stock
    layer_xml=stock
    if [ "$layer_kernel" = fail ]; then
        verdict="未检测到内核 144 Hz 档位，本次不补注入、不重启 HWC。"
    elif [ "$layer_framework" = fail ]; then
        verdict="内核已有 144 Hz，但未在内屏模式表中读到。请不要重启 HWC。"
    else
        if plf_has_144 "$render_default" && plf_has_144 "$render_peak" && plf_has_144 "$render_vote"; then
            verdict="默认渲染上限已放宽至 144，实际帧率仍由系统和应用决定。"
        elif [ "$render_vote" = - ]; then
            verdict="未读到默认渲染上限，不能确认调度配置已生效。"
        else
            verdict="默认渲染投票上限为 $render_vote，尚未确认 144 配置生效。"
        fi
    fi
elif [ "$layer_kernel" = "fail" ]; then
    verdict="内核未注入 144 模式，先看 data_rate 与 stage"
elif [ "$layer_framework" = "fail" ]; then
    verdict="内核有 144，框架未枚举：本次提前注入未被框架读到；不要重启 HWC"
elif [ "$layer_xml" = "fail" ]; then
    verdict="框架已认到 144，但原厂配置上限未放宽"
elif [ "$layer_settings" = "fail" ]; then
    verdict="配置已放宽，但设置数据库上限被压回 $peak_now"
else
    verdict="四层全部就绪"
fi

# ---- Fingerprint / panel details ---------------------------------------------

enum_hook=$(kernel_field enum_hook "$KERNEL_RAW")
enum_fixes=$(kernel_field enum_fixes "$KERNEL_RAW")
ofp_hooks=$(kernel_field ofp_hooks "$KERNEL_RAW")
ofp_fixes=$(kernel_field ofp_fixes "$KERNEL_RAW")
data_rate=$(kernel_field data_rate "$KERNEL_RAW")
hopping=$(kernel_field hopping "$KERNEL_RAW")
installed=$(kernel_field installed "$KERNEL_RAW")
captured=$(kernel_field captured "$KERNEL_RAW")
modes=$(kernel_field modes "$KERNEL_RAW")
mtk_modes=$(kernel_field mtk_modes "$KERNEL_RAW")
validation_failures=$(kernel_field validation_failures "$KERNEL_RAW")
last_error=$(kernel_field last_error "$KERNEL_RAW")

bright_enabled=$(kernel_field enabled "$BRIGHT_RAW")
bright_gain=$(kernel_field gain_scale "$BRIGHT_RAW")
bright_request=$(kernel_field request "$BRIGHT_RAW")
bright_target=$(kernel_field target "$BRIGHT_RAW")
bright_live=$(kernel_field live "$BRIGHT_RAW")
bright_live_fixed=$(kernel_field live_fixed "$BRIGHT_RAW")
bright_curve=$(kernel_field curve "$BRIGHT_RAW")
bright_pivot=$(kernel_field pivot "$BRIGHT_RAW")

gain_conf=$(sed -n 's/^gain=//p' "${0%/*}/brightness.conf" 2>/dev/null | head -n 1)
sync_conf=$(sed -n 's/^sync=//p' "${0%/*}/brightness.conf" 2>/dev/null | head -n 1)
curve_conf=$(sed -n 's/^curve=//p' "${0%/*}/brightness.conf" 2>/dev/null | head -n 1)

oem_144_id=$(sed -n 's/^source_144_id=//p' "$MODE_SOURCE_CACHE" 2>/dev/null | head -n 1)
oem_max_id=$(sed -n 's/^source_max_id=//p' "$MODE_SOURCE_CACHE" 2>/dev/null | head -n 1)
saved_peak=$(sed -n 's/^peak=//p' "$SETTINGS_STATE" 2>/dev/null | head -n 1)
saved_user=$(sed -n 's/^user=//p' "$SETTINGS_STATE" 2>/dev/null | head -n 1)

if grep -q 'oplus-feature name="oplus.software.performance.enable_high_refresh_rate"' \
        "$SETTINGS_144_FEATURE" 2>/dev/null; then
    settings_app_144=ready
else
    settings_app_144='未检测到'
fi

recognition_status() {
    case "$1:$2" in
        1:1) echo '已识别' ;;
        1:0) echo '部分识别' ;;
        0:1) echo '部分识别' ;;
        *) echo '未识别' ;;
    esac
}

kernel_144=0
framework_144=0
[ "$layer_kernel" = "ok" ] && kernel_144=1
[ "$layer_framework" = "ok" ] && framework_144=1

# ---- JSON mode ---------------------------------------------------------------

json_str() {
    # Values are short strings or numbers, so only quotes and backslashes need
    # escaping.
    printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

if [ "$AS_JSON" -eq 1 ]; then
    cat <<EOF
{"module":{"id":"$(json_str "$MODULE_ID")","version":"$(json_str "$MODULE_VERSION")","author":"$(json_str "$MODULE_AUTHOR")"},
"device":{"model":"$(json_str "$MODEL")","device":"$(json_str "$DEVICE")","manufacturer":"$(json_str "$MANUFACTURER")","coloros":"$(json_str "$COLOROS_VERSION")","android":"$(json_str "$ANDROID_VERSION")","build":"$(json_str "$BUILD_DISPLAY")"},
"layers":{"xml_ceiling":"$layer_xml","settings":"$layer_settings","kernel":"$layer_kernel","framework":"$layer_framework"},
"render":{"default":"$render_default","peak":"$render_peak","vote":"$render_vote","active_hz":"$active_hz"},
"profile":"$PROFILE","internal_rates":"$(printf '%s' "$internal_rates" | tr '\n' ' ')",
"verdict":"$(json_str "$verdict")",
"kernel":{"installed":"${installed:-0}","captured":"${captured:-0}","modes":"${modes:-0}","mtk_modes":"${mtk_modes:-0}","data_rate":"${data_rate:-0}","hopping":"${hopping:-0}","enum_hook":"${enum_hook:-0}","enum_fixes":"${enum_fixes:-0}","ofp_hooks":"${ofp_hooks:-0}","ofp_fixes":"${ofp_fixes:-0}","validation_failures":"${validation_failures:-0}","last_error":"${last_error:-0}"},
"brightness":{"conf_gain":"$(json_str "${gain_conf:-}")","conf_sync":"$(json_str "${sync_conf:-}")","conf_curve":"$(json_str "${curve_conf:-}")","enabled":"${bright_enabled:-0}","request":"${bright_request:-0}","target":"${bright_target:-0}","live":"${bright_live:-0}","live_fixed":"${bright_live_fixed:-0}","curve":"${bright_curve:-0}","pivot":"${bright_pivot:-0}"},
"settings":{"peak":"$(json_str "$peak_now")","user":"$(json_str "$user_now")","saved_peak":"$(json_str "${saved_peak:-}")","saved_user":"$(json_str "${saved_user:-}")","app_max":"$(json_str "$APP_MAX_SETTINGS")"},
"oem":{"config_144_id":"$(json_str "${oem_144_id:-}")","config_max_id":"$(json_str "${oem_max_id:-}")","settings_menu":"$(json_str "$settings_app_144")"}}
EOF
    exit 0
fi

# ---- Text mode ---------------------------------------------------------------

echo "PLF110 显示信息"
echo "- 模块 ID：$MODULE_ID"
echo "- 模块版本：$MODULE_VERSION"
echo "- 具体型号：$MODEL"
echo "- 设备代号：$DEVICE"
echo "- 设备厂商：$MANUFACTURER"
echo "- ColorOS：$COLOROS_VERSION"
echo "- Android：$ANDROID_VERSION"
echo "- 系统构建：$BUILD_DISPLAY"
echo "- 显示路径：$PROFILE"
echo "- 内屏真实档位：$(printf '%s' "$internal_rates" | tr '\n' ' ') Hz"
[ "$PROFILE" = early200 ] && echo '  HWC 不会由模块自动重启；内屏无 144 档时只报告缺失。'
echo ""
echo "刷新率四层"
if [ "$PROFILE" = early200 ]; then
    echo "- 框架默认值：$render_default，默认峰值：$render_peak，默认渲染投票上限：$render_vote，当前内屏：$active_hz Hz"
    echo "- 系统设置（未改写）：peak=$peak_now user=$user_now"
else
echo "- 配置上限 xml：$(  [ "$layer_xml" = ok ] && echo "maxrefreshsettings=$xml_ceiling" || echo "未放宽 ${xml_ceiling:-missing}")"
echo "- 设置上限 settings：peak=${peak_now} user=${user_now} $( [ "$layer_settings" = ok ] && echo '(ok)' || echo '(被压回)')"
fi
echo "- 内核模式 kernel：$( [ "$layer_kernel" = ok ] && echo 'present' || echo 'missing')  modes=${modes:-?} mtk_modes=${mtk_modes:-?}"
echo "- 框架枚举 framework：$( [ "$layer_framework" = ok ] && echo 'present' || echo 'missing')"
echo "- 144Hz 档位：$(recognition_status "$kernel_144" "$framework_144")"
echo "- 应用自定义刷新率上限：$( [ "$APP_MAX_SETTINGS" = 4 ] && echo '144Hz / ID 4' || echo "$APP_MAX_SETTINGS")"
echo "- 设置应用 144Hz 菜单：$settings_app_144"
echo "- OEM 144Hz 配置 ID：${oem_144_id:-unknown}"
echo "- OEM 最大刷新率 ID：${oem_max_id:-unknown}"
echo "- 安装前设置快照：peak=${saved_peak:--} user=${saved_user:--}"
echo "- 诊断结论：$verdict"
echo ""
echo "内核链路"
echo "- installed=${installed:-?} captured=${captured:-?} data_rate=${data_rate:-?} hopping=${hopping:-?}"
echo "- validation_failures=${validation_failures:-?} last_error=${last_error:-?}"
echo ""
echo "指纹与显示面"
echo "- enum_hook=${enum_hook:-?} enum_fixes=${enum_fixes:-?}"
echo "- ofp_hooks=${ofp_hooks:-?} ofp_fixes=${ofp_fixes:-?}"
case "${enum_hook:-0}" in
    0) echo "  说明：面板枚举钩子未注册，144 不会复用原厂 120 的亮度/HBM 配置" ;;
    1) case "${enum_fixes:-0}" in
           0) echo "  说明：钩子已注册但修正计数为 0，切换 144 时可能没命中" ;;
           *) echo "  说明：钩子命中 ${enum_fixes} 次" ;;
       esac ;;
esac
echo ""
echo "亮度补偿"
echo "- brightness.conf：gain=${gain_conf:-?} sync=${sync_conf:-?} curve=${curve_conf:-?}"
echo "- 内核侧：enabled=${bright_enabled:-?} request=${bright_request:-?} target=${bright_target:-?} live=${bright_live:-0} live_fixed=${bright_live_fixed:-0}"
echo "- 曲线：curve=${bright_curve:-0} pivot=${bright_pivot:-0}"
if [ -z "$bright_request" ]; then
    echo "  说明：brightness_sync_status 读不到，补偿 worker 未启动或内核未建该节点"
elif [ "${bright_request:-0}" = "0" ] && [ "${bright_live:-0}" = "0" ]; then
    echo "  说明：worker 在线但没有实际修正动作，检查 brightness.conf 的 gain/sync"
fi
echo ""
echo "原始状态"
[ -n "$KERNEL_RAW" ] && echo "- status: $KERNEL_RAW" || echo "- status: 不可读"
[ -n "$BRIGHT_RAW" ] && echo "- brightness: $BRIGHT_RAW" || echo "- brightness: 不可读"
