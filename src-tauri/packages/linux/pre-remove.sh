#!/bin/bash
if [ -x /usr/bin/clash-verge-service-uninstall ]; then
    /usr/bin/clash-verge-service-uninstall || true
fi

. /etc/os-release

if [ "$ID" = "deepin" ]; then
    if [ -f "/usr/share/applications/clash-verge.desktop" ]; then
        echo "Removing deepin desktop file"
        rm -vf "/usr/share/applications/clash-verge.desktop"
    fi
fi

