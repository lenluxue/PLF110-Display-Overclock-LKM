#!/system/bin/sh

MODDIR=${0%/*}
LOG=/data/adb/plf110_display_oc.log
LOG_LIMIT_BYTES=524288
STATE_DIR=/data/adb/plf110_display_oc
OEM_CONFIG_SOURCE=/my_product/etc/refresh_rate_config.xml
SMART_CONFIG_TARGET=/data/system/refresh_rate_config.xml
SMART_CONFIG_STATE="$STATE_DIR/refresh_config.state"
SMART_CONFIG_BACKUP="$STATE_DIR/refresh_rate_config.original.xml"
USER_OVERRIDE_TARGET=/data/system/refresh_rate_config_user_override.xml
USER_OVERRIDE_STATE="$STATE_DIR/refresh_rate_config_user_override.state"
USER_OVERRIDE_BACKUP="$STATE_DIR/refresh_rate_config_user_override.original.xml"
MODE_SOURCE_CACHE="$STATE_DIR/mode_source.cache"
FEATURE_SOURCE="$MODDIR/my_product/etc/permissions/oplus.product.display_features.xml"
FEATURE_TARGET="/my_product/etc/permissions/oplus.product.display_features.xml"

rotate_log() {
    [ -f "$LOG" ] || return 0
    log_size=$(wc -c < "$LOG" 2>/dev/null)
    case "$log_size" in
        ''|*[!0-9]*) return 0 ;;
    esac
    if [ "$log_size" -gt "$LOG_LIMIT_BYTES" ]; then
        log_tmp="$LOG.trim.$$"
        if tail -n 1000 "$LOG" > "$log_tmp" 2>/dev/null; then
            chmod 0600 "$log_tmp" 2>/dev/null
            # Rewrite in place: the descriptor held by exec >> still points at
            # the same inode, so mv would leave later logs writing to an unlinked file.
            cat "$log_tmp" > "$LOG"
        fi
        rm -f "$log_tmp"
    fi
}

mkdir -p /data/adb
rotate_log
exec >>"$LOG" 2>&1
echo "[$(date '+%F %T')] post-fs-data early loader start"
. "$MODDIR/display-compat.sh" || exit 1
PROFILE=$(plf_profile)
echo "[$(date '+%F %T')] profile=$PROFILE build=$(getprop ro.build.display.id) kernel=$(uname -r)"
[ ! -e "$MODDIR/disable" ] && [ ! -e "$MODDIR/remove" ] || exit 0
# An OTA may leave legacy assets active. Quarantine them before Zygote
# starts. Never replace a staged asset or enable legacy policy on .200.
if [ "$PROFILE" != legacy ]; then
    for asset in system.prop zygisk; do
        [ -e "$MODDIR/$asset" ] || continue
        [ ! -e "$MODDIR/legacy-$asset" ] && mv "$MODDIR/$asset" "$MODDIR/legacy-$asset" || exit 1
    done
fi
# Bind a single, verified file outside KernelSU's auto-mount tree. Never edit
# the vendor partition, force a minimum rate or replace an unknown panel XML.
plf_mount_render_config() {
    render_dst=/vendor/etc/displayconfig/display_id_4627039422300187648.xml
    render_src="$MODDIR/display-200.xml"
    [ -f "$render_dst" ] && [ ! -L "$render_dst" ] &&
        [ -f "$render_src" ] && [ ! -L "$render_src" ] || { echo 'early200: missing or linked display configuration'; return 1; }
    [ "$(sha256sum "$render_dst" | awk '{print $1}')" = 5bd7d606bd83ebbc8c027099b66ead7d9ac5ce73183435ee7ac1f2534beebb93 ] || {
        echo 'early200: panel XML differs from stock; skipping override'; return 1;
    }
    [ "$(sha256sum "$render_src" | awk '{print $1}')" = 8dfe27eaf994d6d17d949184db2c13269716c93ebd8828acad3c85590507af8d ] || {
        echo 'early200: invalid packaged display XML'; return 1;
    }
    grep -Eq '1080x2392@144[[:space:]].*custom=1([[:space:]]|$)' "$PLF_PARAMS/modes" || {
        echo 'early200: no verified 144 mode in kernel'; return 1;
    }
    chmod 0444 "$render_src" && chcon u:object_r:vendor_configs_file:s0 "$render_src" || {
        echo 'early200: cannot prepare readable panel configuration'; return 1;
    }
    plf_before_composer || { echo 'early200: too late for display configuration'; return 1; }
    mount --bind "$render_src" "$render_dst" || { echo 'early200: display bind failed'; return 1; }
    if ! cmp -s "$render_src" "$render_dst"; then
        echo 'early200: display bind not visible; checking mount identity'
        if [ "$render_src" -ef "$render_dst" ]; then umount "$render_dst" || echo 'early200: failed to undo panel bind'; fi
        return 1
    fi
    echo 'early200: display XML bound; requested default/peak=144/144, awaiting framework readback'
}

case "$PROFILE" in
    early200)
        if plf_try_early200; then
            echo 'early200: kernel reports five modes; awaiting actual internal enumeration'
            plf_mount_render_config || echo 'early200: render override not verified; no further action'
        else
            echo 'early200: no verified early injection; no late retry or restart'
        fi
        exit 0 ;;
    legacy) ;;
    *) echo 'unsupported PLF110 build/kernel; no injection'; exit 0 ;;
esac

POLICY_DEFAULT_RATE_ID="3-1-2-3"
POLICY_VIDEO_RATE_ID="2-2-2-2"
POLICY_GAME_RATE_ID="4-1-2-3"
POLICY_SYSTEMUI_RATE_ID="4-1-2-3"
POLICY_VIDEO_PACKAGES="
com.ss.android.ugc.aweme
com.smile.gifmaker
com.kuaishou.nebula
com.ss.android.ugc.aweme.lite
com.ss.android.article.video
com.tencent.weishi
com.ss.android.ugc.live
com.baidu.haokan
com.kwai.thanos
tv.danmaku.bili
com.ss.android.ugc.trill
com.zhiliaoapp.musically.go
com.zhiliaoapp.musically
"
POLICY_GAME_PACKAGES="
com.tencent.tmgp.sgame
com.tencent.tmgp.sgamece
com.tencent.tmgp.pubgmhd
com.tencent.tmgp.pubgm
com.tencent.tmgp.dfm
com.tencent.tmgp.cf
com.tencent.tmgp.cfna
com.tencent.tmgp.cod
com.tencent.tmgp.codm
com.tencent.tmgp.speedmobile
com.tencent.tmgp.qqspeed
com.tencent.tmgp.hyrz
com.tencent.tmgp.dpcq
com.tencent.tmgp.lol
com.tencent.tmgp.gnyx
com.tencent.tmgp.jj
com.tencent.tmgp.wows
com.tencent.tmgp.pes
com.tencent.tmgp.kof
com.tencent.tmgp.codev
com.netease.hyxd
com.netease.dwrg
com.netease.l22
com.netease.g93na
com.netease.wxzc
com.netease.mrzh
com.netease.nshm
com.netease.h75na
com.netease.racer
com.netease.lztgg
com.netease.chiji
com.netease.wotb
com.netease.party
com.netease.my
com.netease.stzb
com.netease.sky
com.netease.harrypotter
com.supercell.clashofclans
com.supercell.clashroyale
com.supercell.brawlstars
com.mojang.minecraftpe
com.roblox.client
com.activision.callofduty.shooter
com.garena.game.kgtw
com.garena.game.codm
com.mobile.legends
com.epicgames.fortnite
com.pubg.imobile
com.vng.pubgmobile
com.dts.freefireth
com.dts.freefiremax
com.lilithgame.hgame.cn
com.lilithgame.roc.gp
com.xd.s2.gp
com.xd.dxl
com.xd.cfb
com.xd.t2
com.zy.wqmt.cn
com.netease.mkey
com.tencent.ig
com.tencent.tmgp.mf
com.tencent.tmgp.ssf
com.tencent.tmgp.ylm
com.tencent.tmgp.dft
com.tencent.tmgp.lj
com.tencent.tmgp.aq
com.tencent.tmgp.tmgp
com.tencent.tmgp.dfmexper
com.proxima.dfm
com.tencent.mf.uam
com.tencent.mf.uamty
com.proximabeta.mf.uamo
"
POLICY_ANIME_EXCLUDE_PACKAGES="
com.manjuu.promilia
com.miHoYo.Yuanshen
com.miHoYo.GenshinImpact
com.miHoYo.hkrpg
com.HoYoverse.hkrpgoversea
com.miHoYo.hkrpg.bilibili
com.miHoYo.bh3
com.miHoYo.bh3.bilibili
com.miHoYo.bh3oversea
com.miHoYo.Nap
com.miHoYo.nap
com.tencent.tmgp.bh3
com.tencent.tmgp.bh3oversea
com.kurogame.mingchao
com.kurogame.mingchao.bilibili
com.kurogame.wutheringwaves.global
com.hypergryph.arknights
com.yostar.arknights
com.bilibili.azurlane
com.bilibili.blhx
com.bilibili.fatego
com.bilibili.priconne
com.netease.onmyoji
com.netease.yys
com.tencent.tmgp.yys
"
GAME_SECTION_START_PACKAGE="com.lilithgames.solarland.android.cn"
GAME_SECTION_END_PACKAGE="com.netease.qrsj.nearme.gamecenter"

GUARD_DIR="$STATE_DIR/boot-guard"
GUARD_PENDING="$GUARD_DIR/policy.pending"
GUARD_DISABLED="$STATE_DIR/policy.disabled"
GUARD_EVENTS="$GUARD_DIR/events.log"
CAPTURE_DIR=/data/local/tmp/plf110-capture
# ColorOS 17 owns refresh rate scheduling itself; rewriting the config there is
# what the WebUI read-only mode is mirroring here.
COLOROS_RAW=$(getprop ro.build.version.oplusrom 2>/dev/null)
COLOROS_MAJOR=$(printf '%s' "$COLOROS_RAW" | sed -n 's/^[Vv]*\([0-9][0-9]*\).*/\1/p')
[ -n "$COLOROS_MAJOR" ] || COLOROS_MAJOR=0
BOOT_ID=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null | tr -cd '[:alnum:]-')
[ -n "$BOOT_ID" ] || BOOT_ID=unknown

guard_note() {
    mkdir -p "$GUARD_DIR" 2>/dev/null
    chmod 0700 "$GUARD_DIR" 2>/dev/null
    echo "[$(date '+%F %T')] boot=$BOOT_ID $*" >> "$GUARD_EVENTS" 2>/dev/null
}

start_boot_capture() {
    # Capture content is full logcat and dmesg, including package names and
    # notification text, so it stays off by default. Touch
    # /data/adb/plf110_display_oc/debug-on and reboot to enable it.
    [ -e "$STATE_DIR/debug-on" ] || return 0
    command -v logcat >/dev/null 2>&1 || return 0
    mkdir -p "$CAPTURE_DIR" 2>/dev/null
    chmod 0700 "$CAPTURE_DIR" 2>/dev/null
    timeout 900 logcat -b all -f "$CAPTURE_DIR/logcat-$BOOT_ID.log" -r 2048 -n 4 &
    command -v dmesg >/dev/null 2>&1 &&
        timeout 900 dmesg -w > "$CAPTURE_DIR/dmesg-$BOOT_ID.log" 2>/dev/null &
    echo "[$(date '+%F %T')] debug capture enabled dir=$CAPTURE_DIR"
}

install_config() {
    install_src=$1
    chown 1000:1000 "$install_src" 2>/dev/null
    chmod 0600 "$install_src" 2>/dev/null
    chcon u:object_r:system_data_file:s0 "$install_src" 2>/dev/null || restorecon "$install_src" 2>/dev/null
    mv -f "$install_src" "$SMART_CONFIG_TARGET"
}

patch_ceiling() {
    patch_file=$1
    # The stock XML can hold several <config> nodes, one per display or use.
    # Patch only the first and verify the node count is unchanged, so no other
    # node's ceiling gets widened by accident.
    config_count=$(grep -c '<config ' "$patch_file" 2>/dev/null)
    case "$config_count" in
        ''|0)
            echo "[$(date '+%F %T')] ceiling patch failed: no <config> node"
            return 1
            ;;
    esac
    ceiling_tmp="$patch_file.ceiling.$$"
    if ! awk '
        BEGIN { patched = 0 }
        {
            if (!patched && $0 ~ /<config /) {
                if ($0 ~ /maxrefreshsettings="/)
                    sub(/maxrefreshsettings="[0-9][0-9]*"/, "maxrefreshsettings=\"4\"")
                else
                    sub(/<config /, "<config maxrefreshsettings=\"4\" ")
                if ($0 ~ /defaultMaxRate="/)
                    sub(/defaultMaxRate="[0-9][0-9.]*"/, "defaultMaxRate=\"144\"")
                else
                    sub(/<config /, "<config defaultMaxRate=\"144\" ")
                patched = 1
            }
            print
        }
    ' "$patch_file" > "$ceiling_tmp"; then
        rm -f "$ceiling_tmp"
        echo "[$(date '+%F %T')] ceiling patch failed: awk error"
        return 1
    fi
    ceiling_count=$(grep -c '<config ' "$ceiling_tmp" 2>/dev/null)
    if [ "$ceiling_count" != "$config_count" ]; then
        rm -f "$ceiling_tmp"
        echo "[$(date '+%F %T')] ceiling patch rejected: node count changed $config_count -> ${ceiling_count:-0}"
        return 1
    fi
    mv -f "$ceiling_tmp" "$patch_file"
    grep -q '<config [^>]*maxrefreshsettings="4"' "$patch_file" &&
        grep -q '<config [^>]*defaultMaxRate="144"' "$patch_file"
}

set_rate_id() {
    rate_file=$1
    rate_package=$2
    rate_value=$3
    grep -Fq "<item package=\"$rate_package\"" "$rate_file" || return 1
    rate_package_re=$(printf '%s' "$rate_package" | sed 's/\./\\./g')
    sed -i "/<item package=\"$rate_package_re\"/s/rateId=\"[^\"]*\"/rateId=\"$rate_value\"/" "$rate_file"
}

ensure_rate_id() {
    rate_file=$1
    rate_package=$2
    rate_value=$3
    if set_rate_id "$rate_file" "$rate_package" "$rate_value"; then
        return 0
    fi
    grep -q '</refresh_rate_config>' "$rate_file" || return 1
    rate_item="<item package=\"$rate_package\" rateId=\"$rate_value\" />"
    sed -i "/<\\/refresh_rate_config>/i\\  $rate_item" "$rate_file"
    grep -Fq "<item package=\"$rate_package\" rateId=\"$rate_value\"" "$rate_file"
}

apply_app_rate_policy() {
    policy_file=$1
    policy_items_before=$(grep -c '<item package=' "$policy_file")

    if grep -q '<config [^>]*defaultRateId=' "$policy_file"; then
        sed -i "/<config /s/defaultRateId=\"[0-9-]*\"/defaultRateId=\"$POLICY_DEFAULT_RATE_ID\"/" "$policy_file"
    else
        sed -i "/<config /s/<config /<config defaultRateId=\"$POLICY_DEFAULT_RATE_ID\" /" "$policy_file"
    fi

    game_count=0
    game_start_line=$(grep -n "<item package=\"$GAME_SECTION_START_PACKAGE\"" "$policy_file" | head -n 1 | cut -d: -f1)
    game_end_line=$(grep -n "<item package=\"$GAME_SECTION_END_PACKAGE\"" "$policy_file" | tail -n 1 | cut -d: -f1)
    case "$game_start_line:$game_end_line" in
        ''|*:|:*)
            echo "[$(date '+%F %T')] OEM game block markers missing; using explicit package list"
            ;;
        *)
            sed -i "${game_start_line},${game_end_line}s/rateId=\"[^\"]*\"/rateId=\"$POLICY_GAME_RATE_ID\"/" "$policy_file"
            game_count=$(sed -n "${game_start_line},${game_end_line}p" "$policy_file" | grep -c '<item package=')
            ;;
    esac

    video_count=0
    for rate_package in $POLICY_VIDEO_PACKAGES; do
        if ensure_rate_id "$policy_file" "$rate_package" "$POLICY_VIDEO_RATE_ID"; then
            video_count=$((video_count + 1))
        fi
    done

    game_extra=0
    for rate_package in $POLICY_GAME_PACKAGES; do
        if ensure_rate_id "$policy_file" "$rate_package" "$POLICY_GAME_RATE_ID"; then
            game_extra=$((game_extra + 1))
        fi
    done

    anime_reset=0
    for rate_package in $POLICY_ANIME_EXCLUDE_PACKAGES; do
        if set_rate_id "$policy_file" "$rate_package" "$POLICY_DEFAULT_RATE_ID"; then
            anime_reset=$((anime_reset + 1))
        fi
    done

    ensure_rate_id "$policy_file" "com.android.systemui" "$POLICY_SYSTEMUI_RATE_ID" || return 1
    [ "$(grep -c '<item package=' "$policy_file")" -ge "$policy_items_before" ] || return 1
    grep -q "defaultRateId=\"$POLICY_DEFAULT_RATE_ID\"" "$policy_file" || return 1
    grep -Fq "<item package=\"com.android.systemui\" rateId=\"$POLICY_SYSTEMUI_RATE_ID\"" "$policy_file" || return 1
    # Rate ID ceiling is 4. Two-digit IDs (10 and up) must be rejected too;
    # a single-char [5-9] match misses them.
    grep -Eq 'rateId="([5-9]|[1-9][0-9]+)' "$policy_file" && return 1
    grep -Eq 'rateId="[0-9]-[0-9]-[0-9]-[0-9]"' "$policy_file" || return 1
    echo "[$(date '+%F %T')] policy applied default=$POLICY_DEFAULT_RATE_ID video_60=$video_count oem_game_144=$game_count extra_game_144=$game_extra anime_120=$anime_reset systemui_144=1"
    return 0
}

prepare_game_user_overrides() {
    policy_file=$1

    if [ ! -f "$USER_OVERRIDE_STATE" ]; then
        if [ -f "$USER_OVERRIDE_TARGET" ]; then
            cp -pf "$USER_OVERRIDE_TARGET" "$USER_OVERRIDE_BACKUP" || return 1
            echo original=1 > "$USER_OVERRIDE_STATE"
            chmod 0600 "$USER_OVERRIDE_BACKUP" 2>/dev/null
            echo "[$(date '+%F %T')] backed up user refresh overrides to $USER_OVERRIDE_BACKUP"
        else
            echo original=0 > "$USER_OVERRIDE_STATE"
            echo "[$(date '+%F %T')] user refresh override file absent; creating game defaults"
        fi
        chmod 0600 "$USER_OVERRIDE_STATE" 2>/dev/null
    fi

    game_override_tmp="$USER_OVERRIDE_TARGET.plf110.$$"
    if [ -f "$USER_OVERRIDE_TARGET" ]; then
        cp -f "$USER_OVERRIDE_TARGET" "$game_override_tmp" || return 1
    else
        mkdir -p "${USER_OVERRIDE_TARGET%/*}" 2>/dev/null
        printf '%s\n' "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>" '<map>' '</map>' > "$game_override_tmp" || return 1
    fi
    if ! grep -q '<map>' "$game_override_tmp" || ! grep -q '</map>' "$game_override_tmp"; then
        rm -f "$game_override_tmp" "$game_override_tmp.next"
        echo "[$(date '+%F %T')] user refresh override validation failed; kept original"
        return 1
    fi

    game_user_packages=
    game_start_line=$(grep -n "<item package=\"$GAME_SECTION_START_PACKAGE\"" "$policy_file" | head -n 1 | cut -d: -f1)
    game_end_line=$(grep -n "<item package=\"$GAME_SECTION_END_PACKAGE\"" "$policy_file" | tail -n 1 | cut -d: -f1)
    case "$game_start_line:$game_end_line" in
        ''|*:|:*)
            echo "[$(date '+%F %T')] game user override block markers missing; using explicit game list"
            ;;
        *)
            game_user_packages=$(sed -n "${game_start_line},${game_end_line}p" "$policy_file" |
                sed -n 's/.*<item package="\([^"]*\)".*/\1/p')
            ;;
    esac

    for rate_package in $POLICY_GAME_PACKAGES; do
        case " $game_user_packages " in
            *" $rate_package "*) ;;
            *) game_user_packages="$game_user_packages $rate_package" ;;
        esac
    done

    game_package_list="$STATE_DIR/game_user_override_packages.$$"
    printf '%s\n' "$game_user_packages" |
        awk -v drops="$POLICY_ANIME_EXCLUDE_PACKAGES" '
            BEGIN {
                n = split(drops, arr, /[ \t\n]+/)
                for (i = 1; i <= n; i++)
                    if (arr[i] != "") drop[arr[i]] = 1
            }
            {
                for (i = 1; i <= NF; i++)
                    if (!($i in drop) && !seen[$i]++) print $i
            }' > "$game_package_list" || {
        rm -f "$game_package_list"
        return 1
    }
    game_override_count=$(wc -l < "$game_package_list" 2>/dev/null)
    case "$game_override_count" in
        ''|0|*[!0-9]*)
            rm -f "$game_package_list"
            echo "[$(date '+%F %T')] game user override package list is empty"
            return 1
            ;;
    esac

    normalized_tmp="$game_override_tmp.next"
    if ! awk -v drops="$POLICY_ANIME_EXCLUDE_PACKAGES" '
        BEGIN {
            n = split(drops, arr, /[ \t\n]+/)
            for (i = 1; i <= n; i++)
                if (arr[i] != "") drop[arr[i]] = 1
        }
        FNR == NR {
            if (NF && !wanted[$0]++) {
                order[++count] = $0
            }
            next
        }
        {
            line = $0
            if (match(line, /<string name="[^"]+"/)) {
                package_name = substr(line, RSTART, RLENGTH)
                sub(/^<string name="/, "", package_name)
                sub(/"$/, "", package_name)
                if (package_name in drop) {
                    next
                }
                if (package_name in wanted) {
                    indent = line
                    sub(/[^ \t].*$/, "", indent)
                    print indent "<string name=\"" package_name "\">0-0-0-4</string>"
                    seen[package_name] = 1
                    next
                }
            }
            if (line ~ /<\/map>/) {
                for (i = 1; i <= count; i++) {
                    package_name = order[i]
                    if (!(package_name in seen)) {
                        print "    <string name=\"" package_name "\">0-0-0-4</string>"
                    }
                }
            }
            print line
        }
    ' "$game_package_list" "$game_override_tmp" > "$normalized_tmp"; then
        rm -f "$game_package_list" "$normalized_tmp" "$game_override_tmp"
        echo "[$(date '+%F %T')] game user override rewrite failed; kept original"
        return 1
    fi
    mv -f "$normalized_tmp" "$game_override_tmp"

    normalized_count=$(awk '
        FNR == NR {
            if (NF) wanted[$0] = 1
            next
        }
        {
            line = $0
            if (match(line, /<string name="[^"]+"/)) {
                package_name = substr(line, RSTART, RLENGTH)
                sub(/^<string name="/, "", package_name)
                sub(/"$/, "", package_name)
                if (package_name in wanted && line ~ />0-0-0-4<\/string>/) {
                    found[package_name] = 1
                }
            }
        }
        END {
            count = 0
            for (package_name in wanted) {
                if (package_name in found) count++
            }
            print count
        }
    ' "$game_package_list" "$game_override_tmp")
    rm -f "$game_package_list"
    if [ "$normalized_count" != "$game_override_count" ]; then
        rm -f "$game_override_tmp"
        echo "[$(date '+%F %T')] game user override validation failed expected=$game_override_count found=${normalized_count:-unknown}"
        return 1
    fi

    grep -q '<map>' "$game_override_tmp" && grep -q '</map>' "$game_override_tmp" || {
        rm -f "$game_override_tmp" "$game_override_tmp.next"
        echo "[$(date '+%F %T')] normalized user refresh override validation failed; kept original"
        return 1
    }

    if cmp -s "$game_override_tmp" "$USER_OVERRIDE_TARGET"; then
        rm -f "$game_override_tmp"
        echo "[$(date '+%F %T')] game user overrides already normalized game_144=$game_override_count"
    else
        chown 1000:1000 "$game_override_tmp" 2>/dev/null
        chmod 0600 "$game_override_tmp" 2>/dev/null
        chcon u:object_r:system_data_file:s0 "$game_override_tmp" 2>/dev/null || restorecon "$game_override_tmp" 2>/dev/null
        mv -f "$game_override_tmp" "$USER_OVERRIDE_TARGET"
        echo "[$(date '+%F %T')] normalized game user overrides game_144=$game_override_count"
    fi
}

start_boot_capture

if [ -r "$FEATURE_SOURCE" ] && [ -e "$FEATURE_TARGET" ]; then
    mount --bind "$FEATURE_SOURCE" "$FEATURE_TARGET"
    feature_rc=$?
    echo "[$(date '+%F %T')] Oplus feature bind rc=$feature_rc target=$FEATURE_TARGET"
else
    echo "[$(date '+%F %T')] Oplus feature source/target unavailable source=$FEATURE_SOURCE target=$FEATURE_TARGET"
fi

if [ -r "$OEM_CONFIG_SOURCE" ]; then
    mkdir -p "$STATE_DIR"
    chmod 0700 "$STATE_DIR" 2>/dev/null

    source_hash=$(sha256sum "$OEM_CONFIG_SOURCE" 2>/dev/null | awk '{print $1}')
    source_max_id=$(sed -n 's/.*maxrefreshsettings="\([0-9][0-9]*\)".*/\1/p' "$OEM_CONFIG_SOURCE" | tail -n 1)
    source_60_id=$(sed -n 's/.*\([0-9][0-9]*\)(60Hz).*/\1/p' "$OEM_CONFIG_SOURCE" | head -n 1)
    source_90_id=$(sed -n 's/.*\([0-9][0-9]*\)(90Hz).*/\1/p' "$OEM_CONFIG_SOURCE" | head -n 1)
    source_120_id=$(sed -n 's/.*\([0-9][0-9]*\)(120Hz).*/\1/p' "$OEM_CONFIG_SOURCE" | head -n 1)
    source_144_id=$(sed -n 's/.*\([0-9][0-9]*\)(144Hz).*/\1/p' "$OEM_CONFIG_SOURCE" | head -n 1)
    mode_source_tmp="$MODE_SOURCE_CACHE.tmp.$$"
    {
        echo "source_config=$OEM_CONFIG_SOURCE"
        echo "source_sha256=${source_hash:-unknown}"
        echo "source_max_id=${source_max_id:-unknown}"
        echo "source_60_id=${source_60_id:-unknown}"
        echo "source_90_id=${source_90_id:-unknown}"
        echo "source_120_id=${source_120_id:-unknown}"
        echo "source_144_id=${source_144_id:-unknown}"
    } > "$mode_source_tmp"
    chmod 0600 "$mode_source_tmp" 2>/dev/null
    mv -f "$mode_source_tmp" "$MODE_SOURCE_CACHE"

    if [ ! -f "$SMART_CONFIG_STATE" ]; then
        if [ -f "$SMART_CONFIG_TARGET" ]; then
            if cp -pf "$SMART_CONFIG_TARGET" "$SMART_CONFIG_BACKUP"; then
                # The sha256 lets uninstall detect a truncated backup, and the
                # recorded source hash keeps it from restoring a stale config
                # after a ROM update replaced the stock file.
                backup_hash=$(sha256sum "$SMART_CONFIG_BACKUP" 2>/dev/null | awk '{print $1}')
                printf 'original=1\nbackup_sha256=%s\nsource_sha256=%s\n' \
                    "${backup_hash:-unknown}" "${source_hash:-unknown}" > "$SMART_CONFIG_STATE"
            else
                echo "[$(date '+%F %T')] failed to back up $SMART_CONFIG_TARGET; keeping current config"
                rm -f "$SMART_CONFIG_BACKUP"
            fi
        else
            printf 'original=0\nsource_sha256=%s\n' "${source_hash:-unknown}" > "$SMART_CONFIG_STATE"
        fi
        chmod 0600 "$SMART_CONFIG_STATE" "$SMART_CONFIG_BACKUP" 2>/dev/null
    fi

    policy_mode=apply
    if [ "$COLOROS_MAJOR" -ge 17 ]; then
        # ColorOS 17 schedules refresh rates itself. Still inject the 144 mode so
        # the panel keeps the entry, but do not push per-app policies into it.
        policy_mode=disabled
        echo "[$(date '+%F %T')] ColorOS $COLOROS_MAJOR ($COLOROS_RAW): keeping 144 mode, skipping app rate policy"
    elif [ -f "$GUARD_DISABLED" ]; then
        policy_mode=disabled
        echo "[$(date '+%F %T')] app rate policy disabled by $GUARD_DISABLED; installing OEM baseline only"
    elif [ -f "$GUARD_PENDING" ]; then
        pending_boot=$(sed -n 's/^boot_id=//p' "$GUARD_PENDING" 2>/dev/null | head -n 1)
        if [ "$pending_boot" != "$BOOT_ID" ]; then
            policy_mode=rollback
            echo "[$(date '+%F %T')] previous boot=$pending_boot did not complete with the app rate policy; reverting to baseline and disabling policy"
            guard_note "rollback: boot=$pending_boot did not complete"
            rm -f "$GUARD_PENDING"
            printf 'reason=previous-boot-incomplete\nfailed_boot=%s\nrolled_back_at=%s\n' \
                "$pending_boot" "$(date '+%F %T')" > "$GUARD_DISABLED"
            chmod 0600 "$GUARD_DISABLED" 2>/dev/null
        fi
    fi

    smart_tmp="$SMART_CONFIG_TARGET.plf110.$$"
    transform_ok=0
    if cp -f "$OEM_CONFIG_SOURCE" "$smart_tmp"; then
        if patch_ceiling "$smart_tmp"; then
            if [ "$policy_mode" = apply ]; then
                if apply_app_rate_policy "$smart_tmp"; then
                    transform_ok=1
                else
                    echo "[$(date '+%F %T')] app rate policy validation failed; keeping existing config"
                fi
            else
                transform_ok=1
            fi
        else
            echo "[$(date '+%F %T')] ceiling patch validation failed; keeping existing config"
        fi
    else
        echo "[$(date '+%F %T')] failed to stage config candidate; keeping existing config"
    fi

    if [ "$transform_ok" -ne 1 ]; then
        rm -f "$smart_tmp"
    else
        candidate_hash=$(sha256sum "$smart_tmp" 2>/dev/null | awk '{print $1}')
        if [ -f "$SMART_CONFIG_TARGET" ] && cmp -s "$smart_tmp" "$SMART_CONFIG_TARGET"; then
            rm -f "$smart_tmp"
            echo "[$(date '+%F %T')] OEM-derived config unchanged; skipped rewrite policy_mode=$policy_mode sha256=$candidate_hash"
        else
            install_config "$smart_tmp"
            echo "[$(date '+%F %T')] installed OEM-derived config policy_mode=$policy_mode sha256=$candidate_hash source_sha256=$source_hash"
        fi
        if [ "$policy_mode" = apply ]; then
            mkdir -p "$GUARD_DIR" 2>/dev/null
            chmod 0700 "$GUARD_DIR" 2>/dev/null
            printf 'boot_id=%s\ncreated_at=%s\nconfig_sha256=%s\n' \
                "$BOOT_ID" "$(date '+%F %T')" "$candidate_hash" > "$GUARD_PENDING"
            chmod 0600 "$GUARD_PENDING" 2>/dev/null
            guard_note "policy armed for boot verification sha256=$candidate_hash"
        fi
    fi
    if [ "$policy_mode" = apply ] && [ -r "$SMART_CONFIG_TARGET" ]; then
        prepare_game_user_overrides "$SMART_CONFIG_TARGET"
    fi

    if [ "$policy_mode" = apply ] && [ -r "$MODDIR/webroot/api.sh" ]; then
        sh "$MODDIR/webroot/api.sh" boot-apply
        echo "[$(date '+%F %T')] WebUI app overrides reapply rc=$?"
    elif [ "$policy_mode" != apply ]; then
        echo "[$(date '+%F %T')] WebUI app overrides skipped policy_mode=$policy_mode"
    fi
fi

if [ ! -d /sys/module/PLF110_Display_OC ]; then
    insmod "$MODDIR/PLF110_Display_OC.ko"
    echo "[$(date '+%F %T')] early insmod rc=$?"
else
    echo "[$(date '+%F %T')] early module already loaded"
fi

if [ ! -r /sys/module/PLF110_Display_OC/parameters/status ]; then
    echo "[$(date '+%F %T')] early status unavailable; late service will retry"
    exit 0
fi

i=0
while [ "$i" -lt 4 ]; do
    status=$(cat /sys/module/PLF110_Display_OC/parameters/status 2>/dev/null)
    echo "[$(date '+%F %T')] early status $status"
    case "$status" in
        *installed=1*"modes=5"*"mtk_modes=5"*)
            echo "[$(date '+%F %T')] early injection already ready"
            exit 0
            ;;
        *captured=1*)
            echo 1 > /sys/module/PLF110_Display_OC/parameters/enable
            rc=$?
            status=$(cat /sys/module/PLF110_Display_OC/parameters/status 2>/dev/null)
            echo "[$(date '+%F %T')] early enable rc=$rc status $status"
            case "$status" in
                *installed=1*"modes=5"*"mtk_modes=5"*)
                    echo "[$(date '+%F %T')] early injection ready before HWC"
                    exit 0
                    ;;
            esac
            ;;
    esac
    i=$((i + 1))
    sleep 1
done

echo "[$(date '+%F %T')] early injection deferred to late service"
exit 0
