#!/system/bin/sh

ui_print " "
ui_print "  PLF110·144"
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


kernel_release=$(uname -r 2>/dev/null)
kernel_version=$(printf '%s\n' "$kernel_release" | sed -n 's/^\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p')

kernel_verified=0
case "$kernel_version" in
    6.1.157|6.1.134|6.1.118|6.1.115) kernel_verified=1 ;;
esac

if [ "$kernel_verified" -eq 0 ]; then
    # The version list is narrow: a ColorOS point update ships a new kernel
    # number without changing the ABI. Keep a manual override here so the user
    # decides through the volume keys instead of aborting outright.
    ui_print "! 内核 ${kernel_release:-unknown} 不在已验证列表"
    ui_print "! 已验证：6.1.157 / 6.1.134 / 6.1.118 / 6.1.115"
    ui_print "! 版本号不同不代表 ABI 不兼容，也不代表一定安全："
    ui_print "! 结构体布局或 KCFI 校验不一致时可能无法注入，或注入后无法开机"
    if ! volume_key_choice "内核未验证，仍要继续安装吗？" 15 no; then
        abort "已取消安装"
    fi
    ui_print "- 用户确认在未验证内核上继续：${kernel_release:-unknown}"
else
    ui_print "- 内核校验通过：${kernel_version}（${kernel_release:-unknown}）"
fi


if ! volume_key_choice "确定安装吗？？" 10 no; then
    abort "已取消安装"
fi

ui_print "- 支持档位：60 / 90 / 120 / 144 Hz"
ui_print "- 刷新率调度将由 ColorOS 原生接管"


set_perm_recursive "$MODPATH" 0 0 0755 0644
set_perm "$MODPATH/post-fs-data.sh" 0 0 0755
set_perm "$MODPATH/service.sh" 0 0 0755
set_perm "$MODPATH/action.sh" 0 0 0755
set_perm "$MODPATH/uninstall.sh" 0 0 0755
set_perm "$MODPATH/bin/plf110-brightness-comp" 0 0 0755
