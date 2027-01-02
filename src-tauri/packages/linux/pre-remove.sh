#!/bin/bash
case "${1:-remove}" in
    upgrade|failed-upgrade|deconfigure|[1-9]*)
        exit 0
        ;;
esac

if [ -x /usr/bin/clash-verge-service-uninstall ]; then
    /usr/bin/clash-verge-service-uninstall || true
fi

if [ -f /etc/os-release ]; then
    . /etc/os-release
fi

if [ "${ID:-}" = "deepin" ]; then
    if [ -f "/usr/share/applications/clash-verge.desktop" ]; then
        echo "Removing deepin desktop file"
        rm -vf "/usr/share/applications/clash-verge.desktop"
    fi
fi
