#!/bin/bash
set -e

chmod +x /usr/bin/clash-verge-service-install
chmod +x /usr/bin/clash-verge-service-uninstall
chmod +x /usr/bin/clash-verge-service
if [ -f /usr/bin/verge-mihomo ]; then
    chmod +x /usr/bin/verge-mihomo
fi
if [ -f /usr/bin/verge-mihomo-alpha ]; then
    chmod +x /usr/bin/verge-mihomo-alpha
fi

configure_selinux_rules() {
    # The enforcement file exists in both Enforcing and Permissive mode.
    if [ ! -e /sys/fs/selinux/enforce ]; then
        return 0
    fi

    if [ ! -x /usr/sbin/semanage ] || [ ! -x /usr/sbin/restorecon ]; then
        echo "Warning: persistent SELinux rules were not installed; install policycoreutils and policycoreutils-python-utils, then reinstall this package. The service installer repairs executable labels, but a system relabel can reset them." >&2
        return 0
    fi

    # Keep these local rules on removal: they may predate this package or serve a standalone development service.
    local service
    local directory
    local target
    local spec
    local add_error
    for service in clash-verge-service clash-verge-service-dev; do
        for directory in bin cores; do
            target="/var/lib/$service/$directory"
            if [ -L "/var/lib/$service" ] || [ -L "$target" ]; then
                echo "Refusing to relabel a symlinked service directory: $target" >&2
                exit 1
            fi
            spec="$target(/.*)?"
            # Older semanage versions reject -a when an exact rule already exists.
            if ! add_error="$(/usr/sbin/semanage fcontext -a -t bin_t "$spec" 2>&1)"; then
                if ! /usr/sbin/semanage fcontext -m -t bin_t "$spec"; then
                    printf '%s\n' "$add_error" >&2
                    exit 1
                fi
            fi
            if [ -d "$target" ]; then
                /usr/sbin/restorecon -R "$target"
            fi
        done
    done
}

resolve_target_gid() {
    local grp=""
    local gid=""
    local uid=""
    local login_user=""

    if [ -f /etc/systemd/system/clash-verge-service.service ]; then
        grp="$(sed -n 's/^Group=//p' /etc/systemd/system/clash-verge-service.service 2>/dev/null | head -n 1 || true)"
    elif [ -f /etc/init.d/clash-verge-service ]; then
        grp="$(sed -n 's/^command_user="root:\([^"]*\)"/\1/p' /etc/init.d/clash-verge-service 2>/dev/null | head -n 1 || true)"
    fi
    if [ -n "$grp" ]; then
        gid="$(getent group "$grp" 2>/dev/null | cut -d: -f3 || true)"
        if [ -n "$gid" ]; then
            printf '%s\n' "$gid"
            return 0
        fi
    fi

    if [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
        gid="$(id -g "$SUDO_USER" 2>/dev/null || true)"
        if [ -n "$gid" ]; then
            printf '%s\n' "$gid"
            return 0
        fi
    fi

    if [ -n "${SUDO_GID:-}" ] && [ "${SUDO_GID}" != "0" ]; then
        printf '%s\n' "$SUDO_GID"
        return 0
    fi

    if [ -n "${PKEXEC_UID:-}" ] && [ "${PKEXEC_UID}" != "0" ]; then
        gid="$(getent passwd "$PKEXEC_UID" 2>/dev/null | cut -d: -f4 || true)"
        if [ -n "$gid" ]; then
            printf '%s\n' "$gid"
            return 0
        fi
    fi

    login_user="$(logname 2>/dev/null || true)"
    if [ -n "$login_user" ] && [ "$login_user" != "root" ]; then
        gid="$(id -g "$login_user" 2>/dev/null || true)"
        if [ -n "$gid" ]; then
            printf '%s\n' "$gid"
            return 0
        fi
    fi

    if command -v loginctl >/dev/null 2>&1; then
        uid="$(loginctl list-sessions --no-legend 2>/dev/null | awk '$2 >= 1000 && $2 < 60000 {print $2; exit}' || true)"
        if [ -n "$uid" ]; then
            gid="$(getent passwd "$uid" 2>/dev/null | cut -d: -f4 || true)"
            if [ -n "$gid" ]; then
                printf '%s\n' "$gid"
                return 0
            fi
        fi
    fi

    gid="$(getent passwd 2>/dev/null | awk -F: '$3 >= 1000 && $3 < 60000 {print $4; exit}' || true)"
    if [ -n "$gid" ]; then
        printf '%s\n' "$gid"
        return 0
    fi

    printf '0\n'
}

configure_selinux_rules

if [ -d /run/systemd/system ] || [ -d /run/openrc ]; then
    if [ -x /usr/bin/clash-verge-service-install ] && [ -f /usr/bin/verge-mihomo ] && [ -f /usr/bin/verge-mihomo-alpha ]; then
        TARGET_GID="$(resolve_target_gid)"
        MIHOMO_SHA="$(sha256sum /usr/bin/verge-mihomo | awk '{print $1}')"
        ALPHA_SHA="$(sha256sum /usr/bin/verge-mihomo-alpha | awk '{print $1}')"
        CLASH_VERGE_SERVICE_GID="${TARGET_GID:-0}" /usr/bin/clash-verge-service-install \
            --install-service \
            --install-core /usr/bin/verge-mihomo --sha256 "$MIHOMO_SHA" \
            --install-core /usr/bin/verge-mihomo-alpha --sha256 "$ALPHA_SHA" || \
            echo "Warning: automatic clash-verge-service setup did not complete; Sidecar fallback remains available." >&2
    fi
fi
