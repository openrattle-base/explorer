#!/usr/bin/env bash
# Ships the live demo to a server:  bash demo/ship.sh root@host ~/.ssh/key
# dist/ must hold the core that the Prove workflow built (core, core.sha256, build.txt).
set -euo pipefail
SSH="ssh -i $2 -o BatchMode=yes $1"
cd "$(dirname "$0")/.."
(cd dist && sha256sum -c core.sha256)
REL=/opt/openrattle-explorer/releases/$(date -u +%Y%m%d%H%M%S)
$SSH "mkdir -p $REL"
tar -cf - package.json demo dist/core dist/core.sha256 dist/build.txt | $SSH "tar -xf - -C $REL"
$SSH "set -e
cd $REL && chmod 755 dist/core && (cd dist && sha256sum -c core.sha256)
[ -d /opt/openrattle-explorer/files ] || { node demo/make-files.js /opt/openrattle-explorer/files.new && mv /opt/openrattle-explorer/files.new /opt/openrattle-explorer/files; }
cp demo/openrattle-explorer.service /etc/systemd/system/
ln -sfn $REL /opt/openrattle-explorer/current
systemctl daemon-reload && systemctl enable -q openrattle-explorer && systemctl restart openrattle-explorer
sleep 2; systemctl is-active openrattle-explorer
ls -1dt /opt/openrattle-explorer/releases/* | tail -n +4 | xargs -r rm -rf
echo shipped $REL"
