#!/bin/bash
# rpm %postun of 噜噜桌宠 (electron-builder.yml rpm.afterRemove). electron-builder's own after-remove.tpl, plus one guard:
# rpm runs the OLD package's %postun AFTER the new package's %post on an upgrade (`dnf install ./LuluPet-Linux-x64.rpm`
# over an older one), so the stock script removed the /usr/bin/lulupet alternative the new version had just registered
# (Fedora 45 VM: after upgrading, `lulupet` in a terminal was gone). $1 = how many lulupet packages are left: 0 =
# uninstall (clean up), 1 or more = upgrade (keep everything). The .deb keeps the stock script: dpkg runs the old postrm
# before the new postinst.
if [ "$1" -ge 1 ] 2>/dev/null; then
    exit 0
fi

# The rpm owns the files under /opt/${sanitizedProductName} but not the folders (fpm doesn't list them), so an uninstall
# left an empty folder tree behind (Fedora 45 VM). Remove only folders that are empty now.
if [ -d '/opt/${sanitizedProductName}' ]; then
    find '/opt/${sanitizedProductName}' -depth -type d -empty -delete 2>/dev/null || true
fi

# Delete the link to the binary
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' '/opt/${sanitizedProductName}/${executable}'
else
    rm -f '/usr/bin/${executable}'
fi

APPARMOR_PROFILE_DEST='/etc/apparmor.d/${executable}'

# Remove and unload the AppArmor profile (Ubuntu-style systems; Fedora uses SELinux and never had one).
if [ -f "$APPARMOR_PROFILE_DEST" ]; then
  if apparmor_status --enabled > /dev/null 2>&1; then
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
    fi
  fi
  rm -f "$APPARMOR_PROFILE_DEST"
fi
