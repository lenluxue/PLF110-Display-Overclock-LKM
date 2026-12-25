#!/system/bin/sh

ui_print " "
ui_print "  PLF110·144 · Stable-289"
ui_print "  lenluxue"
ui_print " "


volume_key_choice() {
    local prompt="$1" timeout_seconds="${2:-10}" default="${3:-no}" key_event
    ui_print "$prompt（音量上键=是，音量下键=否，${timeout_seconds}秒超时）"
    if ! command -v getevent >/dev/null 2>&1 ||
       ! command -v timeout >/dev/null 2>&1; then
        ui_print "无法读取音量键，默认$default"
        [ "$default" = yes ] && return 0
        return 1
    fi

    # Only DOWN events count; a release from the preceding question is ignored.
    key_event=$(timeout "$timeout_seconds" getevent -ql 2>/dev/null |
        grep -m1 -E 'EV_KEY[[:space:]]+KEY_VOLUME(UP|DOWN)[[:space:]]+DOWN([[:space:]]|$)')
    case "$key_event" in
        *KEY_VOLUMEUP*) ui_print "用户选择是"; return 0 ;;
        *KEY_VOLUMEDOWN*) ui_print "用户选择否"; return 1 ;;
        *)
            ui_print "等待超时，默认$default"
            [ "$default" = yes ] && return 0
            return 1
            ;;
    esac
}


MODDIR=$MODPATH
. "$MODDIR/display-compat.sh" || abort "缺少显示兼容脚本"
PROFILE=$(plf_profile)

case "$PROFILE" in
    early200)
        ui_print "- 请先将系统刷新率调回标准或 120 Hz，准备好 KernelSU 安全模式"
        ;;
    legacy)
        ;;
    *) abort "仅支持 PLF110：6.1.157/134/118/115，或 17.0.1.200(CN01) 匹配的 6.1.172 内核" ;;
esac


if ! volume_key_choice "超频可能黑屏或启动失败，确定安装？" 15 no; then
    abort "已取消安装"
fi

# The package keeps the old global-refresh bridge under inactive names. Select
# the original names only on the known older kernels before the next boot.
for asset in system.prop zygisk; do
    [ ! -e "$MODDIR/$asset" ] || abort "安装目录存在残留 $asset，请使用干净安装目录"
    [ -e "$MODDIR/legacy-$asset" ] || abort "缺少组件 $asset"
    if [ "$PROFILE" = legacy ]; then
        mv "$MODDIR/legacy-$asset" "$MODDIR/$asset" || abort "无法启用组件 $asset"
    fi
done
if [ "$PROFILE" = early200 ]; then
    ui_print "- 仅在五档注入成功且原厂配置匹配后临时挂载；以状态页读数为准"
else
    ui_print "- 支持档位：60 / 90 / 120 / 144 Hz"
fi
ui_print "- 刷新率调度将由 ColorOS 原生接管"


set_perm_recursive "$MODPATH" 0 0 0755 0644
set_perm "$MODPATH/post-fs-data.sh" 0 0 0755
set_perm "$MODPATH/service.sh" 0 0 0755
set_perm "$MODPATH/action.sh" 0 0 0755
set_perm "$MODPATH/uninstall.sh" 0 0 0755
set_perm "$MODPATH/bin/plf110-brightness-comp" 0 0 0755
